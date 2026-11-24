// Live check for feature 5 (SLA watchdog + speed to lead), run after a reset + `node replay_live.js`.
// The watchdog workflow stays inactive (its hourly schedule is off), so its webhook doesn't listen and n8n's REST API has no
// "run" call: each run is a manual execution of the "Test run" trigger (n8n MCP execute_workflow, manual mode, with the body
// below). This script then reads those executions back from the n8n REST API by id and checks them.
//
//   node watchdog_live.js plan                      prints the 7 test bodies, in order
//   node watchdog_live.js check real=<exec id> w1=<id> w2=<id> complete=<id> w3=<id> w4=<id> read=<id>
//
// Writes watchdog-live-<date>.json. N8N_URL and N8N_API_KEY come from .env (env.js) and are never printed.
const fs = require("node:fs");
const path = require("node:path");
const { readCsv, replay } = require("./replay.js");
const { toMs } = require("./sla.js");

const CLOCK_HOURS = 5; // test clock: 5 h after the replay, past the 1 h and 4 h SLAs, before the 24 h and 48 h ones
const COMPLETE = ["L09", "L07"]; // one escalated enterprise task, one SDR task still inside its SLA

const { loadEnv, need } = require("./env.js");
const env = loadEnv(); // .env path: env.js
const WATCHDOG_ID = need(env, "INBOUND_WF_WATCHDOG_ID"); // deploy.py prints it when it creates the workflow
const api = async (p) => {
  const res = await fetch(env.N8N_URL.replace(/\/$/, "") + "/api/v1" + p, { headers: { "X-N8N-API-KEY": env.N8N_API_KEY, accept: "application/json" } });
  if (res.status !== 200) throw new Error(`GET ${p.split("?")[0]} -> ${res.status}`); // status only, never the URL's host or the key
  return res.json();
};

// the demo tasks the newest live replay created, with the SLA and priority the offline replay predicts for each
function demo() {
  const file = fs.readdirSync(__dirname).filter((f) => /^replay-live-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop();
  const live = JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8"));
  const offline = Object.fromEntries(replay(readCsv(path.join(__dirname, "leads.csv"))).map((r) => [r.id, r]));
  const tasks = live.first.filter((r) => r.task_id).map((r) => ({ lead: r.id, id: String(r.task_id), queue: r.queue, dueHours: offline[r.id].task.dueHours, priority: offline[r.id].task.priority }));
  return { file, ranAt: live.ran_at, tasks };
}

function bodies() {
  const d = demo();
  const now = new Date(Date.parse(d.ranAt) + CLOCK_HOURS * 3600e3).toISOString();
  const byLead = Object.fromEntries(d.tasks.map((t) => [t.lead, t.id]));
  return {
    d,
    now,
    runs: {
      real: {},
      w1: { now },
      w2: { now },
      complete: { complete_task_ids: COMPLETE.map((l) => byLead[l]) },
      w3: { now },
      w4: { now },
      read: { read_task_ids: d.tasks.map((t) => t.id) },
    },
  };
}

async function summaryOf(execId) {
  const e = await api(`/executions/${execId}?includeData=true`);
  const out = e.data?.resultData?.runData?.Summary?.[0]?.data?.main?.[0]?.[0]?.json;
  return { workflowId: e.workflowId, status: e.status, mode: e.mode, out };
}

(async () => {
  const [cmd, ...args] = process.argv.slice(2);
  const b = bodies();
  if (cmd === "plan") {
    console.log(`replay file ${b.d.file}, ran ${b.d.ranAt}; test clock ${b.now}; ${b.d.tasks.length} demo tasks`);
    for (const [k, v] of Object.entries(b.runs)) console.log(`${k.padEnd(8)} ${JSON.stringify(v)}`);
    return;
  }
  if (cmd !== "check") throw new Error("usage: node watchdog_live.js plan | check real=<id> w1=<id> ...");
  const ids = Object.fromEntries(args.map((a) => a.split("=")));
  const runs = {};
  for (const k of Object.keys(b.runs)) {
    if (!ids[k]) throw new Error(`missing ${k}=<execution id>`);
    runs[k] = await summaryOf(ids[k]);
  }
  const wf = await api(`/workflows/${WATCHDOG_ID}`);
  const demoIds = new Set(b.d.tasks.map((t) => t.id));
  const shouldEscalate = b.d.tasks.filter((t) => t.dueHours <= 4).map((t) => t.id).sort();
  const shouldNot = b.d.tasks.filter((t) => t.dueHours > 4);
  const mine = (xs = []) => xs.filter((x) => demoIds.has(String(x))).map(String).sort();
  const same = (a, c) => JSON.stringify(a) === JSON.stringify(c);
  const r = Object.fromEntries(Object.entries(runs).map(([k, v]) => [k, v.out || {}]));
  const readback = Object.fromEntries((r.read.readback || []).map((t) => [t.id, t]));
  const doneIds = b.runs.complete.complete_task_ids;
  const minutesOk = doneIds.filter((id) => {
    const t = readback[id];
    if (!t || !t.completed || !t.created) return false;
    const want = Math.round((toMs(t.completed) - toMs(t.created)) / 60000);
    return String(t.contact_minutes_to_first_touch) === String(want) && t.measured_marks === 1;
  });
  const others = b.d.tasks.filter((t) => !doneIds.includes(t.id));
  const qOf = Object.fromEntries(b.d.tasks.map((t) => [t.id, t.queue]));

  const checks = {
    "7 watchdog runs: manual executions of the watchdog workflow, all succeeded": Object.values(runs).every((x) => x.workflowId === WATCHDOG_ID && x.status === "success" && x.mode === "manual"),
    "watchdog workflow is inactive (hourly schedule off)": wf.active === false,
    "real clock: 0 of the demo tasks overdue, 0 escalated": mine(r.real.overdue_ids).length === 0 && mine(r.real.escalated_ids).length === 0,
    [`test clock +${CLOCK_HOURS}h: ${shouldEscalate.length} tasks with a 1h/4h SLA escalated, ${shouldNot.length} with 24h/48h not`]:
      same(mine(r.w1.escalated_ids), shouldEscalate) && shouldNot.every((t) => !mine(r.w1.overdue_ids).includes(t.id)),
    [`run again: 0 new escalations, ${shouldEscalate.length} already escalated`]: mine(r.w2.escalated_ids).length === 0 && same(mine(r.w2.already_escalated_ids), shouldEscalate),
    [`read-back: the ${shouldEscalate.length} are HIGH with exactly 1 escalation marker`]: shouldEscalate.every((id) => readback[id]?.priority === "HIGH" && readback[id]?.escalated_marks === 1),
    [`read-back: the ${shouldNot.length} not due keep the routing priority and have no marker`]: shouldNot.every((t) => readback[t.id]?.priority === t.priority && readback[t.id]?.escalated_marks === 0),
    [`complete: ${COMPLETE.join(" + ")} tasks marked done`]: same([...(r.complete.completed_task_ids || [])].sort(), [...doneIds].sort()) && doneIds.every((id) => readback[id]?.status === "COMPLETED"),
    "speed to lead: 2 recorded, on the 2 completed tasks": same(mine((r.w3.speed_records || []).map((x) => x.taskId)), [...doneIds].sort()),
    "speed to lead: minutes_to_first_touch in HubSpot = task completed - task created, for 2/2": minutesOk.length === doneIds.length,
    [`speed to lead: the other ${others.length} contacts have no minutes_to_first_touch`]: others.every((t) => readback[t.id] && (readback[t.id].contact_minutes_to_first_touch === null || readback[t.id].contact_minutes_to_first_touch === "")),
    "run again: 0 new speed-to-lead records, 0 new escalations": (r.w4.speed_records || []).length === 0 && mine(r.w4.escalated_ids).length === 0 && mine(r.w3.escalated_ids).length === 0,
    "every watch run left one summary line": ["real", "w1", "w2", "w3", "w4"].every((k) => typeof r[k].summary === "string" && r[k].summary.startsWith("SLA watchdog ") && !r[k].summary.includes("\n")),
  };
  const notDemo = [...new Set(["real", "w1", "w2", "w3", "w4"].flatMap((k) => (r[k].escalated_ids || []).filter((x) => !demoIds.has(String(x)))))];
  const out = { ran_at: new Date().toISOString(), execution_ids: ids, test_clock: b.now, replay_file: b.d.file, checks, not_demo_escalated: notDemo, by_queue: Object.fromEntries(shouldEscalate.map((id) => [id, qOf[id]])), runs: r };
  fs.writeFileSync(path.join(__dirname, `watchdog-live-${out.ran_at.slice(0, 10)}.json`), JSON.stringify(out, null, 1));
  for (const k of ["real", "w1", "w2", "w3", "w4"]) console.log(`run   ${k.padEnd(3)} ${r[k].summary}`);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  console.log(`info  minutes to first touch: ${doneIds.map((id) => `${b.d.tasks.find((t) => t.id === id).lead} ${readback[id]?.contact_minutes_to_first_touch} min`).join(", ")}`);
  console.log(`info  non-demo tasks escalated: ${notDemo.length ? notDemo.join(", ") : "none"}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
})().catch((e) => { console.error(String(e.message || e)); process.exit(2); });
