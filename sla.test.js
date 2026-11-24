// Run: node --test   (from this folder)
// Feature 5: the SLA watchdog's rules (which tasks are overdue, escalate once, minutes to first touch). RULES.md, "SLA watchdog".
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { SLA, runSettings, isOverdue, escalation, minutesToFirstTouch, speedRecord, plan, summaryLine } = require("./sla.js");
const { route } = require("./route.js");

const T0 = Date.UTC(2026, 10, 23, 9, 0, 0); // routing opened the tasks at 09:00
const H = 3600e3;
// a task as HubSpot returns it, shaped like the one the routing workflow creates
function task(id, queue, { dueHours = 1, status = "NOT_STARTED", priority = "MEDIUM", body = "Score 60.", completedAfterMin, subject } = {}) {
  return {
    id: String(id),
    properties: {
      hs_task_subject: subject ?? `[${queue}] First touch: Test Person, Acme`,
      hs_task_status: status,
      hs_task_priority: priority,
      hs_task_body: body,
      hs_timestamp: new Date(T0 + dueHours * H).toISOString(),
      hs_createdate: new Date(T0).toISOString(),
      hs_task_completion_date: completedAfterMin === undefined ? "" : new Date(T0 + completedAfterMin * 60e3).toISOString(),
    },
  };
}

test("the task subject the routing workflow writes is what the watchdog looks for", () => {
  const r = route({ email: "a@acme.example.com", company: "Acme", employees: "5000", job_title: "VP Sales", source: "demo form", first_name: "Ann" });
  assert.match(r.task.subject, SLA.firstTouchSubject);
});

test("overdue = an open first-touch task whose due time has passed; nothing else counts", () => {
  const now = T0 + 2 * H;
  assert.equal(isOverdue(task(1, "enterprise_ae", { dueHours: 1 }), now), true);
  assert.equal(isOverdue(task(2, "sdr", { dueHours: 24 }), now), false, "not due yet");
  assert.equal(isOverdue(task(3, "midmarket_ae", { dueHours: 2 }), now), false, "due exactly now is not late");
  assert.equal(isOverdue(task(4, "smb_ae", { dueHours: 1, status: "COMPLETED" }), now), false, "completed");
  assert.equal(isOverdue(task(5, "enterprise_ae", { dueHours: 1, subject: "Call Bob back" }), now), false, "a rep's own task");
  assert.equal(isOverdue(task(6, "enterprise_ae", { dueHours: 1, status: "IN_PROGRESS" }), now), true, "started but not done");
});

test("escalation raises priority to HIGH and leaves a marker; a second run finds the marker and does nothing", () => {
  const now = T0 + 5 * H;
  const t = task(1, "smb_ae", { dueHours: 4, priority: "LOW", body: "Score 40.\nThey wrote: hi" });
  const e = escalation(t, now);
  assert.equal(e.properties.hs_task_priority, "HIGH");
  assert.ok(e.properties.hs_task_body.startsWith("Score 40.\nThey wrote: hi\n"), "keeps the routing body");
  assert.match(e.properties.hs_task_body, /SLA missed: escalated 2026-11-23T14:00:00.000Z \(due 2026-11-23T13:00:00.000Z, 60 min late; priority was LOW\)/);
  const after = { ...t, properties: { ...t.properties, ...e.properties } };
  assert.equal(escalation(after, now), null);
  assert.equal(escalation(after, now + 10 * H), null, "still once, hours later");
  // a task already HIGH still gets the marker (escalation is the marker, not only the priority)
  assert.ok(escalation(task(2, "enterprise_ae", { priority: "HIGH" }), now));
});

test("plan: run twice on what HubSpot holds after the first run -> 0 new escalations", () => {
  const now = T0 + 5 * H;
  const tasks = [
    task(1, "enterprise_ae", { dueHours: 1 }),
    task(2, "smb_ae", { dueHours: 4 }),
    task(3, "sdr", { dueHours: 24 }),
    task(4, "partnerships", { dueHours: 48 }),
  ];
  const first = plan({ tasks, now });
  assert.deepEqual(first.escalated_ids, ["1", "2"]);
  const stored = tasks.map((t) => {
    const u = first.task_updates.find((x) => x.id === t.id);
    return u ? { ...t, properties: { ...t.properties, ...u.properties } } : t;
  });
  const second = plan({ tasks: stored, now });
  assert.deepEqual(second.escalated_ids, []);
  assert.deepEqual(second.already_escalated_ids, ["1", "2"]);
  assert.equal(second.task_updates.length, 0);
});

test("minutes to first touch = task completed minus task created, rounded; blank or backwards dates -> none", () => {
  assert.equal(minutesToFirstTouch(task(1, "sdr", { status: "COMPLETED", completedAfterMin: 47.4 })), 47);
  assert.equal(minutesToFirstTouch(task(1, "sdr", { status: "COMPLETED", completedAfterMin: 0.6 })), 1);
  assert.equal(minutesToFirstTouch(task(1, "sdr", { status: "COMPLETED", completedAfterMin: 1500 })), 1500);
  assert.equal(minutesToFirstTouch(task(1, "sdr", { status: "COMPLETED" })), null);
  assert.equal(minutesToFirstTouch(task(1, "sdr", { status: "COMPLETED", completedAfterMin: -5 })), null);
  // HubSpot may send epoch milliseconds in a string
  const t = task(1, "sdr", { status: "COMPLETED" });
  t.properties.hs_createdate = String(T0);
  t.properties.hs_task_completion_date = String(T0 + 90 * 60e3);
  assert.equal(minutesToFirstTouch(t), 90);
});

test("speed to lead is recorded once per task, on the contact; open, unlinked or already measured tasks are skipped", () => {
  const done = task(7, "enterprise_ae", { status: "COMPLETED", completedAfterMin: 12 });
  assert.deepEqual(speedRecord(done, "c1"), { taskId: "7", contactId: "c1", minutes: 12, completedAt: T0 + 12 * 60e3 });
  assert.equal(speedRecord(task(8, "sdr"), "c1"), null, "still open");
  assert.equal(speedRecord(done, undefined), null, "no contact");
  const p = plan({ tasks: [done], contactOf: { 7: "c1" }, now: T0 + H });
  assert.deepEqual(p.contact_updates, [{ id: "c1", properties: { minutes_to_first_touch: "12" } }]);
  const marked = { ...done, properties: { ...done.properties, ...p.task_updates[0].properties } };
  assert.match(marked.properties.hs_task_body, /Speed to lead: 12 min/);
  const again = plan({ tasks: [marked], contactOf: { 7: "c1" }, now: T0 + 2 * H });
  assert.equal(again.contact_updates.length, 0);
  assert.equal(again.speed_records.length, 0);
});

test("two completed tasks for one contact in one run: both marked, the contact keeps the later one", () => {
  const a = task(1, "sdr", { status: "COMPLETED", completedAfterMin: 30 });
  const b = task(2, "sdr", { status: "COMPLETED", completedAfterMin: 90 });
  const p = plan({ tasks: [a, b], contactOf: { 1: "c1", 2: "c1" }, now: T0 + 3 * H });
  assert.equal(p.task_updates.length, 2);
  assert.deepEqual(p.contact_updates, [{ id: "c1", properties: { minutes_to_first_touch: "90" } }]);
});

test("run settings: real clock on the schedule, a test clock only when asked; test ids must be HubSpot ids", () => {
  const real = Date.UTC(2026, 10, 23, 12);
  assert.deepEqual(runSettings({}, real).now, real);
  assert.equal(runSettings({}, real).mode, "watch");
  assert.equal(runSettings({}, real).test_clock, false);
  const t = runSettings({ now: "2026-11-23T20:00:00Z" }, real);
  assert.equal(t.now, Date.UTC(2026, 10, 23, 20));
  assert.equal(t.test_clock, true);
  assert.equal(runSettings({ now: "not a date" }, real).now, real);
  assert.equal(runSettings({ complete_task_ids: ["123", "x; drop", 123] }, real).mode, "complete");
  assert.deepEqual(runSettings({ complete_task_ids: ["123", "x; drop", 123] }, real).complete_task_ids, ["123"]);
  assert.equal(runSettings({ read_task_ids: ["5"] }, real).mode, "read");
});

test("one summary line per run", () => {
  const now = T0 + 5 * H;
  const tasks = [task(1, "enterprise_ae"), task(2, "sdr", { status: "COMPLETED", completedAfterMin: 20 })];
  const line = summaryLine(plan({ tasks, contactOf: { 2: "c2" }, now }), runSettings({ now: new Date(now).toISOString() }));
  assert.equal(line, "SLA watchdog 2026-11-23T14:00:00.000Z (test clock): 1 overdue first-touch tasks, 1 escalated now, 0 already escalated; 1 completed, 1 speed-to-lead recorded (median 20 min).");
  assert.equal(line.includes("\n"), false);
});

test("the n8n Plan node holds the same sla.js + sla_glue.js as this folder", () => {
  const wf = path.join(__dirname, "sla-workflow.json");
  assert.ok(fs.existsSync(wf), "run python3 deploy.py");
  const node = JSON.parse(fs.readFileSync(wf, "utf8")).nodes.find((n) => n.name === "Plan");
  const src = fs.readFileSync(path.join(__dirname, "sla.js"), "utf8").split("\nif (typeof module")[0] + "\n" + fs.readFileSync(path.join(__dirname, "sla_glue.js"), "utf8");
  // git on the Windows drive may check files out with CRLF; deploy.py reads them as LF
  assert.equal(node.parameters.jsCode, src.replace(/\r\n/g, "\n"), "live workflow is out of date: run python3 deploy.py");
  // "Run settings" carries the same sla.js (for runSettings), followed by its two-line glue
  const settings = JSON.parse(fs.readFileSync(wf, "utf8")).nodes.find((n) => n.name === "Run settings");
  const pure = fs.readFileSync(path.join(__dirname, "sla.js"), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
  assert.ok(settings.parameters.jsCode.startsWith(pure + "\n"), "Run settings is out of date: run python3 deploy.py");
});
