// Live check for account coverage (feature 11). Run after a reset, `node replay_live.js`, the hand-off check and the committee
// check (`node committee_live.js seed`, its j1..j3, `override`, `check`): the coverage companies include feature 10's four, with
// the roles the committee job stored. The routing and rep decision workflows are active webhooks, so this script posts straight
// to them; the coverage job and the funnel report stay inactive (schedules off), so their runs are manual executions (n8n MCP
// execute_workflow, manual mode, "Test run" trigger), read back here from the n8n REST API by id.
//
//   node coverage_live.js plan      offline: what each run should do, from the fixture world (people-fixture.csv); reads no .env
//   node coverage_live.js seed      the 5 coverage leads twice (pass 2 writes nothing); prints the manual runs that follow
//   (manual run m1: coverage "Test run" with { "mark_targets": [the 6 domains] }; j1: coverage {}; j2: coverage {})
//   node coverage_live.js request   bad requests (each a dry run: 401, 400 x3, 404, 409), a rep seat as a dry run, then the two
//                                   AE requests (Ostlerby operational owner, Grisholt economic buyer) and one resend (no change)
//   (manual runs j3: coverage {}; j4: coverage { "now": <j1's now + 91 days> }; r1, r2: funnel report { "now": <j4's now> })
//   node coverage_live.js check j1=<id> j2=<id> j3=<id> j4=<id> r1=<id> r2=<id> [m1=<id>]
//
// The fixture's mover and new hire start on 2027-03-01 (FIXTURE_LATER): live run 1 must run before that date (or pass a
// { "now" } before it), and run 4's { "now" } (run 1 + 91 days) falls on or after it.
// Writes coverage-live-<date>.json (seed), adds to the newest one (request, check). N8N_URL, N8N_API_KEY,
// INBOUND_DEMO_WEBHOOK_KEY and the workflow ids come from .env (env.js), are read only by the network subcommands (never at
// require time: the unit tests require this file), and are never printed. The capture workflow is called with
// `x-capture-key`: the SHA-256 of INBOUND_DEMO_WEBHOOK_KEY, computed here, never printed.
const fs = require("node:fs");
const path = require("node:path");
const { COVERAGE, SEATS, planCoverage, validateFillRequest, planFillRequest, coverageSummary } = require("./coverage.js");
const { coverageProvider } = require("./coverage_provider.js");
const { readCsv, replay } = require("./replay.js");

const DAY = 864e5;

function ms(v) {
  const s = v === null || v === undefined ? "" : String(v).trim();
  if (!s) return null;
  const t = /^\d+$/.test(s) ? Number(s) : Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

// ---- the SQL recount of the report's coverage section, from the rows a report read (coverageStored) ----
function recountCoverage(stored) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE params(now INT, verified_ms INT, window_ms INT); CREATE TABLE companies(id TEXT, demo INT, target INT, requested TEXT);
    CREATE TABLE company_contacts(company_id TEXT, contact_id TEXT);
    CREATE TABLE contacts(id TEXT, demo INT, seats TEXT, job_change TEXT, former_seat TEXT, email_status TEXT, checked_at INT, created_at INT, role_source TEXT);
    CREATE TABLE seat_names(seat TEXT); CREATE TABLE status_names(st TEXT);`);
  const ins = (sql, rows) => { const st = db.prepare(sql); for (const r of rows) st.run(...r); };
  const low = (v) => String(v ?? "").trim().toLowerCase();
  ins("INSERT INTO params VALUES (?, ?, ?)", [[stored.now, COVERAGE.verifiedDays * DAY, COVERAGE.reportDays * DAY]]);
  ins("INSERT INTO companies VALUES (?, ?, ?, ?)", stored.companies.map((c) => [String(c.id), c.demo ? 1 : 0, c.target ? 1 : 0, c.demo ? low(c.coverage_requested) : ""]));
  ins("INSERT INTO company_contacts VALUES (?, ?)", Object.entries(stored.company_contacts || {}).flatMap(([k, vs]) => vs.map((v) => [String(k), String(v)])));
  ins("INSERT INTO contacts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", stored.contacts.map((c) => (c.demo
    ? [String(c.id), 1, low(c.committee_seat), low(c.job_change), low(c.former_seat), low(c.email_status), ms(c.email_checked_at), ms(c.createdate), low(c.buying_role_source)]
    : [String(c.id), 0, "", "", "", "", null, null, ""])));
  ins("INSERT INTO seat_names VALUES (?)", SEATS.map((s) => [s.id]));
  ins("INSERT INTO status_names VALUES (?)", COVERAGE.statusOrder.map((s) => [s]));
  const rows = db.prepare(fs.readFileSync(path.join(__dirname, "coverage_recount.sql"), "utf8")).all();
  const v = Object.fromEntries(rows.map((r) => [r.k, Number(r.v)]));
  return {
    target_accounts: v.target_accounts,
    seats: Object.fromEntries(COVERAGE.statusOrder.map((s) => [s, v[`seat:${s}`]])),
    fully_covered: v.fully_covered,
    added_by_enrichment: v.added_by_enrichment,
    left_people: v.left_people,
    rechecked: v.rechecked,
    skipped_non_demo: v.skipped_non_demo,
  };
}

// ---- offline: the fixture world, as the live demo will hold it ----
const ROUTING_HOOK = "inbound-lead-demo";
const DECISION_HOOK = "inbound-rep-decision";
const CAPTURE_HOOK = "inbound-targeting-capture";
const WRONG_KEY = "wrong-key-0000000000000000000000000000";
const SEARCH_LAG_MS = 15000; // HubSpot's search finds a new company a few seconds after it is written
const FIXTURE_LATER = Date.parse("2027-03-01T00:00:00Z"); // the mover moves and the new hire starts (people-fixture.csv)
const DEMO_NOW = Date.parse("2026-12-07T04:00:00Z"); // the offline run 1 clock: any run 1 from 2026-11-30 to 2027-02-28 plans the same
const HOUR = 36e5;
// the two AE requests the demo makes after run 2: a seat held only by an unverified person, and a gap
const REQUESTS = [["ostlerby.coverage.example.com", "operational_owner"], ["grisholt.coverage.example.com", "economic_buyer"]];
const REP_ROLES = { C02: "BLOCKER", C06: "DECISION_MAKER" }; // committee_live.js: the two rep overrides feature 10's demo makes
const csv = (f) => readCsv(path.join(__dirname, f));
const leadOf = (r) => { const { expect_queue, expect_roles, expect_source, expect_seats, routed_to_by_hand, ...l } = r; return l; };
const fixture = () => coverageProvider(fs.readFileSync(path.join(__dirname, "people-fixture.csv"), "utf8").replace(/\r/g, ""));

// feature 10's leads with the roles its job stored (and its two rep overrides), the coverage leads, the 6 companies marked
function expectedWorld(now = DEMO_NOW) {
  const st = { contacts: {}, companies: {} };
  const leads = [...csv("committee-leads.csv"), ...csv("coverage-leads.csv")];
  replay(leads.map(leadOf), st);
  const domains = [...new Set(leads.map((l) => l.domain))];
  const companies = domains.map((d, i) => ({
    id: String(31 + i),
    properties: { domain: d, name: leads.find((l) => l.domain === d).company, numberofemployees: st.companies[d].properties.numberofemployees, account_queue: st.companies[d].properties.account_queue || "", abm_target: "true" },
  }));
  const contacts = leads.map((l, i) => ({
    id: String(3100 + i),
    properties: {
      email: l.email, firstname: l.first_name, lastname: l.last_name, jobtitle: l.job_title, createdate: new Date(now - 30 * 864e5).toISOString(),
      ...(l.expect_roles ? { hs_buying_role: REP_ROLES[l.id] || l.expect_roles, buying_role_source: REP_ROLES[l.id] ? "rep" : l.expect_source } : {}),
    },
  }));
  const companyContacts = Object.fromEntries(companies.map((c) => [c.id, contacts.filter((x) => x.properties.email.endsWith("@" + c.properties.domain)).map((x) => x.id)]));
  return { companies, contacts, companyContacts, captured: [] };
}

// what HubSpot and the capture hold after a run's writes (ids from `next`)
function applyPlan(w, p, next) {
  for (const c of p.creates) {
    const id = String(next.id++);
    w.contacts.push({ id, properties: { ...c.properties, ...(c.targeting || {}), createdate: c.properties.email_checked_at } });
    w.companyContacts[c.company_id].push(id);
    for (const e of c.events) w.captured.push({ contact_id: id, seat: e.seat });
  }
  for (const l of p.links || []) w.companyContacts[l.company_id].push(l.contact_id);
  const upd = Object.fromEntries(p.updates.map((u) => [u.id, u]));
  w.contacts = w.contacts.map((x) => (upd[x.id] ? { ...x, properties: { ...x.properties, ...upd[x.id].properties, ...(upd[x.id].targeting || {}) } } : x));
  for (const u of p.updates) for (const e of u.events) w.captured.push({ contact_id: u.id, seat: e.seat });
  const cu = Object.fromEntries(p.company_updates.map((u) => [u.id, u.properties]));
  w.companies = w.companies.map((x) => (cu[x.id] ? { ...x, properties: { ...x.properties, ...cu[x.id] } } : x));
  return w;
}

// the demo story offline: run 1, run 2 (nothing), the two requests, run 3, run 4 at run 1 + 91 days, run 5 (nothing)
function demoRuns(now = DEMO_NOW) {
  const fx = fixture();
  const next = { id: 9000 };
  const run = (w, at) => planCoverage({ ...w, provider: fx, now: at });
  const w = expectedWorld(now);
  const p1 = run(w, now);
  applyPlan(w, p1, next);
  const p2 = run(w, now + HOUR);
  const requests = REQUESTS.map(([domain, seat]) => {
    const co = w.companies.find((c) => c.properties.domain === domain);
    const people = w.companyContacts[co.id].map((id) => w.contacts.find((c) => c.id === id));
    const r = planFillRequest(validateFillRequest({ action: "fill_request", company_domain: domain, seat }), co, people, now + 1.5 * HOUR);
    co.properties = { ...co.properties, ...r.properties };
    return { domain, seat, status: r.status, changed: r.changed, message: r.message };
  });
  const p3 = run(w, now + 2 * HOUR);
  applyPlan(w, p3, next);
  const later = now + 91 * 864e5;
  const p4 = run(w, later);
  applyPlan(w, p4, next);
  const p5 = run(w, later + HOUR);
  return { now, later, p1, p2, requests, p3, p4, p5, world: w };
}

const statusesOf = (p) => Object.fromEntries(p.accounts.map((a) => [a.domain, SEATS.map((s) => a.seats[s.id].status).join(",")]));
const targetingAdds = (p) => p.creates.filter((c) => c.targeting).length + p.updates.filter((u) => u.targeting).length;

function plan() {
  const x = demoRuns();
  const iso = (t) => new Date(t).toISOString();
  const short = (d) => d.split(".")[0];
  const emails = (p) => p.creates.map((c) => c.email).sort().join(", ") || "none";
  console.log(`offline clock: run 1 at ${iso(x.now)}, run 4 at ${iso(x.later)} (run 1 + 91 days)`);
  console.log(`the fixture's mover and new hire start ${iso(FIXTURE_LATER).slice(0, 10)}: live run 1 must run before that date (or pass a { "now" } before it); run 4 passes { "now": run 1 + 91 days }, on or after it`);
  const leads = csv("coverage-leads.csv");
  console.log(`seed: ${leads.length} leads from coverage-leads.csv, twice (pass 2 writes nothing); then m1 marks ${x.p1.accounts.length} target accounts: ${x.p1.accounts.map((a) => a.domain).join(", ")}`);
  console.log(`seats, in seats.json order: ${SEATS.map((s) => s.id).join(", ")}`);
  const show = (name, p) => {
    console.log(`${name}: ${coverageSummary(p, "(offline)").replace(/^Account coverage \(offline\): /, "")}`);
    for (const a of p.accounts) console.log(`  ${short(a.domain).padEnd(12)} ${a.queue.padEnd(14)} ${SEATS.map((s) => a.seats[s.id].status).join(", ")}`);
  };
  show("run 1", x.p1);
  console.log(`run 1 creates: ${emails(x.p1)}`);
  console.log(`run 1 never creates hollis@grisholt.coverage.example.com (invalid email); juno@marrowfield.committee.example.com is added unverified (email unknown)`);
  console.log(`run 1 targeting: ${targetingAdds(x.p1)} contacts get targeting after ${x.p1.events.length} events are posted`);
  console.log(`run 2 writes nothing: ${x.p2.counts.changes} changes, ${x.p2.events.length} events`);
  for (const r of x.requests) console.log(`request: ${short(r.domain)} ${r.seat}: ${r.status} ${r.changed ? "changed" : "unchanged"} (${r.message})`);
  show("run 3", x.p3);
  console.log(`run 3 creates: ${emails(x.p3)}`);
  show("run 4", x.p4);
  console.log(`run 4 creates: ${emails(x.p4)}; ${x.p4.counts.left_people} marked left (${x.p4.updates.filter((u) => u.properties.job_change === "left").map((u) => u.email).join(", ")})`);
  console.log(`run 5 writes nothing: ${x.p5.counts.changes} changes, ${x.p5.events.length} events`);
  const seen = new Set([x.p1, x.p3, x.p4].flatMap((p) => Object.entries(p.counts.seats).filter(([, n]) => n).map(([k]) => k)));
  console.log(`every seat status appears across runs 1, 3 and 4: ${COVERAGE.statusOrder.every((s) => seen.has(s)) ? "yes" : "no"} (${COVERAGE.statusOrder.filter((s) => seen.has(s)).join(", ")})`);
  console.log(`the capture should hold ${x.world.captured.length} events, one per contact and seat`);
}

// ---- network ----
function connect() {
  const { loadEnv, need } = require("./env.js");
  const env = loadEnv(); // .env path: env.js
  const base = need(env, "N8N_URL").replace(/\/$/, "");
  const key = need(env, "INBOUND_DEMO_WEBHOOK_KEY");
  const captureKey = require("node:crypto").createHash("sha256").update(key).digest("hex");
  const send = async (hook, body, headers) => {
    const res = await fetch(`${base}/webhook/${hook}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
    return { ...json, http: res.status };
  };
  return {
    // the routing and rep decision webhooks: x-demo-key (k: undefined = the right key, null = none, a string = that one)
    post: (hook, body, k) => { const sent = k === undefined ? key : k; return send(hook, body, sent === null ? {} : { "x-demo-key": sent }); },
    // the targeting capture: x-capture-key, the key's SHA-256 (withKey false = none)
    capture: (body, withKey = true) => send(CAPTURE_HOOK, body, withKey ? { "x-capture-key": captureKey } : {}),
  };
}

function liveFile() {
  const files = fs.readdirSync(__dirname).filter((f) => /^coverage-live-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  if (!files.length) throw new Error("no coverage-live-<date>.json: run `node coverage_live.js seed` first");
  const f = path.join(__dirname, files[files.length - 1]);
  return { f, data: JSON.parse(fs.readFileSync(f, "utf8")) };
}
const save = (f, data) => fs.writeFileSync(f, JSON.stringify(data, null, 1));
const say = (checks) => { for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`); return Object.values(checks).every(Boolean); };
const fill = (company_domain, seat, extra = {}) => ({ company_domain, seat, action: "fill_request", ...extra });

async function seed() {
  const { post } = connect();
  const leads = csv("coverage-leads.csv");
  const pass1 = [], pass2 = [];
  for (const l of leads) {
    const r = { id: l.id, ...(await post(ROUTING_HOOK, leadOf(l))) };
    pass1.push(r);
    if (r.company_action === "create") await new Promise((ok) => setTimeout(ok, SEARCH_LAG_MS));
  }
  for (const l of leads) pass2.push({ id: l.id, ...(await post(ROUTING_HOOK, leadOf(l))) });
  const want = Object.fromEntries(leads.map((r) => [r.id, r.expect_queue]));
  const companies = new Set(pass1.map((r) => r.company_id).filter(Boolean));
  const checks = {
    [`pass 1: all ${leads.length} leads answered 200, queues as planned`]: pass1.every((r) => r.http === 200 && r.queue === want[r.id]),
    "pass 1: 2 new companies (Ostlerby, Grisholt)": companies.size === 2,
    [`pass 2: ${leads.length}/${leads.length} duplicate, nothing created`]: pass2.every((r) => r.http === 200 && r.duplicate && !r.deal_id && !r.task_id && r.company_action !== "create"),
    "pass 2: exactly 1 company per coverage domain (company_matches = 1)": pass2.every((r) => r.company_matches === 1),
  };
  const ran_at = new Date().toISOString();
  const f = path.join(__dirname, `coverage-live-${ran_at.slice(0, 10)}.json`);
  save(f, { ran_at, seed: { checks, pass1, pass2 } });
  for (const r of pass1) console.log(`run   ${r.id}  ${r.http} ${String(r.queue).padEnd(13)} company ${r.company_action}`);
  const domains = expectedWorld().companies.map((c) => c.properties.domain);
  console.log(`next  m1: coverage "Test run" with ${JSON.stringify({ mark_targets: domains })}`);
  console.log("next  j1: coverage \"Test run\" with {} (before 2027-03-01); j2: the same again; then node coverage_live.js request");
  process.exit(say(checks) ? 0 : 1);
}

// a demo company that is not a target account: the first leads.csv company the routing makes
function nonTargetDomain() {
  const leads = csv("leads.csv");
  const st = { contacts: {}, companies: {} };
  replay(leads.map(leadOf), st);
  return Object.keys(st.companies).find((d) => d.endsWith(".example.com"));
}

async function request() {
  const { post } = connect();
  const { f, data } = liveFile();
  const [[ostlerby, opSeat], [grisholt, ebSeat]] = REQUESTS;
  const other = nonTargetDomain();
  const kit = csv("coverage-leads.csv").find((r) => r.id === "V03").email;
  const dry = { dry_run: true };
  const bad = {
    no_key: await post(DECISION_HOOK, fill(ostlerby, opSeat, dry), null),
    wrong_key: await post(DECISION_HOOK, fill(ostlerby, opSeat, dry), WRONG_KEY),
    two_kinds: await post(DECISION_HOOK, fill(ostlerby, opSeat, { ...dry, buying_role: "CHAMPION" })),
    unknown_seat: await post(DECISION_HOOK, fill(ostlerby, "kingmaker", dry)),
    no_company: await post(DECISION_HOOK, { seat: ebSeat, action: "fill_request", ...dry }),
    nobody: await post(DECISION_HOOK, fill("nobody.coverage.example.com", ebSeat, dry)),
    not_target: await post(DECISION_HOOK, fill(other, ebSeat, dry)),
  };
  const seatDry = await post(DECISION_HOOK, { email: kit, seat: opSeat, ...dry });
  const r1 = await post(DECISION_HOOK, fill(ostlerby, opSeat));
  const r1again = await post(DECISION_HOOK, fill(ostlerby, opSeat));
  const r2 = await post(DECISION_HOOK, fill(grisholt, ebSeat));
  const checks = {
    "bad requests: no key 401, wrong key 401, two kinds 400, unknown seat 400, no company 400, unknown company 404, not a target account 409; none wrote":
      Object.values(bad).map((b) => b.http).join(",") === "401,401,400,400,400,404,409" && Object.values(bad).every((b) => !b.written),
    "a rep seat as a dry run: 200, would change, nothing written": seatDry.http === 200 && seatDry.changed === true && !seatDry.written,
    "Ostlerby operational owner requested: 200 changed, written; the same again: 200, no change":
      r1.http === 200 && r1.changed === true && r1.written === true && r1again.http === 200 && r1again.changed === false && !r1again.written,
    "Grisholt economic buyer requested: 200 changed, written": r2.http === 200 && r2.changed === true && r2.written === true,
  };
  save(f, { ...data, request: { checks, bad, seat_dry: seatDry, requests: [r1, r1again, r2] } });
  console.log(`run   bad requests: ${Object.entries(bad).map(([k, b]) => `${k} ${b.http}`).join(", ")}`);
  console.log(`run   seat dry run ${seatDry.http}; requests ${[r1, r1again, r2].map((r) => `${r.http} ${r.changed ? "changed" : "unchanged"}`).join(", ")}`);
  console.log("next  j3: coverage \"Test run\" with {}; j4: coverage with { \"now\": <j1's now + 91 days> }; r1, r2: funnel report with { \"now\": <j4's now> }");
  process.exit(say(checks) ? 0 : 1);
}

// the funnel report's search and batch-read nodes (funnel_live.js READ_NODES)
const REPORT_READS = ["Count contacts", "Find contacts", "Read links", "Read records", "Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks",
  "Find open deals", "Companies of deals", "Contacts of deals", "Read deal companies", "Contacts of companies", "Read committee contacts",
  "Find target accounts", "Contacts of targets", "Read coverage contacts"];

async function check(args) {
  const { loadEnv, need } = require("./env.js");
  const env = loadEnv();
  const base = need(env, "N8N_URL").replace(/\/$/, "");
  const key = need(env, "N8N_API_KEY");
  const ids = { coverage: need(env, "INBOUND_WF_COVERAGE_ID"), funnel: need(env, "INBOUND_WF_FUNNEL_ID"), capture: need(env, "INBOUND_WF_CAPTURE_ID") };
  const api = async (p) => {
    const res = await fetch(base + "/api/v1" + p, { headers: { "X-N8N-API-KEY": key, accept: "application/json" } });
    if (res.status !== 200) throw new Error(`GET ${p.split("?")[0]} -> ${res.status}`);
    return res.json();
  };
  const { capture } = connect();
  const { f, data } = liveFile();
  if (!data.request) throw new Error(`${f} has no request step: run \`node coverage_live.js request\` after j2`);
  const ex = Object.fromEntries(args.map((a) => a.split("=")));
  const names = ["j1", "j2", "j3", "j4", "r1", "r2"];
  for (const k of names) if (!ex[k]) throw new Error(`missing ${k}=<execution id>`);
  const X = {};
  for (const k of [...names, ...(ex.m1 ? ["m1"] : [])]) {
    const e = await api(`/executions/${ex[k]}?includeData=true`);
    const rd = e.data?.resultData?.runData || {};
    const node = k.startsWith("r") ? "Coverage section" : k === "m1" ? "Marks summary" : "Summary";
    X[k] = { workflowId: String(e.workflowId), status: e.status, mode: e.mode, nodes: Object.keys(rd), out: rd[node]?.[0]?.data?.main?.[0]?.[0]?.json || {} };
  }
  const cw = await api(`/workflows/${ids.coverage}`);
  const fw = await api(`/workflows/${ids.funnel}`);
  const kw = await api(`/workflows/${ids.capture}`);
  const held = await capture({ list: true });
  const noKey = await capture({ list: true }, false);
  const x = demoRuns();
  const [j1, j2, j3, j4, r1, r2] = names.map((k) => X[k].out);
  const st = (o) => Object.fromEntries((o.accounts || []).map((a) => [a.domain, SEATS.map((s) => a.seats?.[s.id]?.status).join(",")]));
  const deep = (v) => JSON.stringify(v, (k, y) => (y && typeof y === "object" && !Array.isArray(y) ? Object.fromEntries(Object.keys(y).sort().map((z) => [z, y[z]])) : y));
  const made = (o) => (o.creates || []).map((c) => c.email).sort();
  const writes = (x2, w) => x2.nodes.filter((n) => w.nodes.find((y) => y.name === n)?.type === "n8n-nodes-base.httpRequest" && !REPORT_READS.includes(n));
  const events = held.events || [];
  const keys = new Set(events.map((e) => `${e.contact_id}|${e.seat}`));
  const truth = r1.coverage_stored ? recountCoverage(r1.coverage_stored) : null;
  const shape = (c) => c && { target_accounts: c.target_accounts, seats: c.seats, fully_covered: c.fully_covered, added_by_enrichment: c.added_by_enrichment, left_people: c.left_people, rechecked: c.rechecked, skipped_non_demo: c.skipped_non_demo };
  const checks = {
    ...data.seed.checks,
    ...data.request.checks,
    "6 test runs: manual executions, all succeeded (j1..j4 of the coverage job; r1, r2 of the funnel report)":
      names.every((k) => X[k].status === "success" && X[k].mode === "manual") && ["j1", "j2", "j3", "j4"].every((k) => X[k].workflowId === String(ids.coverage)) &&
      ["r1", "r2"].every((k) => X[k].workflowId === String(ids.funnel)),
    ...(X.m1 ? { "m1: the 6 coverage companies are target accounts (marked now or already)": X.m1.status === "success" && (X.m1.out.companies || []).length === 6 && (X.m1.out.missing || []).length === 0 } : {}),
    [`j1: before ${new Date(FIXTURE_LATER).toISOString().slice(0, 10)} (the fixture's later date)`]: Date.parse(j1.now) < FIXTURE_LATER,
    [`j1: every account's seats = the offline plan (${x.p1.accounts.length} accounts)`]: deep(st(j1)) === deep(statusesOf(x.p1)),
    [`j1: ${x.p1.creates.length} contacts created = the offline plan, each linked to its company`]: deep(made(j1)) === deep(made(x.p1)) && (j1.wrote?.contacts_created || []).length === x.p1.creates.length,
    [`j1: events posted, then targeting on ${targetingAdds(x.p1)} contacts; nothing skipped by the demo guard`]:
      j1.wrote?.events_posted === true && j1.wrote?.targeting_written === targetingAdds(x.p1) && deep(j1.skipped) === deep(x.p1.skipped),
    "j2: writes nothing (0 changes, 0 events)": j2.counts?.changes === 0 && (j2.events || []).length === 0,
    "j3: the requested Ostlerby seat filled by a valid person; Grisholt's request stands": deep(made(j3)) === deep(made(x.p3)) && deep(st(j3)) === deep(statusesOf(x.p3)),
    [`j4: at run 1 + 91 days (on or after ${new Date(FIXTURE_LATER).toISOString().slice(0, 10)})`]: Date.parse(j4.now) >= FIXTURE_LATER && Date.parse(j4.now) - Date.parse(j1.now) >= 91 * 864e5,
    "j4: the mover marked left at Ostlerby, the mover and the new hire created at Grisholt, every seat = the offline plan":
      j4.counts?.left_people === 1 && deep(made(j4)) === deep(made(x.p4)) && deep(st(j4)) === deep(statusesOf(x.p4)),
    [`j4: ${x.p4.counts.rechecked} emails rechecked`]: j4.counts?.rechecked === x.p4.counts.rechecked,
    [`capture: ${x.world.captured.length} events held, one per contact and seat (no duplicate stored)`]: held.http === 200 && events.length === x.world.captured.length && keys.size === events.length,
    "capture: no x-capture-key, 401": noKey.http === 401,
    "report: coverage section = the SQL recount (coverage_recount.sql) of the rows r1 read": Boolean(r1.coverage) && deep(shape(r1.coverage)) === deep(truth),
    "report: seats as j4 left them": Boolean(r1.coverage) && deep(r1.coverage.seats) === deep(x.p4.counts.seats) && r1.coverage.target_accounts === x.p4.counts.target_accounts,
    "report: r1 = r2": deep(r1.coverage) === deep(r2.coverage),
    "report: r1 and r2 made 0 writes (only search and batch-read nodes ran)": writes(X.r1, fw).length === 0 && writes(X.r2, fw).length === 0,
    "coverage and funnel workflows inactive (schedules off); the capture active (webhook only)": cw.active === false && fw.active === false && kw.active === true,
  };
  const out = { ran_at: new Date().toISOString(), execution_ids: ex, checks, truth, report: r1.coverage, summary: { j1: j1.summary, j2: j2.summary, j3: j3.summary, j4: j4.summary } };
  save(f, { ...data, check: out });
  for (const k of ["j1", "j2", "j3", "j4"]) console.log(`run   ${k}  ${X[k].out.summary}`);
  console.log(`run   r1  ${r1.coverage_summary || r1.coverage_error}`);
  const ok = say(checks);
  if (deep(st(j1)) !== deep(statusesOf(x.p1))) console.log(`info  j1 seats: ${JSON.stringify(st(j1))}\ninfo  expected: ${JSON.stringify(statusesOf(x.p1))}`);
  process.exit(ok ? 0 : 1);
}

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  const cmds = { plan: () => Promise.resolve(plan()), seed, request, check: () => check(args) };
  (cmds[cmd] ? cmds[cmd]() : Promise.reject(new Error("usage: node coverage_live.js plan | seed | request | check j1=<id> j2=<id> j3=<id> j4=<id> r1=<id> r2=<id> [m1=<id>]")))
    .catch((e) => { console.error(String(e.message || e)); process.exit(2); });
}

module.exports = { recountCoverage, expectedWorld, applyPlan, demoRuns, statusesOf, FIXTURE_LATER, DEMO_NOW, REQUESTS };
