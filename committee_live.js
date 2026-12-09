// Live check for the buying committee (feature 10). Run after a reset, `node replay_live.js` and the hand-off check
// (`node handoff_live.js run`, `outcomes`, its six manual runs and `check`): the committee covers every open demo deal, so the
// inbound deals and the agency contacts must be in HubSpot. The routing and rep decision workflows are active webhooks, so
// this script posts straight to them; the committee job and the funnel report stay inactive (schedules off), so their runs are
// manual executions (n8n MCP execute_workflow, manual mode, "Test run" trigger), read back here from the n8n REST API by id.
//
//   node committee_live.js plan       offline: the 10 leads' queues, every open demo deal's committee, flags and task, and the
//                                     roles each contact should end with; reads no .env
//   node committee_live.js seed       the 10 leads twice (pass 2 writes nothing); 6 bad role overrides; C02 set to BLOCKER by a
//                                     rep before the job's first run, then the same again (no change)
//   (manual run j1: committee "Test run" with {})
//   node committee_live.js override   after j1: C06 set to DECISION_MAKER by a rep, then again (no change)
//   (manual runs j2: committee {} ; j3: committee { "dry_run": true } ; r1, r2: funnel report {})
//   node committee_live.js check j1=<id> j2=<id> j3=<id> r1=<id> r2=<id>
//
// Writes committee-live-<date>.json (seed), adds to the newest one (override, check). N8N_URL, N8N_API_KEY,
// INBOUND_DEMO_WEBHOOK_KEY and the workflow ids come from .env (env.js), are read only by the network subcommands (never at
// require time: the unit tests require this file for `recountCommittee` and `expectedWorld`), and are never printed.
const fs = require("node:fs");
const path = require("node:path");
const { readCsv, replay } = require("./replay.js");
const { COMMITTEE, planCommittee, parseRoles } = require("./committee.js");
const { OUTCOMES } = require("./handoff_live.js");

const ROUTING_HOOK = "inbound-lead-demo";
const DECISION_HOOK = "inbound-rep-decision";
const WRONG_KEY = "wrong-key-0000000000000000000000000000";
const BEFORE_RUN = { id: "C02", role: "BLOCKER" }; // a rep's role set before the job ever ran: run 1 must keep it
const AFTER_RUN = { id: "C06", role: "DECISION_MAKER" }; // a rep's role set after run 1: run 2 keeps it, and Brindlecove is covered
const NOBODY = "nobody@not-a-demo.invalid"; // the reserved .invalid domain: no such contact
const SEARCH_LAG_MS = 15000; // HubSpot's search finds a new record a few seconds after it is written
const FREE = ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "proton.me", "aol.com"];
const csv = (f) => readCsv(path.join(__dirname, f));
const leadOf = (r) => { const { expect_queue, expect_roles, expect_source, routed_to_by_hand, ...l } = r; return l; };

// ---- offline: what HubSpot should hold after reset + replay_live + handoff_live (+ outcomes) + the committee seed ----
// A model of the portal good enough for committees: contacts by email, companies by domain, one deal per AE-queue form lead.
function expectedWorld({ reps = [] } = {}) {
  const contacts = {};
  const companies = {};
  const deals = [];
  const add = (rows) => {
    const state = { contacts: {}, companies: {} };
    replay(rows.map(leadOf), state).forEach((r, i) => {
      const l = rows[i];
      const email = l.email.trim().toLowerCase();
      const domain = (l.domain || email.split("@")[1]).trim().toLowerCase();
      contacts[email] = { id: email, properties: { email, firstname: l.first_name, lastname: l.last_name, jobtitle: l.job_title, routed_to: r.queue, last_submission_id: l.id } };
      if (r.ok !== false && !FREE.includes(domain)) companies[domain] = companies[domain] || { id: domain, properties: { domain, name: l.company || domain, account_queue: "" } };
      if (state.companies[domain]) companies[domain].properties.account_queue = state.companies[domain].properties.account_queue || "";
      if (r.deal) deals.push({ id: `deal-${l.id}`, properties: { dealname: r.deal.dealname, dealstage: "appointmentscheduled", pipeline: "default" }, domain, contact: email });
    });
  };
  add(csv("leads.csv"));
  // the agency replies (out_of_office is not stored); a reply from an inbound contact adds to that contact
  const outcome = Object.fromEntries(OUTCOMES.map(([id, o]) => [id, o]));
  for (const h of csv("handoff-replies.csv").filter((x) => x.label !== "out_of_office")) {
    const email = h.email.trim().toLowerCase();
    const domain = (h.domain || "").trim().toLowerCase();
    const c = (contacts[email] = contacts[email] || { id: email, properties: { email, firstname: h.first_name, lastname: h.last_name, jobtitle: h.title, handoff_source: "agency" } });
    c.properties.agency_reply_log = [c.properties.agency_reply_log, `${h.reply_id}|t|${h.campaign}|${h.label}`].filter(Boolean).join("\n");
    if (outcome[h.id]) c.properties.handoff_outcome = outcome[h.id];
    if (domain && !companies[domain]) companies[domain] = { id: domain, properties: { domain, name: h.company, account_queue: "" } };
  }
  add(csv("committee-leads.csv"));
  const byLead = Object.fromEntries(csv("committee-leads.csv").map((r) => [r.id, r.email]));
  for (const { id, role } of reps) Object.assign(contacts[byLead[id]].properties, { hs_buying_role: role, buying_role_source: "rep", buying_role_reason: "Set by a rep." });
  const all = Object.values(contacts);
  const domainOf = (e) => e.split("@")[1];
  return {
    deals,
    dealCompanies: Object.fromEntries(deals.map((d) => [d.id, companies[d.domain] ? [d.domain] : []])),
    dealContacts: Object.fromEntries(deals.map((d) => [d.id, [d.contact]])),
    dealTasks: {},
    companies: Object.values(companies),
    companyContacts: Object.fromEntries(Object.keys(companies).map((d) => [d, all.filter((c) => domainOf(c.id) === d).map((c) => c.id)])),
    contacts: all,
    tasks: [],
    now: 0,
  };
}

// a deal, as two runs can compare it without HubSpot ids: company, contacts, flags, the task's subject
const dealKey = (d, subject) => [d.company, d.contacts, d.single_threaded, d.no_decision_maker, d.no_champion, d.covered, subject || "-"].join(" | ");
function expectedDeals(reps) {
  const p = planCommittee(expectedWorld({ reps }));
  const subj = Object.fromEntries(p.new_tasks.map((t) => [t.deal_id, t.properties.hs_task_subject]));
  const roles = Object.fromEntries(p.deals.flatMap((d) => d.members).map((m) => [m.email, { roles: m.roles.join(";"), source: m.source }]));
  return { plan: p, keys: p.deals.map((d) => dealKey(d, subj[d.id])).sort(), roles };
}

function plan() {
  const leads = csv("committee-leads.csv");
  const out = replay(leads.map(leadOf), { contacts: {}, companies: {} });
  console.log(`seed: ${leads.length} leads from committee-leads.csv, in file order (the deal-opening lead last per company)`);
  for (const r of out) {
    const l = leads.find((x) => x.id === r.id);
    console.log(`${r.id}  ${l.company.padEnd(19)} ${l.job_title.padEnd(33)} ${r.queue.padEnd(13)} ${r.deal ? "deal" : "    "}  roles ${l.expect_roles} (${l.expect_source})`);
  }
  console.log(`rep overrides: ${BEFORE_RUN.id} -> ${BEFORE_RUN.role} before run 1; ${AFTER_RUN.id} -> ${AFTER_RUN.role} after run 1`);
  const x = expectedDeals([BEFORE_RUN]);
  const c = x.plan.counts;
  console.log(`run 1 on the full demo state: ${c.open_deals} open demo deals (${c.single_threaded} single-threaded, ${c.no_decision_maker} no decision maker, ${c.no_champion} no champion, ${c.covered} covered), ${c.contacts} contacts, ${c.role_updates} role writes, ${c.tasks_created} tasks`);
  for (const k of x.keys) console.log(`deal  ${k}`);
  const y = planCommittee(expectedWorld({ reps: [BEFORE_RUN, AFTER_RUN] })).counts;
  console.log(`run 2 (after ${AFTER_RUN.id}'s override): same deals, ${y.no_decision_maker} with no decision maker; 0 writes (tasks already exist)`);
}

// ---- the SQL recount of the report's committee section, from a dry run's `stored` read-back ----
function recountCommittee(stored) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE deals(id TEXT, stage TEXT); CREATE TABLE deal_companies(deal_id TEXT, company_id TEXT); CREATE TABLE deal_contacts(deal_id TEXT, contact_id TEXT);
    CREATE TABLE company_contacts(company_id TEXT, contact_id TEXT); CREATE TABLE companies(id TEXT, demo INT); CREATE TABLE contacts(id TEXT, demo INT, roles TEXT, source TEXT);
    CREATE TABLE role_names(role TEXT);`);
  const ins = (sql, rows) => { const st = db.prepare(sql); for (const r of rows) st.run(...r); };
  ins("INSERT INTO deals VALUES (?, ?)", stored.deals.map((d) => [String(d.id), d.dealstage]));
  const pairs = (m) => Object.entries(m || {}).flatMap(([k, vs]) => vs.map((v) => [String(k), String(v)]));
  ins("INSERT INTO deal_companies VALUES (?, ?)", pairs(stored.deal_companies));
  ins("INSERT INTO deal_contacts VALUES (?, ?)", pairs(stored.deal_contacts));
  ins("INSERT INTO company_contacts VALUES (?, ?)", pairs(stored.company_contacts));
  ins("INSERT INTO companies VALUES (?, ?)", stored.companies.map((c) => [String(c.id), c.demo ? 1 : 0]));
  // the stored roles as HubSpot holds them, sorted the same way for both counts
  ins("INSERT INTO contacts VALUES (?, ?, ?, ?)", stored.contacts.map((c) => [String(c.id), c.demo ? 1 : 0, c.demo ? String(c.hs_buying_role || "").split(";").filter(Boolean).sort().join(";") : "", c.demo ? c.buying_role_source || "" : ""]));
  ins("INSERT INTO role_names VALUES (?)", COMMITTEE.roles.map((r) => [r]));
  const rows = db.prepare(fs.readFileSync(path.join(__dirname, "committee_recount.sql"), "utf8")).all();
  const v = Object.fromEntries(rows.map((r) => [r.k, Number(r.v)]));
  return {
    open_deals: v.open_deals, single_threaded: v.single_threaded, no_decision_maker: v.no_decision_maker, no_champion: v.no_champion, covered: v.covered, contacts: v.contacts,
    by_role: Object.fromEntries(COMMITTEE.roles.map((r) => [r, v[`role:${r}`]])),
    by_source: { title_rule: v["source:title_rule"], behaviour: v["source:behaviour"], rep: v["source:rep"], enrichment: v["source:enrichment"], none: v["source:none"] },
  };
}

// ---- network ----
function connect() {
  const { loadEnv, need } = require("./env.js");
  const env = loadEnv(); // .env path: env.js
  const base = need(env, "N8N_URL").replace(/\/$/, "");
  const key = need(env, "INBOUND_DEMO_WEBHOOK_KEY");
  return async function post(hook, body, k) {
    const sent = k === undefined ? key : k;
    const headers = { "content-type": "application/json", ...(sent === null ? {} : { "x-demo-key": sent }) };
    const res = await fetch(`${base}/webhook/${hook}`, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
    return { ...json, http: res.status };
  };
}

function liveFile() {
  const files = fs.readdirSync(__dirname).filter((f) => /^committee-live-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  if (!files.length) throw new Error("no committee-live-<date>.json: run `node committee_live.js seed` first");
  const f = path.join(__dirname, files[files.length - 1]);
  return { f, data: JSON.parse(fs.readFileSync(f, "utf8")) };
}
const save = (f, data) => fs.writeFileSync(f, JSON.stringify(data, null, 1));
const say = (checks) => { for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`); return Object.values(checks).every(Boolean); };
const roleBody = (email, buying_role, extra = {}) => ({ email, buying_role, ...extra });

async function seed() {
  const post = connect();
  const leads = csv("committee-leads.csv");
  const email = Object.fromEntries(leads.map((r) => [r.id, r.email]));
  const pass1 = [], pass2 = [];
  // colleagues fill forms minutes apart, not seconds: after a lead creates its company, wait until HubSpot's search can see it
  // before the next person from that domain (3 Dec, first try: C02 and C07 came 2 s after C01 / C06 and each made a second company)
  for (const l of leads) {
    const r = { id: l.id, ...(await post(ROUTING_HOOK, leadOf(l))) };
    pass1.push(r);
    if (r.company_action === "create") await new Promise((ok) => setTimeout(ok, SEARCH_LAG_MS));
  }
  for (const l of leads) pass2.push({ id: l.id, ...(await post(ROUTING_HOOK, leadOf(l))) });
  const bad = {
    no_key: await post(DECISION_HOOK, roleBody(email.C01, "CHAMPION", { dry_run: true }), null),
    wrong_key: await post(DECISION_HOOK, roleBody(email.C01, "CHAMPION", { dry_run: true }), WRONG_KEY),
    unknown_role: await post(DECISION_HOOK, roleBody(email.C01, "kingmaker", { dry_run: true })),
    auto_mixed: await post(DECISION_HOOK, roleBody(email.C01, ["auto", "champion"], { dry_run: true })),
    no_email: await post(DECISION_HOOK, { buying_role: "CHAMPION", dry_run: true }),
    nobody: await post(DECISION_HOOK, roleBody(NOBODY, "CHAMPION", { dry_run: true })),
  };
  const o1 = await post(DECISION_HOOK, roleBody(email[BEFORE_RUN.id], BEFORE_RUN.role));
  const o2 = await post(DECISION_HOOK, roleBody(email[BEFORE_RUN.id], BEFORE_RUN.role));
  const want = Object.fromEntries(leads.map((r) => [r.id, r.expect_queue]));
  const dealsMade = pass1.filter((r) => r.deal_id).map((r) => r.id);
  const companies = new Set(pass1.map((r) => r.company_id).filter(Boolean));
  const checks = {
    "pass 1: all 10 leads answered 200, queues as planned": pass1.every((r) => r.http === 200 && r.queue === want[r.id]),
    "pass 1: 4 companies, deals only for C05, C08, C09, C10": companies.size === 4 && dealsMade.join(",") === "C05,C08,C09,C10",
    "pass 2: 10/10 duplicate, nothing created": pass2.every((r) => r.http === 200 && r.duplicate && !r.deal_id && !r.task_id && r.company_action !== "create"),
    "pass 2: exactly 1 company per committee domain (company_matches = 1 for 10/10)": pass2.every((r) => r.company_matches === 1),
    "bad overrides: no key 401, wrong key 401, unknown role 400, auto mixed 400, no email 400, unknown contact 404; none wrote":
      [bad.no_key.http, bad.wrong_key.http, bad.unknown_role.http, bad.auto_mixed.http, bad.no_email.http, bad.nobody.http].join(",") === "401,401,400,400,400,404" &&
      Object.values(bad).every((b) => !b.written),
    [`${BEFORE_RUN.id} -> ${BEFORE_RUN.role} by a rep before run 1: 200 changed, written; the same again: 200, no change`]:
      o1.http === 200 && o1.changed === true && o1.written === true && o2.http === 200 && o2.changed === false && !o2.written,
  };
  const ran_at = new Date().toISOString();
  const f = path.join(__dirname, `committee-live-${ran_at.slice(0, 10)}.json`);
  save(f, { ran_at, seed: { checks, pass1, pass2, bad, overrides: [o1, o2] } });
  for (const r of pass1) console.log(`run   ${r.id}  ${r.http} ${String(r.queue).padEnd(13)} ${r.deal_id ? "deal" : "    "} company ${r.company_action}`);
  console.log(`run   bad overrides: ${Object.entries(bad).map(([k, b]) => `${k} ${b.http}`).join(", ")}`);
  console.log(`run   ${BEFORE_RUN.id} override: ${o1.http} changed ${o1.changed}; again: ${o2.http} changed ${o2.changed}`);
  process.exit(say(checks) ? 0 : 1);
}

async function override() {
  const post = connect();
  const { f, data } = liveFile();
  const email = Object.fromEntries(csv("committee-leads.csv").map((r) => [r.id, r.email]));
  const o1 = await post(DECISION_HOOK, roleBody(email[AFTER_RUN.id], AFTER_RUN.role));
  const o2 = await post(DECISION_HOOK, roleBody(email[AFTER_RUN.id], AFTER_RUN.role));
  const checks = {
    [`${AFTER_RUN.id} -> ${AFTER_RUN.role} by a rep after run 1: 200 changed, written; the same again: 200, no change`]:
      o1.http === 200 && o1.changed === true && o1.written === true && o2.http === 200 && o2.changed === false && !o2.written,
    [`${AFTER_RUN.id} held the job's guess before (source title_rule)`]: o1.before?.buying_role_source === "title_rule",
  };
  save(f, { ...data, override: { checks, overrides: [o1, o2] } });
  console.log(`run   ${AFTER_RUN.id} before: ${o1.before?.hs_buying_role} (${o1.before?.buying_role_source}); after: ${o1.properties?.hs_buying_role} (rep)`);
  process.exit(say(checks) ? 0 : 1);
}

async function check(args) {
  const { loadEnv, need } = require("./env.js");
  const env = loadEnv();
  const base = need(env, "N8N_URL").replace(/\/$/, "");
  const key = need(env, "N8N_API_KEY");
  const ids = { committee: need(env, "INBOUND_WF_COMMITTEE_ID"), funnel: need(env, "INBOUND_WF_FUNNEL_ID") };
  const api = async (p) => {
    const res = await fetch(base + "/api/v1" + p, { headers: { "X-N8N-API-KEY": key, accept: "application/json" } });
    if (res.status !== 200) throw new Error(`GET ${p.split("?")[0]} -> ${res.status}`);
    return res.json();
  };
  const { f, data } = liveFile();
  if (!data.override) throw new Error(`${f} has no override step: run \`node committee_live.js override\` after j1`);
  const ex = Object.fromEntries(args.map((a) => a.split("=")));
  const names = ["j1", "j2", "j3", "r1", "r2"];
  for (const k of names) if (!ex[k]) throw new Error(`missing ${k}=<execution id>`);
  const X = {};
  for (const k of names) {
    const e = await api(`/executions/${ex[k]}?includeData=true`);
    const rd = e.data?.resultData?.runData || {};
    const node = k.startsWith("r") ? "Committee section" : "Summary";
    X[k] = { workflowId: String(e.workflowId), status: e.status, mode: e.mode, nodes: Object.keys(rd), out: rd[node]?.[0]?.data?.main?.[0]?.[0]?.json || {} };
  }
  const cw = await api(`/workflows/${ids.committee}`);
  const fw = await api(`/workflows/${ids.funnel}`);
  const j1 = X.j1.out, j2 = X.j2.out, j3 = X.j3.out, r1 = X.r1.out, r2 = X.r2.out;
  const leads = csv("committee-leads.csv");
  const leadEmail = new Set(leads.map((r) => r.email));
  const subj = (o) => Object.fromEntries((o.new_tasks || []).map((t) => [t.deal_id, t.properties.hs_task_subject]));
  const liveKeys = (o) => (o.deals || []).map((d) => dealKey(d, subj(o)[d.id])).sort();
  const x1 = expectedDeals([BEFORE_RUN]);
  // run 2 sees the tasks run 1 opened: compare without the subject column, and expect "exists" where run 1 created one
  const noSubj = (k) => k.split(" | ").slice(0, -1).join(" | ");
  const x2 = expectedDeals([BEFORE_RUN, AFTER_RUN]);
  // the read-back: every demo contact's stored roles (j3 is a dry run, run after j2)
  const stored = Object.fromEntries((j3.stored?.contacts || []).filter((c) => c.demo).map((c) => [c.email, { roles: parseRoles(c.hs_buying_role).join(";"), source: c.buying_role_source }]));
  const roleMiss = Object.entries(x2.roles).filter(([e, r]) => !stored[e] || stored[e].roles !== r.roles || stored[e].source !== r.source).map(([e]) => e);
  const demoIds = new Set((j1.stored?.contacts || []).filter((c) => c.demo).map((c) => c.id));
  const demoDeals = new Set((j1.deals || []).map((d) => d.id));
  const tasksPerDeal = {};
  for (const [deal, ts] of Object.entries(j3.stored?.deal_tasks || {})) {
    const marks = (j3.stored.tasks || []).filter((t) => ts.includes(t.id) && t.marker === COMMITTEE.marker + deal);
    if (marks.length) tasksPerDeal[deal] = marks.length;
  }
  const committeeDeal = (o, company) => (o.deals || []).find((d) => d.company === company);
  const truth = recountCommittee(j3.stored);
  const shape = (c) => ({ open_deals: c.open_deals, single_threaded: c.single_threaded, no_decision_maker: c.no_decision_maker, no_champion: c.no_champion, covered: c.covered, contacts: c.contacts, by_role: c.by_role, by_source: c.by_source });
  const deep = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));
  const READS = ["Count contacts", "Find contacts", "Read links", "Read records", "Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks",
    "Find open deals", "Companies of deals", "Contacts of deals", "Read deal companies", "Contacts of companies", "Read committee contacts",
    "Find target accounts", "Contacts of targets", "Read coverage contacts"];
  const writes = (x, w, ok) => x.nodes.filter((n) => w.nodes.find((y) => y.name === n)?.type === "n8n-nodes-base.httpRequest" && !ok.includes(n));
  const created = (j1.new_tasks || []).length;
  const checks = {
    ...data.seed.checks,
    ...data.override.checks,
    "5 test runs: manual executions, all succeeded (j1, j2, j3 of the committee job; r1, r2 of the funnel report)":
      names.every((k) => X[k].status === "success" && X[k].mode === "manual") && ["j1", "j2", "j3"].every((k) => X[k].workflowId === String(ids.committee)) &&
      ["r1", "r2"].every((k) => X[k].workflowId === String(ids.funnel)),
    [`j1: every open demo deal = the offline plan (${x1.keys.length} deals: company, contacts, flags, task subject)`]: deep(liveKeys(j1)) === deep(x1.keys),
    [`j1: ${x1.plan.counts.tasks_created} tasks created, one per deal that needs one, all on demo deals`]:
      created === x1.plan.counts.tasks_created && (j1.wrote?.tasks_created || []).length === created && (j1.new_tasks || []).every((t) => demoDeals.has(t.deal_id)),
    [`j1: roles written only to demo contacts (${(j1.role_updates || []).length}), never to ${BEFORE_RUN.id} (the rep's)`]:
      (j1.role_updates || []).every((u) => demoIds.has(String(u.id))) && (j1.wrote?.roles_updated || []).length === (j1.role_updates || []).length &&
      !(j1.role_updates || []).some((u) => (j1.stored.contacts.find((c) => c.id === String(u.id)) || {}).email === leads.find((r) => r.id === BEFORE_RUN.id).email),
    "j1: Quarlton covered (no task), Brindlecove and Marrowfield \"find the decision maker\", Tessgrove \"find a second contact\"":
      committeeDeal(j1, "Quarlton Systems")?.task === "not needed" && committeeDeal(j1, "Quarlton Systems")?.covered === true &&
      /Multi-thread: find the decision maker at Brindlecove Health$/.test(subj(j1)[committeeDeal(j1, "Brindlecove Health")?.id] || "") &&
      /Multi-thread: find the decision maker at Marrowfield Retail$/.test(subj(j1)[committeeDeal(j1, "Marrowfield Retail")?.id] || "") &&
      /Multi-thread: find a second contact at Tessgrove Labs$/.test(subj(j1)[committeeDeal(j1, "Tessgrove Labs")?.id] || ""),
    "j2: writes nothing (0 roles, 0 tasks); every task j1 opened is \"exists\"":
      j2.counts?.changes === 0 && (j2.wrote?.tasks_created || []).length === 0 && (j2.wrote?.roles_updated || []).length === 0 && j2.counts?.tasks_existing === created,
    [`j2: ${AFTER_RUN.id}'s rep role kept; Brindlecove now has a decision maker; the deals = the offline plan with both overrides`]:
      committeeDeal(j2, "Brindlecove Health")?.no_decision_maker === false && deep(liveKeys(j2).map(noSubj)) === deep(x2.keys.map(noSubj)),
    "j3: a dry run (write false, nothing written)": j3.write === false && (j3.wrote?.tasks_created || []).length === 0 && (j3.wrote?.roles_updated || []).length === 0,
    [`read-back: every committee contact's stored roles and source = the offline plan (${Object.keys(x2.roles).length} contacts)`]: roleMiss.length === 0,
    "read-back: one committee task per deal at most": Object.values(tasksPerDeal).every((n) => n === 1) && Object.keys(tasksPerDeal).length === created,
    "read-back: the 10 committee leads all hold a role": leads.every((r) => stored[r.email]?.roles),
    "report: committee section = the SQL recount (committee_recount.sql) of the rows j3 read": r1.committee && deep(shape(r1.committee)) === deep(truth),
    "report: r1 = r2": deep(r1.committee) === deep(r2.committee),
    "report: r1 and r2 made 0 writes (only search and batch-read nodes ran)": writes(X.r1, fw, READS).length === 0 && writes(X.r2, fw, READS).length === 0,
    "committee and funnel workflows are inactive (schedules off)": cw.active === false && fw.active === false,
  };
  const out = { ran_at: new Date().toISOString(), execution_ids: ex, checks, role_misses: roleMiss, truth, report: r1.committee, summary: { j1: j1.summary, j2: j2.summary, j3: j3.summary },
    skipped: j1.skipped, deals_j1: liveKeys(j1), deals_expected: x1.keys, tasks_per_deal: tasksPerDeal };
  save(f, { ...data, check: out });
  for (const k of ["j1", "j2", "j3"]) console.log(`run   ${k}  ${X[k].out.summary}`);
  console.log(`run   r1  ${r1.committee_summary || r1.committee_error}`);
  const ok = say(checks);
  if (roleMiss.length) console.log(`info  role misses: ${roleMiss.join(", ")}`);
  if (deep(liveKeys(j1)) !== deep(x1.keys)) console.log(`info  j1 deals: ${JSON.stringify(liveKeys(j1))}\ninfo  expected: ${JSON.stringify(x1.keys)}`);
  console.log(`info  skipped by the demo guard in j1: ${JSON.stringify(j1.skipped)}`);
  process.exit(ok ? 0 : 1);
}

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  const cmds = { plan: () => Promise.resolve(plan()), seed, override, check: () => check(args) };
  (cmds[cmd] ? cmds[cmd]() : Promise.reject(new Error("usage: node committee_live.js plan | seed | override | check j1=<id> j2=<id> j3=<id> r1=<id> r2=<id>")))
    .catch((e) => { console.error(String(e.message || e)); process.exit(2); });
}

module.exports = { recountCommittee, expectedWorld, expectedDeals, dealKey };
