// SLA watchdog + speed to lead: pure functions, no I/O.
// deploy.py pastes this file (plus sla_glue.js) into the watchdog's "Plan" Code node, so the tests here test what runs in n8n.
// Rules in plain words: RULES.md, "SLA watchdog".

const SLA = {
  // the routing workflow names every first-touch task "[queue] First touch: <name>" (route.js, task.subject)
  firstTouchSubject: /^\[(enterprise_ae|midmarket_ae|smb_ae|sdr|partnerships)\] First touch: /,
  // written into the task body; the next run reads it back, so a task is escalated or measured only once
  escalatedMarker: "SLA missed: escalated",
  measuredMarker: "Speed to lead:",
  lookbackDays: 7, // completed tasks older than this are not read again
  searchLimit: 50, // per search; open + completed together stay inside HubSpot's 100-id batch read
};

function prop(t, k) {
  return t?.properties?.[k] ?? "";
}

// HubSpot sends dates as ISO strings or as epoch milliseconds in a string
function toMs(v) {
  if (v === "" || v === null || v === undefined) return NaN;
  return /^\d+$/.test(String(v)) ? Number(v) : Date.parse(v);
}

function iso(ms) {
  return new Date(ms).toISOString();
}

// clock: the schedule uses the real time; a test run may pass { now } to see what the watchdog does hours from now
function runSettings(body = {}, realNow = Date.now()) {
  const asked = body.now === undefined || body.now === null || body.now === "" ? NaN : toMs(body.now);
  const now = Number.isFinite(asked) ? asked : realNow;
  const ids = (v) => (Array.isArray(v) ? [...new Set(v.map(String).filter((x) => /^\d+$/.test(x)))] : []);
  const complete = ids(body.complete_task_ids);
  const read = ids(body.read_task_ids);
  return {
    now,
    now_iso: iso(now),
    test_clock: Number.isFinite(asked),
    mode: complete.length ? "complete" : read.length ? "read" : "watch",
    complete_task_ids: complete,
    read_task_ids: read,
    completed_since: now - SLA.lookbackDays * 86400e3,
  };
}

function isFirstTouchTask(t) {
  return SLA.firstTouchSubject.test(prop(t, "hs_task_subject"));
}

function isCompleted(t) {
  return prop(t, "hs_task_status") === "COMPLETED";
}

function isOverdue(t, now) {
  const due = toMs(prop(t, "hs_timestamp"));
  return isFirstTouchTask(t) && !isCompleted(t) && Number.isFinite(due) && due < now;
}

function isEscalated(t) {
  return String(prop(t, "hs_task_body")).includes(SLA.escalatedMarker);
}

function isMeasured(t) {
  return String(prop(t, "hs_task_body")).includes(SLA.measuredMarker);
}

// null when the task is not overdue or was escalated before
function escalation(t, now) {
  if (!isOverdue(t, now) || isEscalated(t)) return null;
  const due = toMs(prop(t, "hs_timestamp"));
  const late = Math.round((now - due) / 60000);
  const line = `${SLA.escalatedMarker} ${iso(now)} (due ${iso(due)}, ${late} min late; priority was ${prop(t, "hs_task_priority") || "none"}).`;
  const body = String(prop(t, "hs_task_body"));
  return { id: String(t.id), properties: { hs_task_priority: "HIGH", hs_task_body: body ? `${body}\n${line}` : line } };
}

// minutes from the moment routing opened the task (= the form submission) to the moment a rep completed it
function minutesToFirstTouch(t) {
  const made = toMs(prop(t, "hs_createdate") || t?.createdAt);
  const done = toMs(prop(t, "hs_task_completion_date"));
  if (!Number.isFinite(made) || !Number.isFinite(done) || done < made) return null;
  return Math.round((done - made) / 60000);
}

// null when there is nothing to record: not a completed first-touch task, already measured, no contact, or no completion time
function speedRecord(t, contactId) {
  if (!isFirstTouchTask(t) || !isCompleted(t) || isMeasured(t) || !contactId) return null;
  const minutes = minutesToFirstTouch(t);
  if (minutes === null) return null;
  return { taskId: String(t.id), contactId: String(contactId), minutes, completedAt: toMs(prop(t, "hs_task_completion_date")) };
}

// tasks: fresh reads of the tasks the searches found; contactOf: task id -> contact id
function plan({ tasks = [], contactOf = {}, now }) {
  const overdue = tasks.filter((t) => isOverdue(t, now));
  const escalations = overdue.map((t) => escalation(t, now)).filter(Boolean);
  const records = tasks.map((t) => speedRecord(t, contactOf[String(t.id)])).filter(Boolean);
  // one contact can have two completed tasks in one run: the contact keeps the latest, both tasks get marked
  const latest = {};
  for (const r of records) if (!latest[r.contactId] || r.completedAt > latest[r.contactId].completedAt) latest[r.contactId] = r;
  const stamp = iso(now);
  const taskUpdates = [
    ...escalations,
    ...records.map((r) => {
      const body = String(prop(tasks.find((t) => String(t.id) === r.taskId), "hs_task_body"));
      const line = `${SLA.measuredMarker} ${r.minutes} min (completed ${iso(r.completedAt)}, recorded ${stamp}).`;
      return { id: r.taskId, properties: { hs_task_body: body ? `${body}\n${line}` : line } };
    }),
  ];
  const contactUpdates = Object.values(latest).map((r) => ({ id: r.contactId, properties: { minutes_to_first_touch: String(r.minutes) } }));
  const firstTouch = tasks.filter(isFirstTouchTask);
  return {
    overdue_ids: overdue.map((t) => String(t.id)),
    escalated_ids: escalations.map((e) => e.id),
    already_escalated_ids: overdue.filter(isEscalated).map((t) => String(t.id)),
    completed_ids: firstTouch.filter(isCompleted).map((t) => String(t.id)),
    speed_records: records,
    task_updates: taskUpdates,
    contact_updates: contactUpdates,
  };
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// the one line each run leaves behind (run output only: nothing is sent to a person)
function summaryLine(p, run) {
  const mins = p.speed_records.map((r) => r.minutes);
  const med = median(mins);
  return (
    `SLA watchdog ${run.now_iso}${run.test_clock ? " (test clock)" : ""}: ` +
    `${p.overdue_ids.length} overdue first-touch tasks, ${p.escalated_ids.length} escalated now, ${p.already_escalated_ids.length} already escalated; ` +
    `${p.completed_ids.length} completed, ${p.speed_records.length} speed-to-lead recorded${med === null ? "" : ` (median ${med} min)`}.`
  );
}

if (typeof module !== "undefined")
  module.exports = { SLA, runSettings, isFirstTouchTask, isOverdue, isEscalated, isMeasured, escalation, minutesToFirstTouch, speedRecord, plan, summaryLine, toMs };
