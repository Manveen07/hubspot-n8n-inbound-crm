// Live check for feature 8 (the weekly funnel report), run after a reset. Routing and rep decisions are active webhooks, so this
// script posts to them; the watchdog and the funnel report stay inactive (schedules off), so their runs are manual executions
// (n8n MCP execute_workflow, manual mode, with the bodies `simulate` prints), read back here from the n8n REST API by id.
//
//   node funnel_live.js seed       posts the 300 synthetic leads (funnel-leads.csv, in its order: second contacts at a company last)
//   node funnel_live.js simulate   posts the rep decisions from the seeded plan; prints the bodies for the manual runs:
//                                  complete (watchdog: first touches with no decision), close (funnel: deals won / lost),
//                                  r1 (report), r2 (report again + a planted non-demo record)
//   node funnel_live.js check complete=<id> close=<id> r1=<id> r2=<id>
//                                  the report = an independent SQL recount (funnel_recount.sql) of the ground truth, etc.
//
// Writes funnel-live-<date>.json. N8N_URL and N8N_API_KEY come from .env (env.js) and are never printed.
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { generate, offline, simulate, SEED } = require("./funnel_data.js");

const CLOCK_HOURS = 30; // report clock: 30 h after the last lead. AE (1 h), SMB (4 h) and SDR (24 h) tasks still open are late; partnerships (48 h) are not due
const CONCURRENCY = 3; // posts in flight: ~4 s per routing run; keeps HubSpot well under 100 requests / 10 s and its search limit
const READ_NODES = ["Count contacts", "Find contacts", "Read links", "Read records", "Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks", "Find open deals", "Companies of deals", "Contacts of deals", "Read deal companies", "Contacts of companies", "Read committee contacts", "Find target accounts", "Contacts of targets", "Read coverage contacts"];
const PLANTED = {
  id: "990000000001",
  properties: { email: "planted.buyer@not-a-demo.invalid", routed_to: "enterprise_ae", lead_score: "95", first_touch_source: "google", rep_decision: "accept", decision_queue: "enterprise_ae", last_submission_id: "planted" },
};

const { loadEnv, need } = require("./env.js");
const env = loadEnv(); // .env path: env.js
const WATCHDOG_ID = need(env, "INBOUND_WF_WATCHDOG_ID"); // deploy.py prints it when it creates the workflow
const FUNNEL_ID = need(env, "INBOUND_WF_FUNNEL_ID"); // deploy.py prints it when it creates the workflow
const BASE = env.N8N_URL.replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the webhooks need the shared key (README, "Webhook key"): INBOUND_DEMO_WEBHOOK_KEY from .env (env.js), sent as x-demo-key, never printed
async function post(hook, body) {
  const res = await fetch(`${BASE}/webhook/${hook}`, { method: "POST", headers: { "content-type": "application/json", "x-demo-key": env.INBOUND_DEMO_WEBHOOK_KEY }, body: JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { http: res.status, ...json };
}
const api = async (p) => {
  const res = await fetch(BASE + "/api/v1" + p, { headers: { "X-N8N-API-KEY": env.N8N_API_KEY, accept: "application/json" } });
  if (res.status !== 200) throw new Error(`GET ${p.split("?")[0]} -> ${res.status}`);
  return res.json();
};
// run `fn` over items with a few in flight; results in input order
async function pool(items, fn, n = CONCURRENCY) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
      if ((i + 1) % 50 === 0) process.stderr.write(`  ${i + 1}/${items.length}\n`);
    }
  }));
  return out;
}

const LEADS = generate(SEED);
const ROUTED = offline(LEADS);
const PLAN = simulate(ROUTED, SEED);
const form = (l) => Object.fromEntries(Object.entries(l).filter(([k]) => !["kind", "phase"].includes(k)));
const today = () => new Date().toISOString().slice(0, 10);
const file = () => {
  const f = fs.readdirSync(__dirname).filter((x) => /^funnel-live-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().pop();
  return { f, data: JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8")) };
};
const save = (f, data) => fs.writeFileSync(path.join(__dirname, f), JSON.stringify(data, null, 1));

async function seed() {
  const started = new Date().toISOString();
  // HubSpot's search limit (per second) sometimes fails one post in 300 with a 500 at "Find company", before anything is
  // written (seen twice on 2 Dec 2026: F293, then F175). One retry after 3 s; a retried lead is listed in the run's output.
  const retried = [];
  const send = async (l) => {
    let r = await post("inbound-lead-demo", form(l));
    if (r.http === 500) { retried.push(l.id); await sleep(3000); r = await post("inbound-lead-demo", form(l)); }
    return { id: l.id, ...r, posted_at: Date.now() };
  };
  const p1 = LEADS.filter((l) => l.phase === 1);
  const p2 = LEADS.filter((l) => l.phase === 2);
  const r1 = await pool(p1, send);
  await sleep(20000); // second contacts at a company: let HubSpot search catch up with the first contact's company
  const r2 = await pool(p2, send);
  const res = [...r1, ...r2].map(({ id, http, queue, score, company_action, contact_id, company_id, deal_id, task_id, posted_at, duplicate, errors }) =>
    ({ id, http, queue, score, company_action, contact_id: contact_id ? String(contact_id) : null, company_id: company_id ? String(company_id) : null, deal_id: deal_id ? String(deal_id) : null, task_id: task_id ? String(task_id) : null, posted_at, duplicate, errors }));
  const { checks, mism, autoMade } = seedChecks(res, retried);
  // more than a couple of retries is a fault to look at, not HubSpot's search limit
  checks["seed: at most 2 posts retried after a 500"] = retried.length <= 2;
  const out = { started, ran_at: new Date().toISOString(), seed: SEED, seed_checks: checks, mismatches: mism, hubspot_auto_made: autoMade, retried_after_500: retried, leads: res };
  save(`funnel-live-${today()}.json`, out);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  console.log(`info  HubSpot's auto-create had already made the company for: ${autoMade.join(", ") || "none"}`);
  console.log(`info  posts retried once after a 500: ${retried.join(", ") || "none"}`);
  console.log(`info  ${started} -> ${out.ran_at}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

// live = offline route() for every lead. One allowed difference, the one replay_live.js reports as info: HubSpot's own setting
// auto-makes a company for every new email domain, including domains the routing gives no company (students, junk, competitor).
// A later lead on such a domain then finds that company ("update" / "link") where the offline model, which can't see it, says "create".
function seedChecks(res, retried = []) {
  const off = Object.fromEntries(ROUTED.map((x) => [x.id, x]));
  const dom = Object.fromEntries(LEADS.map((l) => [l.id, l.domain]));
  const noCompanyBefore = new Set();
  const autoMade = [];
  const mism = [];
  for (const x of ROUTED) {
    const r = res.find((y) => y.id === x.id);
    // a retried lead must match offline exactly: its first attempt may have made the company itself
    const hubspotMade = !retried.includes(x.id) && noCompanyBefore.has(dom[x.id]) && x.company_action === "create" && ["update", "link"].includes(r.company_action);
    if (hubspotMade) autoMade.push(x.id);
    else if (r.queue !== x.queue || r.score !== x.score || r.company_action !== x.company_action) mism.push({ id: x.id, live: [r.queue, r.score, r.company_action], offline: [x.queue, x.score, x.company_action] });
    if (x.company_action === "none") noCompanyBefore.add(dom[x.id]);
    if (r.queue !== x.queue || r.score !== x.score) if (hubspotMade) mism.push({ id: x.id, live: [r.queue, r.score], offline: [x.queue, x.score] });
  }
  const checks = {
    "seed: 300 posts answered 200": res.length === 300 && res.every((r) => r.http === 200),
    [`seed: live queue + score = offline route() for 300/300; company action too (${autoMade.length} found HubSpot's auto-made company)`]: mism.length === 0,
    [`seed: ${ROUTED.filter((x) => x.deal).length} deals, ${ROUTED.filter((x) => x.task).length} first-touch tasks = offline`]:
      res.filter((r) => r.deal_id).length === ROUTED.filter((x) => x.deal).length && res.filter((r) => r.task_id).length === ROUTED.filter((x) => x.task).length,
    "seed: 300 new contacts, 0 flagged duplicate": new Set(res.map((r) => r.contact_id)).size === 300 && res.every((r) => !r.duplicate),
  };
  return { checks, mism, autoMade };
}

const LOST_REASONS = ["lost_to_competitor", "no_decision", "price"];
async function simulateRun() {
  const { f, data } = file();
  const byId = Object.fromEntries(data.leads.map((r) => [r.id, r]));
  const email = Object.fromEntries(LEADS.map((l) => [l.id, l.email.toLowerCase()]));
  const decided = PLAN.filter((p) => p.decision);
  const decisions = await pool(decided, async (p) => ({ id: p.id, ...(await post("inbound-rep-decision", { email: email[p.id], decision: p.decision, reason: p.reason || undefined, note: "funnel live check (synthetic)" })) }));
  const q = Object.fromEntries(ROUTED.map((x) => [x.id, x.queue]));
  const want = (p) => (p.decision === "accept" ? q[p.id] : { not_the_buyer: "sdr", spam_or_competitor: "disqualified", duplicate: q[p.id] }[p.reason] || "nurture");
  const bad = decisions.filter((d, i) => d.http !== 200 || d.from !== q[decided[i].id] || d.to !== want(decided[i]));
  const complete = PLAN.filter((p) => p.touch && !p.decision).map((p) => byId[p.id].task_id).filter(Boolean);
  const close = PLAN.filter((p) => p.deal === "won" || p.deal === "lost").map((p, i) => ({ deal_id: byId[p.id].deal_id, stage: p.deal === "won" ? "closedwon" : "closedlost", reason: p.deal === "lost" ? LOST_REASONS[i % 3] : "" }));
  const lastPost = Math.max(...data.leads.map((r) => r.posted_at));
  const now = new Date(lastPost + CLOCK_HOURS * 3600e3).toISOString();
  const bodies = { complete: { complete_task_ids: complete }, close: { close_deals: close }, r1: { now }, r2: { now, plant: [PLANTED] } };
  const checks = { [`simulate: ${decided.length} rep decisions answered 200 and moved each lead where RULES.md says`]: bad.length === 0 };
  save(f, { ...data, simulated_at: new Date().toISOString(), decisions: decisions.map(({ id, http, from, to, message, written }) => ({ id, http, from, to, message, written })), bodies, simulate_checks: checks });
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  if (bad.length) console.log(`info  bad decisions: ${JSON.stringify(bad.slice(0, 5).map((b) => ({ id: b.id, http: b.http, msg: b.message })))}`);
  console.log(`info  ${complete.length} first touches to complete (watchdog), ${close.length} deals to close (funnel test path), report clock ${now}`);
  fs.writeFileSync("/tmp/funnel-bodies.json", JSON.stringify(bodies));
  console.log("bodies written to /tmp/funnel-bodies.json (complete, close, r1, r2)");
}

async function exec(id) {
  const e = await api(`/executions/${id}?includeData=true`);
  const rd = e.data?.resultData?.runData || {};
  const out = (n) => rd[n]?.[0]?.data?.main?.[0] || [];
  return { workflowId: e.workflowId, status: e.status, mode: e.mode, nodes: Object.keys(rd), rd, out };
}
// HubSpot calls a run made = items each HTTP node sent
function httpCalls(x, wf) {
  const http = new Set(wf.nodes.filter((n) => n.type === "n8n-nodes-base.httpRequest").map((n) => n.name));
  return Object.entries(x.rd).filter(([n]) => http.has(n)).reduce((s, [, runs]) => s + runs.reduce((a, r) => a + (r.data?.main?.[0]?.length || 0), 0), 0);
}

// ground truth -> SQL (funnel_recount.sql), the independent count
function recount(data, nowMs) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE truth (id TEXT, email TEXT, source TEXT, score INTEGER, queue TEXT, decision TEXT, reason TEXT, deal_plan TEXT, touched INTEGER, created_ms INTEGER, due_hours REAL); CREATE TABLE settings (now_ms INTEGER);");
  const plan = Object.fromEntries(PLAN.map((p) => [p.id, p]));
  const posted = Object.fromEntries(data.leads.map((r) => [r.id, r.posted_at]));
  const ins = db.prepare("INSERT INTO truth VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  for (const x of ROUTED) {
    const p = plan[x.id] || {};
    ins.run(x.id, x.email, x.source, x.score, x.queue, p.decision ?? null, p.reason ?? null, p.deal ?? null, p.touch ? 1 : 0, posted[x.id], x.due_hours);
  }
  db.prepare("INSERT INTO settings VALUES (?)").run(nowMs);
  const sql = fs.readFileSync(path.join(__dirname, "funnel_recount.sql"), "utf8").replace(/\r\n/g, "\n");
  const parts = Object.fromEntries(sql.split(/^-- name: /m).slice(1).map((b) => { const i = b.indexOf("\n"); return [b.slice(0, i).trim(), b.slice(i + 1)]; }));
  db.exec(parts.setup);
  const q = (name) => db.prepare(parts[name]).all().map((r) => ({ ...r }));
  return {
    stages: q("stages")[0],
    by_source: Object.fromEntries(q("by_source").map((r) => [r.source, { lead: r.lead, mql: r.mql, sql: r.sql, deal: r.deal, won: r.won }])),
    sla: Object.fromEntries(q("sla").map((r) => [r.queue, { tasks: r.tasks, hit: r.hit, miss: r.miss, pending: r.pending }])),
    bands: Object.fromEntries(q("bands").map((r) => [r.band, { leads: r.leads, mql: r.mql, sql: r.sql, deals: r.deals, won: r.won, lost: r.lost, open: r.open }])),
    rejections: Object.fromEntries(q("rejections").map((r) => [r.reason, r.n])),
    accepted: q("accepted")[0].n,
    recycle_waiting: q("recycle_waiting")[0].n,
    queues: Object.fromEntries(q("queues").map((r) => [r.queue, r.n])),
  };
}
// the same shape, from the report the workflow computed
function shape(r) {
  const nz = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v > 0));
  return {
    stages: r.stages.counts,
    by_source: Object.fromEntries(r.by_source.map((s) => [s.source, { lead: s.lead, mql: s.mql, sql: s.sql, deal: s.deal, won: s.won }])),
    sla: Object.fromEntries(Object.entries(r.sla.by_queue).filter(([, s]) => s.tasks > 0).map(([k, s]) => [k, { tasks: s.tasks, hit: s.hit, miss: s.miss, pending: s.pending }])),
    bands: Object.fromEntries(r.bands.filter((b) => b.leads > 0).map((b) => [b.band, { leads: b.leads, mql: b.mql, sql: b.sql, deals: b.deals, won: b.won, lost: b.lost, open: b.open }])),
    rejections: nz(r.rejections.by_reason),
    accepted: r.accepted,
    recycle_waiting: r.recycle.waiting,
    queues: nz(r.queues),
  };
}
const sorted = (x) => (Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

async function check(args) {
  const { f, data } = file();
  const ex = Object.fromEntries(args.map((a) => a.split("=")));
  for (const k of ["complete", "close", "r1", "r2"]) if (!ex[k]) throw new Error(`missing ${k}=<execution id>`);
  const X = { complete: await exec(ex.complete), close: await exec(ex.close), r1: await exec(ex.r1), r2: await exec(ex.r2) };
  const fw = await api(`/workflows/${FUNNEL_ID}`);
  const ww = await api(`/workflows/${WATCHDOG_ID}`);
  const r1 = X.r1.out("Report")[0]?.json || {};
  const r2 = X.r2.out("Report")[0]?.json || {};
  const moved = X.close.out("Moves summary")[0]?.json || {};
  const completed = X.complete.out("Summary")[0]?.json || {};
  const nowMs = Date.parse(data.bodies.r1.now);
  const truth = recount(data, nowMs);
  const live = shape(r1);
  const diff = Object.keys(truth).filter((k) => !same(truth[k], live[k]));
  const writes = (x) => x.nodes.filter((n) => fw.nodes.find((w) => w.name === n)?.type === "n8n-nodes-base.httpRequest" && !READ_NODES.includes(n));
  const strip = (r) => { const { rows, scope, markdown, summary, ...rest } = r; return rest; };
  const late = (r1.rows || []).filter((x) => x.sla && x.minutes !== null && x.minutes > { enterprise_ae: 60, midmarket_ae: 60, smb_ae: 240, sdr: 1440, partnerships: 2880 }[x.sla_queue]);
  const plan = Object.fromEntries(PLAN.map((p) => [p.id, p]));
  const contactToLead = Object.fromEntries(data.leads.map((l) => [l.contact_id, l.id]));
  const perLead = (r1.rows || []).filter((row) => {
    const id = contactToLead[row.id];
    const p = plan[id] || {};
    const x = ROUTED.find((y) => y.id === id);
    return x && row.score === x.score && row.source === x.source && row.sql === (p.decision === "accept") && row.won === (p.decision === "accept" && p.deal === "won");
  });
  const wantMoves = data.bodies.close.close_deals.length;
  const seeded = seedChecks(data.leads, data.retried_after_500 || []);
  const checks = {
    ...seeded.checks,
    ...(data.simulate_checks || {}),
    "test runs: complete (watchdog) + close (funnel test path) + 2 reports, manual executions, all succeeded; both workflows inactive (schedules off)":
      Object.values(X).every((x) => x.status === "success" && x.mode === "manual") && X.complete.workflowId === WATCHDOG_ID && [X.close, X.r1, X.r2].every((x) => x.workflowId === FUNNEL_ID) && fw.active === false && ww.active === false,
    [`first touches: ${data.bodies.complete.complete_task_ids.length} tasks completed through the watchdog's test path`]: (completed.completed_task_ids || []).length === data.bodies.complete.complete_task_ids.length,
    [`deals: ${wantMoves} demo deals moved to closed won / lost, 0 refused`]: (moved.moved || []).length === wantMoves && (moved.refused || []).length === 0,
    "scope: the search found the 300 synthetic leads, read all 300, none truncated": r1.search_total === 300 && r1.scope?.counted === 300 && r1.truncated === false,
    "report = independent SQL recount of the ground truth (stages, sources, SLA per queue, score bands, rejections, recycle queue, queues)": diff.length === 0,
    [`per lead: score, first-touch source, SQL and won in HubSpot = the plan for ${perLead.length}/300`]: perLead.length === 300,
    "SLA assumption holds: every completed first touch was done inside its SLA (the live run took minutes)": late.length === 0,
    "planted non-demo record: not counted (r2 excluded 1; r1 excluded 0)": r1.scope?.excluded_non_demo === 0 && r2.scope?.excluded_non_demo === 1 && !(r2.rows || []).some((x) => x.email === PLANTED.properties.email),
    "second run: identical numbers": same(strip(r1), strip(r2)) && r1.summary?.replace(/excluded non-demo: \d/, "") === r2.summary?.replace(/excluded non-demo: \d/, ""),
    "report runs made 0 writes (only search and batch-read nodes ran)": writes(X.r1).length === 0 && writes(X.r2).length === 0,
  };
  const calls = { complete: httpCalls(X.complete, ww), close: httpCalls(X.close, fw), r1: httpCalls(X.r1, fw), r2: httpCalls(X.r2, fw) };
  // routing and decisions: counted from their answers, node by node (deploy.py's node lists)
  calls.seed = data.leads.reduce((s, r) => s + 4 + (["create", "update"].includes(r.company_action) ? 1 : 0) + (r.company_id ? 1 : 0) + (r.deal_id ? 1 : 0) + (r.task_id ? 1 : 0), 0);
  calls.decisions = (data.decisions || []).reduce((s, d) => s + 3 + (d.written ? (d.written.contact ? 1 : 0) + (d.written.deals_closed.length ? 1 : 0) + (d.written.tasks_completed.length ? 1 : 0) + (d.written.task_created ? 1 : 0) : 0), 0);
  calls.total = Object.values(calls).reduce((a, b) => a + b, 0);
  const out = { ran_at: new Date().toISOString(), execution_ids: ex, checks, hubspot_auto_made: seeded.autoMade, diff: diff.map((k) => ({ k, truth: truth[k], live: live[k] })), truth, hubspot_calls: calls, report: r1, report2_scope: r2.scope };
  save(f, { ...data, check: out });
  console.log(`run   ${r1.summary}`);
  console.log(`run   ${r2.summary}`);
  console.log(`run   ${moved.summary}; ${completed.summary}`);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  console.log(`info  score: MQL->SQL ${r1.score_test?.mql_to_sql?.text}`);
  console.log(`info  score: win rate ${r1.score_test?.win_rate?.text}`);
  console.log(`info  HubSpot calls: ${JSON.stringify(calls)}`);
  if (diff.length) console.log(`info  diff: ${JSON.stringify(out.diff).slice(0, 1500)}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

const [cmd, ...args] = process.argv.slice(2);
(cmd === "seed" ? seed() : cmd === "simulate" ? simulateRun() : cmd === "check" ? check(args) : Promise.reject(new Error("usage: node funnel_live.js seed | simulate | check complete=<id> close=<id> r1=<id> r2=<id>")))
  .catch((e) => { console.error(String(e.message || e)); process.exit(2); });
