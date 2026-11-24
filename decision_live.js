// Live check for feature 6 (rep accept / reject), run after a reset + `node replay_live.js`.
// The rep decision workflow is active (webhook only, no schedule), so this script posts straight to its webhook.
//
//   node decision_live.js run                 accepts, rejects, bad input, resends, then reads every field back from HubSpot
//   node decision_live.js watchdog <exec id>  after one manual watchdog run: accepted leads got their speed-to-lead record
//
// Read-back = a `dry_run: true` decision: the workflow reads the contact, its deals and its tasks by id and writes nothing.
// Writes decision-live-<date>.json. N8N_URL and N8N_API_KEY come from .env (env.js) and are never printed.
const fs = require("node:fs");
const path = require("node:path");
const { recycleDate, DECISION } = require("./decision.js");

const { loadEnv, need } = require("./env.js");
const env = loadEnv(); // .env path: env.js
const WATCHDOG_ID = need(env, "INBOUND_WF_WATCHDOG_ID"); // deploy.py prints it when it creates the workflow
const BASE = env.N8N_URL.replace(/\/$/, "");
const HOOK = BASE + "/webhook/inbound-rep-decision";
// the webhooks need the shared key (README, "Webhook key"): INBOUND_DEMO_WEBHOOK_KEY from .env (env.js), sent as x-demo-key, never printed
const KEY = env.INBOUND_DEMO_WEBHOOK_KEY;

async function post(body, key = KEY) {
  const headers = { "content-type": "application/json", ...(key === null ? {} : { "x-demo-key": key }) };
  const res = await fetch(HOOK, { method: "POST", headers, body: JSON.stringify(body) });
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the leads the newest live replay made: email, contact id, queue, deal id, task id
function demo() {
  const file = fs.readdirSync(__dirname).filter((f) => /^replay-live-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop();
  const live = JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8"));
  const emails = Object.fromEntries(require("./replay.js").readCsv(path.join(__dirname, "leads.csv")).map((l) => [l.id, l.email.trim().toLowerCase()]));
  return { file, ranAt: live.ran_at, leads: Object.fromEntries(live.first.map((r) => [r.id, { email: emails[r.id], contact_id: String(r.contact_id), queue: r.queue, deal_id: r.deal_id ? String(r.deal_id) : null, task_id: r.task_id ? String(r.task_id) : null }])) };
}

const NOTE = { L01: "She runs ops; the buyer is the CRO.", L07: "Asked us to come back after their Q1 planning." };
// what each lead should hold afterwards. lifecycle = what routing gave it (never moved backward by a reject)
const PLAN = [
  { id: "L03", decision: "accept", note: "Discovery call booked." },
  { id: "L09", decision: "accept" },
  { id: "L01", decision: "reject", reason: "not_the_buyer", note: NOTE.L01 },
  { id: "L07", decision: "reject", reason: "bad_timing", note: NOTE.L07 },
  { id: "L04", decision: "reject", reason: "no_budget" },
  { id: "L12", decision: "reject", reason: "spam_or_competitor" },
];

async function run() {
  const d = demo();
  const L = d.leads;
  const body = (p) => ({ email: L[p.id].email, decision: p.decision, reason: p.reason, note: p.note });
  const first = {};
  for (const p of PLAN) first[p.id] = await post(body(p));
  const bad = {
    no_reason: await post({ email: L.L05.email, decision: "reject", note: "no reason given" }),
    unknown_reason: await post({ email: L.L05.email, decision: "reject", reason: "too_expensive" }),
    unknown_contact: await post({ email: "nobody@never-routed.example.com", decision: "accept" }),
    nurture: await post({ email: L.L02.email, decision: "reject", reason: "bad_timing" }),
    // a valid reject of L05 with no key, then with a wrong key: 401 both times; the L05 read-back below shows nothing was written
    no_key: await post({ email: L.L05.email, decision: "reject", reason: "no_budget" }, null),
    wrong_key: await post({ email: L.L05.email, decision: "reject", reason: "no_budget" }, "wrong-key-0000000000000000000000000000"),
  };
  // resends: same decision again (L07 by contact id, to use that path too)
  const resend = {
    L03: await post(body(PLAN[0])),
    L01: await post(body(PLAN[2])),
    L07: await post({ contact_id: L.L07.contact_id, decision: "reject", reason: "bad_timing", note: NOTE.L07 }),
  };
  await sleep(3000);
  const back = {};
  for (const p of PLAN) back[p.id] = await post({ ...body(p), dry_run: true });
  back.L05 = await post({ email: L.L05.email, decision: "accept", dry_run: true });

  const c = (id) => back[id].stored?.contact || {};
  const deal = (id) => (back[id].stored?.deals || []).find((x) => x.id === L[id].deal_id) || {};
  const tasks = (id) => back[id].stored?.tasks || [];
  const task = (id) => tasks(id).find((t) => t.id === L[id].task_id) || {};
  const at = (id, k) => first[id].contact_update?.properties?.[k];
  const sameTime = (a, b) => Boolean(a) && Boolean(b) && Date.parse(a) === Date.parse(b);
  const blank = (v) => v === null || v === undefined || v === "";
  const ok200 = (r) => r.http === 200 && r.status === 200;

  const accepted = ["L03", "L09"];
  const rejected = ["L01", "L07", "L04", "L12"];
  const sdrTask = tasks("L01").filter((t) => t.hs_task_subject?.startsWith("[sdr] First touch: "));
  // lifecycle: accept moves it forward to SQL only if it is behind SQL; a reject never moves it. HubSpot itself moves a contact
  // to "opportunity" when a deal is linked to it, so the AE leads are already past SQL before any rep decides (seen live 23 Nov).
  const O = DECISION.lifecycleOrder;
  const before = (id) => first[id].stored?.contact?.lifecyclestage;
  const lifecycleWant = Object.fromEntries(PLAN.map((p) => {
    const b = before(p.id);
    return [p.id, p.decision === "accept" && O.indexOf(b) < O.indexOf("salesqualifiedlead") ? "salesqualifiedlead" : b];
  }));
  const recycleWant = { L07: recycleDate(Date.parse(at("L07", "rejected_at") || 0), 90), L04: recycleDate(Date.parse(at("L04", "rejected_at") || 0), 180) };

  const checks = {
    "accept L03 + L09: 200, first-touch task completed, deal left open": accepted.every((id) => ok200(first[id]) && first[id].changed && JSON.stringify(first[id].written?.tasks_completed) === JSON.stringify([L[id].task_id]) && first[id].written.deals_closed.length === 0),
    "reject L01 not_the_buyer: 200, midmarket_ae -> sdr, deal closed lost, new SDR task": ok200(first.L01) && first.L01.from === "midmarket_ae" && first.L01.to === "sdr" && JSON.stringify(first.L01.written?.deals_closed) === JSON.stringify([L.L01.deal_id]) && Boolean(first.L01.written.task_created),
    "reject L07 bad_timing: 200, sdr -> nurture, recycle date +90 days": ok200(first.L07) && first.L07.from === "sdr" && first.L07.to === "nurture" && at("L07", "recycle_date") === recycleWant.L07,
    "reject L04 no_budget: 200, smb_ae -> nurture, recycle date +180 days, deal closed lost": ok200(first.L04) && first.L04.to === "nurture" && at("L04", "recycle_date") === recycleWant.L04 && first.L04.written?.deals_closed.length === 1,
    "reject L12 spam_or_competitor: 200, smb_ae -> disqualified, deal closed lost": ok200(first.L12) && first.L12.to === "disqualified" && first.L12.written?.deals_closed.length === 1,
    "reject with no reason -> 400, unknown reason -> 400": bad.no_reason.http === 400 && /reason required/.test((bad.no_reason.errors || []).join()) && bad.unknown_reason.http === 400 && /unknown reason/.test((bad.unknown_reason.errors || []).join()),
    "contact that doesn't exist -> 404; nurture contact (L02, never with a rep) -> 409": bad.unknown_contact.http === 404 && bad.nurture.http === 409,
    "reject with no x-demo-key -> 401, wrong key -> 401 (L05 read-back: nothing written)": bad.no_key.http === 401 && bad.wrong_key.http === 401,
    "resend 3 decisions (L03, L01, L07 by contact id): 200, nothing changed, nothing written": Object.values(resend).every((r) => ok200(r) && r.changed === false && !r.written && /already recorded/.test(r.message)),
    "read-back L03 + L09: accept, accepted_at, IN_PROGRESS, SQL or later, decision_queue, task COMPLETED, deal still open": accepted.every((id) =>
      c(id).rep_decision === "accept" && sameTime(c(id).accepted_at, at(id, "accepted_at")) && c(id).hs_lead_status === "IN_PROGRESS" &&
      O.indexOf(c(id).lifecyclestage) >= O.indexOf("salesqualifiedlead") && c(id).decision_queue === "enterprise_ae" && c(id).routed_to === "enterprise_ae" &&
      task(id).hs_task_status === "COMPLETED" && deal(id).dealstage === "appointmentscheduled"),
    "read-back L01: reject not_the_buyer, routed_to sdr, OPEN, note, deal closedlost with reason, AE task done, 1 open SDR task": (() => {
      const x = c("L01");
      return x.rep_decision === "reject" && x.rejection_reason === "not_the_buyer" && sameTime(x.rejected_at, at("L01", "rejected_at")) && x.routed_to === "sdr" &&
        x.hs_lead_status === "OPEN" && x.decision_queue === "midmarket_ae" && x.decision_note === NOTE.L01 && blank(x.recycle_date) &&
        deal("L01").dealstage === "closedlost" && deal("L01").closed_lost_reason === `not_the_buyer: ${NOTE.L01}` &&
        task("L01").hs_task_status === "COMPLETED" && sdrTask.length === 1 && sdrTask[0].hs_task_status === "NOT_STARTED" && sdrTask[0].id === String(first.L01.written.task_created);
    })(),
    "read-back L07: reject bad_timing, nurture, BAD_TIMING, recycle date, note, SDR task done": c("L07").rejection_reason === "bad_timing" && c("L07").routed_to === "nurture" &&
      c("L07").hs_lead_status === "BAD_TIMING" && c("L07").recycle_date === recycleWant.L07 && c("L07").decision_note === NOTE.L07 && task("L07").hs_task_status === "COMPLETED",
    "read-back L04: reject no_budget, nurture, BAD_TIMING, recycle date, deal closedlost": c("L04").rejection_reason === "no_budget" && c("L04").routed_to === "nurture" &&
      c("L04").hs_lead_status === "BAD_TIMING" && c("L04").recycle_date === recycleWant.L04 && deal("L04").dealstage === "closedlost" && deal("L04").closed_lost_reason === "no_budget",
    "read-back L12: reject spam_or_competitor, disqualified, UNQUALIFIED, no recycle date, deal closedlost": c("L12").rejection_reason === "spam_or_competitor" && c("L12").routed_to === "disqualified" &&
      c("L12").hs_lead_status === "UNQUALIFIED" && blank(c("L12").recycle_date) && deal("L12").dealstage === "closedlost",
    "read-back L05 after the two 400s and the two 401s: no decision fields, still smb_ae / NEW, deal open, task open": blank(c("L05").rep_decision) && blank(c("L05").rejection_reason) && blank(c("L05").rejected_at) &&
      c("L05").routed_to === "smb_ae" && c("L05").hs_lead_status === "NEW" && deal("L05").dealstage === "appointmentscheduled" && task("L05").hs_task_status === "NOT_STARTED" && back.L05.write === false,
    "read-back: lifecycle never moved backward (6/6: accept = forward to SQL or kept if past it, reject = unchanged)": PLAN.every((p) =>
      Boolean(before(p.id)) && c(p.id).lifecyclestage === lifecycleWant[p.id] && O.indexOf(c(p.id).lifecyclestage) >= O.indexOf(before(p.id))),
  };
  const out = { ran_at: new Date().toISOString(), replay_file: d.file, checks, leads: L, first, bad, resend, back };
  fs.writeFileSync(path.join(__dirname, `decision-live-${out.ran_at.slice(0, 10)}.json`), JSON.stringify(out, null, 1));
  for (const id of [...accepted, ...rejected]) console.log(`run   ${id}  ${first[id].message}`);
  for (const [k, v] of Object.entries(bad)) console.log(`run   ${k.padEnd(15)} ${v.http} ${v.message || (v.errors || []).join("; ")}`);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  console.log(`info  lifecycle before -> after: ${PLAN.map((p) => `${p.id} ${before(p.id)} -> ${c(p.id).lifecyclestage}`).join(", ")}`);
  console.log(`info  recycle dates: L07 ${c("L07").recycle_date}, L04 ${c("L04").recycle_date}; L01's new SDR task ${sdrTask[0]?.id ?? "none"}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

async function watchdog(execId) {
  const file = fs.readdirSync(__dirname).filter((f) => /^decision-live-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop();
  const prev = JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8"));
  const L = prev.leads;
  const e = await api(`/executions/${execId}?includeData=true`);
  const s = e.data?.resultData?.runData?.Summary?.[0]?.data?.main?.[0]?.[0]?.json || {};
  const wf = await api(`/workflows/${WATCHDOG_ID}`);
  const recs = Object.fromEntries((s.speed_records || []).map((r) => [r.taskId, r]));
  const decided = ["L03", "L09", "L01", "L07", "L04", "L12"];
  await sleep(2000);
  const back = {};
  for (const id of ["L03", "L09"]) back[id] = await post({ email: L[id].email, decision: "accept", dry_run: true });
  const sdrTask = String(prev.first.L01.written?.task_created);
  const checks = {
    "watchdog: one manual execution of the watchdog workflow, succeeded; workflow still inactive": e.workflowId === WATCHDOG_ID && e.status === "success" && e.mode === "manual" && wf.active === false,
    "speed to lead: recorded for the tasks of the 2 accepted leads (L03, L09)": ["L03", "L09"].every((id) => recs[L[id].task_id] && recs[L[id].task_id].contactId === L[id].contact_id),
    "speed to lead: recorded for the 4 rejected leads' completed tasks too (a reject is a first touch)": ["L01", "L07", "L04", "L12"].every((id) => recs[L[id].task_id]),
    "speed to lead: minutes_to_first_touch in HubSpot = the watchdog's minutes, for L03 and L09": ["L03", "L09"].every((id) => String(back[id].stored?.contact?.minutes_to_first_touch) === String(recs[L[id].task_id]?.minutes)),
    "L01's new SDR task: watched, not overdue, not escalated": !(s.overdue_ids || []).includes(sdrTask) && !(s.escalated_ids || []).includes(sdrTask),
  };
  const out = { ...prev, watchdog: { execution_id: execId, summary: s.summary, speed_records: s.speed_records, checks, back } };
  fs.writeFileSync(path.join(__dirname, file), JSON.stringify(out, null, 1));
  console.log(`run   ${s.summary}`);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  console.log(`info  minutes to first touch: ${decided.map((id) => `${id} ${recs[L[id].task_id]?.minutes ?? "-"}`).join(", ")}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

const [cmd, arg] = process.argv.slice(2);
(cmd === "run" ? run() : cmd === "watchdog" && arg ? watchdog(arg) : Promise.reject(new Error("usage: node decision_live.js run | watchdog <exec id>")))
  .catch((e) => { console.error(String(e.message || e)); process.exit(2); });
