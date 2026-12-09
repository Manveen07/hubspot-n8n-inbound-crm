// Live check for the outbound reply hand-off, run after a reset + `node replay_live.js` (the inbound leads must be in HubSpot).
// The hand-off workflow and the rep decision workflow are active webhooks, so this script posts straight to them; the
// watchdog and the funnel report stay inactive (schedules off), so their runs are manual executions (n8n MCP
// execute_workflow, manual mode, with the bodies `outcomes` prints), read back here from the n8n REST API by id.
//
//   node handoff_live.js plan       offline: the 24 answers pass 1 should give, the 6 bad inputs, what a run writes; reads no .env
//   node handoff_live.js smoke      one dry-run inbound rep decision: the old decision path still answers; writes nothing
//   node handoff_live.js run        6 bad requests, 4 before-reads, the 24 replies twice, then a dry-run read-back per email
//   node handoff_live.js outcomes   5 bad outcomes, the 6 outcomes, the 6 again, a dry-run inbound accept; prints the bodies of the
//                                   manual runs: complete (watchdog), w1, w2 (watchdog at run clock + 5 h), read (watchdog
//                                   read-back of the 14 rep tasks), r1, r2 (funnel report at the same clock)
//   node handoff_live.js check complete=<id> w1=<id> w2=<id> read=<id> r1=<id> r2=<id>
//                                   outcomes, watchdog, the report = an independent SQL recount (handoff_recount.sql), funnel guard
//
// Read-back = a `dry_run: true` reply: the workflow reads the contact, its tasks and its notes and writes nothing.
// Writes handoff-live-<date>.json (run), and adds to the newest one (outcomes, check). N8N_URL, N8N_API_KEY,
// INBOUND_DEMO_WEBHOOK_KEY and the workflow ids come from .env (env.js), are read only by the network subcommands (never at
// require time: the unit tests require this file for `recount`), and are never printed.
const fs = require("node:fs");
const path = require("node:path");
const { HANDOFF, handoffToMs } = require("./handoff.js");
const { replyBody, inboundState, replayReplies } = require("./handoff_replay.js");
const { readCsv } = require("./replay.js");
const { loadEnv, need } = require("./env.js");

const HANDOFF_HOOK = "outbound-reply-handoff";
const DECISION_HOOK = "inbound-rep-decision";
const WRONG_KEY = "wrong-key-0000000000000000000000000000";
const BEFORE = ["R05", "R07", "R14", "R17"]; // replies from contacts the inbound replay made: the hand-off must not move their inbound fields
const DO_NOT_CONTACT = ["R18", "R19", "R20", "R21"]; // negative or unsubscribe
const READ_DELAY_MS = 3000; // let HubSpot's association reads catch up before the read-back

// ---- the outcome and watchdog scenario (the same as handoff.test.js seededWorld) ----
const CLOCK_HOURS = 5; // watchdog and report clock: run clock + 5 h. The 4 h hand-offs still open are late; the 24 h ones are not due
// [reply, outcome, reason]: each completes its rep task
const OUTCOMES = [
  ["R01", "meeting_booked", ""],
  ["R02", "worked", ""],
  ["R03", "not_a_fit", "too small for now"],
  ["R09", "wrong_person", "ask their head of revops"],
  ["R05", "already_in_pipeline", "an open deal with the AE"],
  ["R13", "no_response_from_prospect", "no answer to two follow-ups"],
];
const OUTCOME_CODES = ["worked", "meeting_booked", "not_a_fit", "wrong_person", "already_in_pipeline", "no_response_from_prospect"]; // RULES.md
const NO_OUTCOME = ["R08"]; // completed through the watchdog's test path, no outcome (and already late when it landed)
const ESCALATE = ["R04", "R06", "R07", "R11", "R12"]; // open 4 h hand-offs: late at +5 h
const NOT_DUE = ["R14", "R15"]; // open 24 h hand-offs: still LOW at +5 h
const BAD_OUTCOME_ON = "R04"; // the bad outcome requests use this reply's email (each a dry run)
const NOBODY = "nobody@not-a-demo.invalid"; // the reserved .invalid domain: no such contact
// the recount's own copy of the answer times (RULES.md), not HANDOFF.answerHours: the second count must not share the first's numbers
const ANSWER_MIN = { positive: 240, info_request: 240, neutral: 1440 };
const WINDOW_DAYS = 7;
// the funnel workflow's search and batch-read nodes (funnel_live.js READ_NODES; funnel_live.js reads .env when required)
const REPORT_READ_NODES = ["Count contacts", "Find contacts", "Read links", "Read records", "Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks", "Find open deals", "Companies of deals", "Contacts of deals", "Read deal companies", "Contacts of companies", "Read committee contacts", "Find target accounts", "Contacts of targets", "Read coverage contacts"];

const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const lines = (s) => String(s ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
const blank = (v) => v === null || v === undefined || v === "";

// everything a run sends and expects, from the CSVs and the offline replay. `now` = the clock the bodies' received_at hang off
function expected(now) {
  const rows = readCsv(path.join(__dirname, "handoff-replies.csv"));
  const leads = readCsv(path.join(__dirname, "leads.csv"));
  const state = inboundState(leads);
  const inboundEmails = new Set(Object.keys(state.contacts));
  const pass1 = replayReplies(rows, state, { now });
  const pass2 = replayReplies(rows, state, { now });
  const bodies = Object.fromEntries(rows.map((r) => [r.id, replyBody(r, now)]));
  const email = (id) => bodies[id].email.trim().toLowerCase();

  const r01 = { ...bodies.R01, dry_run: true };
  const { reply_id, ...noReplyId } = r01;
  // every bad request is a dry run, so a wrong "Key ok?" / "Valid?" wiring still writes nothing
  const bad = [
    { name: "no key", want: 401, body: r01, key: null, what: "R01's body, no x-demo-key header" },
    { name: "wrong key", want: 401, body: r01, key: WRONG_KEY, what: "R01's body, a wrong x-demo-key" },
    { name: "no reply_id", want: 400, body: noReplyId, what: "R01's body without reply_id" },
    { name: "unknown label", want: 400, body: { ...r01, label: "interested" }, what: 'R01\'s body with label "interested"' },
    // the reserved .invalid domain is the repo's planted non-demo record (funnel_live.js:23); the reset could not remove any other
    { name: "not a demo record", want: 400, body: { ...r01, email: "probe@not-a-demo.invalid", company_domain: "not-a-demo.invalid" }, what: "R01's body on not-a-demo.invalid" },
    { name: "thread not a list", want: 400, body: { ...r01, thread: "x" }, what: 'R01\'s body with thread "x"' },
  ];
  const before = BEFORE.map((id) => ({ id, body: { ...bodies[id], reply_id: `kl-r-before-${id}`, label: "positive", dry_run: true } }));
  // read-back: each distinct email's first row, its own reply_id, label positive, dry run
  const seen = new Set();
  const back = rows.filter((r) => !seen.has(email(r.id)) && seen.add(email(r.id))).map((r) => ({ id: r.id, email: email(r.id), body: { ...bodies[r.id], label: "positive", dry_run: true } }));

  const subjects = pass1.flatMap((g) => g.task_subjects);
  const counts = {
    contacts_new: Object.keys(state.contacts).filter((e) => !inboundEmails.has(e)).length,
    companies: pass1.filter((g) => g.company_action === "create").length,
    notes_created: pass1.filter((g) => g.note_action === "create").length,
    notes_appended: pass1.filter((g) => g.note_action === "append").length,
    handoff_tasks: subjects.filter((s) => HANDOFF.subjects.handoff.test(s)).length,
    referral_tasks: subjects.filter((s) => HANDOFF.subjects.referral.test(s)).length,
    log_lines: Object.values(state.contacts).reduce((n, c) => n + lines(c.properties.agency_reply_log).length, 0),
  };
  return { rows, bodies, email, inboundEmails, pass1, pass2, bad, before, back, subjects, counts };
}

function plan() {
  const x = expected(Date.now());
  console.log(`pass 1: ${x.pass1.length} replies from handoff-replies.csv, the answers the live run must match (status, queue)`);
  for (const g of x.pass1)
    console.log(`${g.id}  ${g.reply_id}  ${g.status.padEnd(9)} ${String(g.queue || "-").padEnd(13)} company ${g.company_action.padEnd(6)} note ${g.note_action.padEnd(6)} ${g.task_subjects.join(" | ") || "no task"}`);
  const p2 = x.pass2.filter((g) => g.status === "duplicate" || g.status === "ignored").length;
  console.log(`pass 2: ${p2}/${x.pass2.length} answers duplicate or ignored`);
  console.log(`bad inputs (each with dry_run: true; none may write):`);
  for (const b of x.bad) console.log(`bad   ${b.want}  ${b.name.padEnd(18)} ${b.what}`);
  const c = x.counts;
  console.log(`writes of a run (pass 1 only): ${c.contacts_new} contacts, ${c.companies} companies, ${c.notes_created} notes created + ${c.notes_appended} appended, ` +
    `${c.handoff_tasks + c.referral_tasks} tasks (${c.handoff_tasks} hand-off, ${c.referral_tasks} referral), ${c.log_lines} agency_reply_log lines`);
  console.log(`writes nothing: the ${x.bad.length} bad requests, ${x.before.length} before-reads (${BEFORE.join(", ")}), pass 2, ${x.back.length} read-backs`);
}

// N8N_URL and the key are read here, never at require time, and never printed
function connect() {
  const env = loadEnv(); // .env path: env.js
  const base = need(env, "N8N_URL").replace(/\/$/, "");
  const key = need(env, "INBOUND_DEMO_WEBHOOK_KEY");
  // k: undefined = the real key, null = no header, a string = that (wrong) key
  return async function post(hook, body, k) {
    const sent = k === undefined ? key : k;
    const headers = { "content-type": "application/json", ...(sent === null ? {} : { "x-demo-key": sent }) };
    const res = await fetch(`${base}/webhook/${hook}`, { method: "POST", headers, body: JSON.stringify(body) });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
    return { ...json, http: res.status }; // the real HTTP status, never the body's own "http" field
  };
}

async function smoke() {
  const post = connect();
  const l03 = readCsv(path.join(__dirname, "leads.csv")).find((l) => l.id === "L03").email.trim().toLowerCase();
  const a = await post(DECISION_HOOK, { email: l03, decision: "accept", dry_run: true });
  const ok = (a.http === 200 || (a.http === 404 && a.message === "no contact with that email or id")) && "decision" in a && "deal_updates" in a && !("outcome" in a);
  console.log(`run   L03 dry-run accept: ${a.http} ${a.message ?? ""}`);
  console.log(`${ok ? "PASS" : "FAIL"}  inbound rep decision still answers the old way (200 or 404, decision + deal_updates, no outcome)`);
  process.exit(ok ? 0 : 1);
}

async function run() {
  const post = connect();
  const now = Date.now();
  const x = expected(now);
  const bad = [];
  for (const b of x.bad) bad.push({ name: b.name, want: b.want, ...(await post(HANDOFF_HOOK, b.body, b.key)) });
  const before = {};
  for (const b of x.before) before[b.id] = await post(HANDOFF_HOOK, b.body);
  const pass1 = [], pass2 = [];
  for (const r of x.rows) pass1.push({ id: r.id, ...(await post(HANDOFF_HOOK, x.bodies[r.id])) });
  for (const r of x.rows) pass2.push({ id: r.id, ...(await post(HANDOFF_HOOK, x.bodies[r.id])) });
  await new Promise((r) => setTimeout(r, READ_DELAY_MS));
  const back = {};
  for (const b of x.back) back[b.email] = { id: b.id, ...(await post(HANDOFF_HOOK, b.body)) };

  const p1 = Object.fromEntries(pass1.map((a) => [a.id, a]));
  const off = Object.fromEntries(x.pass1.map((g) => [g.id, g]));
  const backOf = (id) => back[x.email(id)] || {};
  const stored = (id) => backOf(id).stored?.contact || null;
  const c = x.counts;

  // read-back records the hand-off wrote: tasks by subject, thread notes by a "Reply <id> (" header
  const backTasks = Object.values(back).flatMap((a) => a.stored?.tasks || []);
  const handoffTasks = backTasks.filter((t) => HANDOFF.subjects.handoff.test(t.hs_task_subject || ""));
  const referralTasks = backTasks.filter((t) => HANDOFF.subjects.referral.test(t.hs_task_subject || ""));
  const replyIds = [...new Set(x.rows.map((r) => r.reply_id))];
  const threadNotes = Object.values(back).flatMap((a) => a.stored?.notes || []).filter((n) => replyIds.some((id) => String(n.hs_note_body || "").includes(`Reply ${id} (`)));
  const logLines = Object.values(back).reduce((n, a) => n + lines(a.stored?.contact?.agency_reply_log).length, 0);
  // a task's reply: the body the run sent under its "Hand-off id:" (R24 repeats R01's id with the same body)
  const sentById = {};
  for (const r of x.rows) sentById[r.reply_id] ||= x.bodies[r.id];
  const taskReply = (t) => sentById[(/^Hand-off id: (.*)$/m.exec(t.hs_task_body || "") || [])[1]?.trim()];
  const dueOk = (t) => {
    const b = taskReply(t);
    return Boolean(b) && handoffToMs(t.hs_timestamp) === Date.parse(b.received_at) + HANDOFF.answerHours[b.label] * 3600e3 && t.hs_task_priority === HANDOFF.priority[b.label];
  };

  const created = pass1.filter((a) => a.note?.action === "create");
  const appended = pass1.filter((a) => a.note?.action === "append");
  const companies = pass1.filter((a) => a.company?.action === "create").map((a) => a.written?.company_id).filter(Boolean);
  const tasksAfter1 = pass1.reduce((n, a) => n + (a.written?.task_ids || []).length, 0);
  const newEmails = Object.keys(back).filter((e) => !x.inboundEmails.has(e) && back[e].stored?.contact);
  const keep = ["routed_to", "lead_score", "last_submission_id"];
  const r03Note = (backOf("R03").stored?.notes || []).find((n) => n.id === p1.R03.written?.note_id);
  const ignored = (a, id) => a.http === 200 && a.status === "ignored" && a.reply_id === x.bodies[id].reply_id && a.label === x.bodies[id].label;
  const stores = (id) => off[id].status !== "ignored" && off[id].status !== "invalid";
  const hasStored = new Set(x.rows.filter((r) => stores(r.id)).map((r) => x.email(r.id)));

  const checks = {
    "6 bad requests: 401, 401, 400, 400, 400, 400, and no answer carries written": sameList(bad.map((b) => `${b.name}:${b.http}`), x.bad.map((b) => `${b.name}:${b.want}`)) && bad.every((b) => !("written" in b)),
    [`pass 1: ${pass1.length}/${x.rows.length} answered 200, status and queue = offline replay`]: pass1.length === x.rows.length && pass1.every((a) => a.http === 200 && a.status === off[a.id].status && (a.queue ?? null) === (off[a.id].queue ?? null)),
    "R22 and R23 answered ignored, each with its reply_id and label (pass 1 and 2)": ["R22", "R23"].every((id) => ignored(p1[id], id) && ignored(pass2.find((a) => a.id === id), id)),
    [`${c.handoff_tasks} hand-off tasks: expected subjects, due = received + answer time, priority MEDIUM (LOW for neutral)`]: handoffTasks.length === c.handoff_tasks &&
      sameList(handoffTasks.map((t) => t.hs_task_subject), x.subjects.filter((s) => HANDOFF.subjects.handoff.test(s))) && handoffTasks.every(dueOk),
    [`${c.referral_tasks} referral tasks`]: referralTasks.length === c.referral_tasks && sameList(referralTasks.map((t) => t.hs_task_subject), x.subjects.filter((s) => HANDOFF.subjects.referral.test(s))),
    [`${c.notes_created} notes created, ${c.notes_appended} appended (R10's text is in R03's note)`]: created.length === c.notes_created && created.every((a) => a.written?.note_id) &&
      appended.length === c.notes_appended && appended.every((a) => a.written?.note_id === a.note.id) &&
      p1.R10.written?.note_id === p1.R03.written?.note_id && String(r03Note?.hs_note_body || "").includes(x.bodies.R10.reply_text),
    [`${c.companies} companies created, 0 for the gmail reply (R12 answered handoff, queue sdr)`]: new Set(companies).size === c.companies &&
      p1.R12.status === "handoff" && p1.R12.queue === "sdr" && p1.R12.company?.action === "none" && blank(p1.R12.written?.company_id),
    [`${BEFORE.join("/")}: ${keep.join(", ")} in the read-back = before`]: BEFORE.every((id) => {
      const b = before[id], s = stored(id);
      return b.http === 200 && b.write === false && b.stored?.contact && s && keep.every((k) => String(s[k] ?? "") === String(b.stored.contact[k] ?? ""));
    }),
    [`the ${c.contacts_new} new contacts have no last_submission_id`]: newEmails.length === c.contacts_new && newEmails.every((e) => blank(back[e].stored.contact.last_submission_id)),
    [`${DO_NOT_CONTACT.join(", ")} have agency_do_not_contact = true`]: DO_NOT_CONTACT.every((id) => String(stored(id)?.agency_do_not_contact) === "true"),
    "R22: no contact exists (read-back answers handoff, write false, no stored contact)": backOf("R22").http === 200 && backOf("R22").status === "handoff" && backOf("R22").write === false && backOf("R22").stored?.contact === null,
    "read-back: every email with a stored reply answers duplicate with its contact; no read-back wrote": Object.entries(back).every(([e, a]) => a.http === 200 && a.write === false && !("written" in a) &&
      (!hasStored.has(e) || (a.status === "duplicate" && Boolean(a.stored?.contact)))),
    [`pass 2: ${pass2.length}/${x.rows.length} duplicate or ignored; read-back = after pass 1 (${tasksAfter1} tasks, ${created.length} notes, ${c.log_lines} log lines)`]:
      pass2.length === x.rows.length && pass2.every((a) => a.http === 200 && (a.status === "duplicate" || a.status === "ignored") && !("written" in a)) &&
      tasksAfter1 === c.handoff_tasks + c.referral_tasks && handoffTasks.length + referralTasks.length === tasksAfter1 && threadNotes.length === created.length && logLines === c.log_lines,
  };

  const file = fs.readdirSync(__dirname).filter((f) => /^replay-live-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().pop() || null; // the inbound replay this run sits on
  // clock: the moment every reply's received_at hangs off; `outcomes` sets the watchdog and report clocks from it
  const out = { ran_at: new Date().toISOString(), clock: new Date(now).toISOString(), replay_file: file, checks, bad, before, pass1, pass2, back };
  fs.writeFileSync(path.join(__dirname, `handoff-live-${out.ran_at.slice(0, 10)}.json`), JSON.stringify(out, null, 1));
  for (const b of bad) console.log(`run   ${b.name.padEnd(18)} ${b.http} ${(b.errors || []).join("; ") || b.error || ""}`);
  for (const a of pass1) console.log(`run   ${a.id}  ${a.http} ${a.message || a.status}`);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

// ---- the independent recount: handoff-replies.csv + the scenario above -> SQL (handoff_recount.sql) ----
// Every time is in minutes from the run clock. clockHours: the report's clock; completedMin: reply id -> when its rep task was
// completed (default: 1 min after the clock, as in handoff.test.js seededWorld; the live check passes HubSpot's completion
// times); sinceMin: the window start (default: 7 days before the clock).
function recount({ clockHours, completedMin = null, sinceMin = -WINDOW_DAYS * 24 * 60 } = {}) {
  const { DatabaseSync } = require("node:sqlite");
  const rows = readCsv(path.join(__dirname, "handoff-replies.csv"));
  const outcome = Object.fromEntries(OUTCOMES.map(([id, o]) => [id, o]));
  const answered = [...OUTCOMES.map(([id]) => id), ...NO_OUTCOME];
  const done = completedMin || Object.fromEntries(answered.map((id) => [id, 1]));
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE truth (id TEXT, reply_id TEXT, campaign TEXT, label TEXT, stored INTEGER, handoff INTEGER, queue TEXT, due_min REAL, received_min REAL, completed_min REAL, outcome TEXT, referral INTEGER); CREATE TABLE settings (now_min REAL, since_min REAL);");
  const ins = db.prepare("INSERT INTO truth VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
  for (const r of rows) {
    // the CSV's hand-written expected status: handoff | appended | referral | note_only | ignored | duplicate
    const handoff = r.expect_status === "handoff";
    const received = -Number(r.age_min);
    const o = handoff ? outcome[r.id] ?? null : null;
    ins.run(r.id, r.reply_id, r.campaign, r.label, ["ignored", "duplicate"].includes(r.expect_status) ? 0 : 1, handoff ? 1 : 0, r.expect_queue || null,
      handoff ? received + ANSWER_MIN[r.label] : null, received, handoff && Number.isFinite(done[r.id]) ? done[r.id] : null, o,
      r.expect_status === "referral" || (r.expect_status === "appended" && r.label === "wrong_person") || o === "wrong_person" ? 1 : 0);
  }
  db.prepare("INSERT INTO settings VALUES (?, ?)").run(clockHours * 60, sinceMin);
  const sql = fs.readFileSync(path.join(__dirname, "handoff_recount.sql"), "utf8").replace(/\r\n/g, "\n");
  const parts = Object.fromEntries(sql.split(/^-- name: /m).slice(1).map((b) => { const i = b.indexOf("\n"); return [b.slice(0, i).trim(), b.slice(i + 1)]; }));
  db.exec(parts.setup);
  const q = (name) => db.prepare(parts[name]).all().map((x) => ({ ...x }));
  const labels = ["positive", "info_request", "neutral", "wrong_person", "negative", "unsubscribe"];
  const by = (xs) => Object.fromEntries(xs.map((x) => [x.campaign, x]));
  const replies = by(q("replies")), handoffs = by(q("handoffs")), referrals = by(q("referrals"));
  const outcomes = q("outcomes");
  const outcomesOf = (c) => Object.fromEntries(OUTCOME_CODES.map((k) => [k, outcomes.filter((x) => (c === null || x.campaign === c) && x.outcome === k).reduce((s, x) => s + x.n, 0)]));
  const zero = { handoffs: 0, answered: 0, answered_in_time: 0, answered_late: 0, open_overdue: 0, pending: 0, answered_no_outcome: 0, median_minutes: null };
  const names = [...new Set([...Object.keys(replies), ...Object.keys(handoffs), ...Object.keys(referrals)])];
  const campaigns = names.map((c) => {
    const h = handoffs[c] || zero;
    return {
      campaign: c,
      replies: Object.fromEntries(labels.map((l) => [l, replies[c]?.[l] ?? 0])),
      replies_total: replies[c]?.replies_total ?? 0,
      handoffs: h.handoffs, answered: h.answered, answered_in_time: h.answered_in_time, answered_late: h.answered_late,
      open_overdue: h.open_overdue, pending: h.pending, median_minutes: h.median_minutes,
      outcomes: outcomesOf(c), answered_no_outcome: h.answered_no_outcome, referrals: referrals[c]?.referrals ?? 0,
    };
  });
  const t = q("totals")[0];
  const sum = (k) => campaigns.reduce((s, c) => s + c.replies[k], 0);
  return { ...t, replies: Object.fromEntries(labels.map((l) => [l, sum(l)])), outcomes: outcomesOf(null), campaigns };
}

// ---- outcomes and check: the newest handoff-live-*.json (written by `run`) is what they build on ----
function liveFile() {
  const f = fs.readdirSync(__dirname).filter((x) => /^handoff-live-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().pop();
  if (!f) throw new Error("no handoff-live-*.json: run `node handoff_live.js run` first");
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
  if (!data.clock) throw new Error(`${f} has no clock: it was not written by \`node handoff_live.js run\``);
  return { f, data };
}
const save = (f, data) => fs.writeFileSync(path.join(__dirname, f), JSON.stringify(data, null, 1));

// what the run left in HubSpot, from its read-back: the 14 rep tasks by reply id, and the contacts
function written(data) {
  const rows = readCsv(path.join(__dirname, "handoff-replies.csv"));
  const clock = Date.parse(data.clock);
  const bodies = Object.fromEntries(rows.map((r) => [r.id, replyBody(r, clock)]));
  const email = (id) => bodies[id].email.trim().toLowerCase();
  const rowOfReplyId = {};
  for (const r of rows) rowOfReplyId[r.reply_id] ||= r.id; // R24 resends R01's reply_id
  const tasks = Object.values(data.back || {}).flatMap((a) => a.stored?.tasks || []);
  const repTask = {};
  for (const t of tasks.filter((x) => HANDOFF.subjects.handoff.test(x.hs_task_subject || ""))) {
    const id = rowOfReplyId[(/^Hand-off id: (.*)$/m.exec(t.hs_task_body || "") || [])[1]?.trim()];
    if (id) repTask[id] = { id: String(t.id), received: handoffToMs((/^Received: (.*)$/m.exec(t.hs_task_body || "") || [])[1]?.trim()) };
  }
  const handoffRows = rows.filter((r) => r.expect_status === "handoff").map((r) => r.id);
  const contact = (id) => data.back?.[email(id)]?.stored?.contact || null;
  const leads = readCsv(path.join(__dirname, "leads.csv"));
  const inboundEmails = new Set(leads.map((l) => l.email.trim().toLowerCase()));
  const outboundOnly = Object.entries(data.back || {}).filter(([e, a]) => !inboundEmails.has(e) && a.stored?.contact).map(([, a]) => a.stored.contact);
  return { rows, clock, bodies, email, repTask, handoffRows, contact, outboundOnly };
}

async function outcomes() {
  const post = connect();
  const { f, data } = liveFile();
  const w = written(data);
  const missing = w.handoffRows.filter((id) => !w.repTask[id]);
  if (missing.length) throw new Error(`the run's read-back has no rep task for ${missing.join(", ")}`);
  const hid = (id) => w.bodies[id].reply_id;
  const outcomeBody = ([id, outcome, reason]) => ({ email: w.email(id), handoff_id: hid(id), outcome, ...(reason ? { reason } : {}) });
  const on = w.email(BAD_OUTCOME_ON);
  const bad = [
    { name: "unknown outcome", want: 400, body: { email: on, handoff_id: hid(BAD_OUTCOME_ON), outcome: "interested", dry_run: true } },
    { name: "missing reason", want: 400, body: { email: on, handoff_id: hid(BAD_OUTCOME_ON), outcome: "not_a_fit", dry_run: true } },
    { name: "wrong handoff_id", want: 409, body: { email: on, handoff_id: "kl-r-9999", outcome: "worked", dry_run: true } },
    { name: "unknown contact", want: 404, body: { email: NOBODY, handoff_id: hid(BAD_OUTCOME_ON), outcome: "worked", dry_run: true } },
    { name: "no key", want: 401, body: { email: on, handoff_id: hid(BAD_OUTCOME_ON), outcome: "worked", dry_run: true }, key: null },
  ];
  // R05 has both histories: its inbound fields, read through a dry-run reply before and after its outcome
  const r05Read = () => post(HANDOFF_HOOK, { ...w.bodies.R05, label: "positive", dry_run: true });
  const badRes = [];
  for (const b of bad) badRes.push({ name: b.name, want: b.want, ...(await post(DECISION_HOOK, b.body, b.key)) });
  const r05Before = await r05Read();
  const first = [], again = [];
  for (const o of OUTCOMES) first.push({ id: o[0], ...(await post(DECISION_HOOK, outcomeBody(o))) });
  for (const o of OUTCOMES) again.push({ id: o[0], ...(await post(DECISION_HOOK, outcomeBody(o))) });
  const r05After = await r05Read();
  const l03 = readCsv(path.join(__dirname, "leads.csv")).find((l) => l.id === "L03").email.trim().toLowerCase();
  const inbound = await post(DECISION_HOOK, { email: l03, decision: "accept", dry_run: true });

  const now = new Date(w.clock + CLOCK_HOURS * 3600e3).toISOString();
  const bodies = {
    complete: { complete_task_ids: NO_OUTCOME.map((id) => w.repTask[id].id) },
    w1: { now },
    w2: { now },
    read: { read_task_ids: w.handoffRows.map((id) => w.repTask[id].id) },
    r1: { now },
    r2: { now },
  };
  const result = { ran_at: new Date().toISOString(), bad: badRes, first, again, inbound, r05_before: r05Before.stored?.contact || null, r05_after: r05After.stored?.contact || null, bodies };
  save(f, { ...data, outcomes: result });
  for (const b of badRes) console.log(`run   ${b.name.padEnd(18)} ${b.http} ${(b.errors || []).join("; ") || b.message || ""}`);
  for (const a of first) console.log(`run   ${a.id}  ${a.http} ${a.message || ""}`);
  for (const a of again) console.log(`again ${a.id}  ${a.http} ${a.message || ""}`);
  console.log(`run   L03 dry-run accept: ${inbound.http} ${inbound.message ?? ""}`);
  console.log(`bodies of the manual runs, in this order (also saved in ${f}):`);
  for (const [k, v] of Object.entries(bodies)) console.log(`${k.padEnd(8)} ${JSON.stringify(v)}`);
  console.log(`then: node handoff_live.js check complete=<id> w1=<id> w2=<id> read=<id> r1=<id> r2=<id>`);
}

// the outcome checks, from the answers `outcomes` saved
function outcomeChecks(o, w) {
  const keep = ["rep_decision", "decision_queue", "routed_to"];
  const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  return {
    "5 bad outcomes: unknown outcome 400, missing reason 400, wrong handoff_id 409, unknown contact 404, no key 401; none wrote":
      sameList(o.bad.map((b) => `${b.name}:${b.http}`), o.bad.map((b) => `${b.name}:${b.want}`)) && o.bad.length === 5 && o.bad.every((b) => !("written" in b)),
    "6 outcomes stored (200, changed, contact written)": o.first.length === OUTCOMES.length && o.first.every((a) => a.http === 200 && a.changed === true && a.written?.contact === true),
    "6 rep tasks completed by them, each its own hand-off's": o.first.every((a) => sameList(a.written?.tasks_completed || [], [w.repTask[a.id].id])),
    "1 referral task, from R09's wrong_person": o.first.filter((a) => a.written?.referral_task).map((a) => a.id).join() === "R09",
    "6 resends: 200, changed false, nothing written": o.again.length === OUTCOMES.length && o.again.every((a) => a.http === 200 && a.changed === false && !("written" in a)),
    [`R05: ${keep.join(", ")} unchanged by its outcome`]: Boolean(o.r05_before && o.r05_after) && keep.every((k) => String(o.r05_before[k] ?? "") === String(o.r05_after[k] ?? "")) &&
      o.r05_after.handoff_outcome === "already_in_pipeline",
    "inbound accept for L03 (dry run): 200, the inbound shape (decision + deal_updates, no outcome)": o.inbound.http === 200 && "decision" in o.inbound && "deal_updates" in o.inbound && !("outcome" in o.inbound),
  };
}

// N8N_URL and N8N_API_KEY are read here, never at require time, and never printed
function n8nApi() {
  const env = loadEnv(); // .env path: env.js
  const base = need(env, "N8N_URL").replace(/\/$/, "");
  const key = need(env, "N8N_API_KEY");
  const ids = { watchdog: need(env, "INBOUND_WF_WATCHDOG_ID"), funnel: need(env, "INBOUND_WF_FUNNEL_ID") };
  const api = async (p) => {
    const res = await fetch(base + "/api/v1" + p, { headers: { "X-N8N-API-KEY": key, accept: "application/json" } });
    if (res.status !== 200) throw new Error(`GET ${p.split("?")[0]} -> ${res.status}`); // status only, never the host or the key
    return res.json();
  };
  return { api, ids };
}

async function check(args) {
  const { api, ids } = n8nApi();
  const { f, data } = liveFile();
  const o = data.outcomes;
  if (!o) throw new Error(`${f} has no outcomes: run \`node handoff_live.js outcomes\` first`);
  const ex = Object.fromEntries(args.map((a) => a.split("=")));
  const names = ["complete", "w1", "w2", "read", "r1", "r2"];
  for (const k of names) if (!ex[k]) throw new Error(`missing ${k}=<execution id>`);
  const X = {};
  for (const k of names) {
    const e = await api(`/executions/${ex[k]}?includeData=true`);
    const rd = e.data?.resultData?.runData || {};
    const node = k.startsWith("r") && k !== "read" ? "Outbound section" : "Summary";
    X[k] = { workflowId: String(e.workflowId), status: e.status, mode: e.mode, nodes: Object.keys(rd), out: rd[node]?.[0]?.data?.main?.[0]?.[0]?.json || {} };
  }
  const ww = await api(`/workflows/${ids.watchdog}`);
  const fw = await api(`/workflows/${ids.funnel}`);
  const w = written(data);
  const sorted = (xs) => [...xs].map(String).sort();
  const sameList = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  const task = (id) => w.repTask[id].id;
  const repIds = new Set(w.handoffRows.map(task));

  // watchdog
  const h1 = X.w1.out.handoff || {}, h2 = X.w2.out.handoff || {};
  const readback = Object.fromEntries((X.read.out.handoff?.readback || []).map((t) => [t.id, t]));
  const answeredIds = [...OUTCOMES.map(([id]) => id), ...NO_OUTCOME];
  const update = (h, id) => (h.task_updates || []).find((u) => String(u.id) === id)?.properties?.hs_task_body || "";
  const escalatedLine = (id) => update(h1, task(id)).split("\n").filter((l) => l.startsWith(HANDOFF.escalatedMarker));
  const records = Object.fromEntries((h1.answer_records || []).map((r) => [String(r.taskId), r]));
  const minutesOk = answeredIds.filter((id) => {
    const t = readback[task(id)], r = records[task(id)];
    if (!t || !r) return false;
    const want = Math.round((handoffToMs(t.completed) - w.repTask[id].received) / 60000);
    return r.minutes === want && t.measured_marks === 1 && String(t.contact_minutes_to_first_answer) === String(want);
  });
  const touched = (h) => [...(h.escalated_ids || []), ...(h.answer_records || []).map((r) => r.taskId), ...(h.task_updates || []).map((u) => u.id)].map(String);
  const nonDemo = [...new Set([...touched(h1), ...touched(h2)].filter((id) => !repIds.has(id)))];

  // report = the SQL recount, with HubSpot's completion times
  const r1 = X.r1.out, r2 = X.r2.out;
  const clockMin = (ms) => (ms - w.clock) / 60000;
  const completedMin = Object.fromEntries(answeredIds.map((id) => [id, clockMin(handoffToMs(readback[task(id)]?.completed))]));
  const since = handoffToMs(r1.outbound?.window?.since);
  const truth = recount({ clockHours: (handoffToMs(r1.outbound?.window?.now) - w.clock) / 3600e3, completedMin, sinceMin: clockMin(since) });
  const shape = (c) => ({ campaign: c.campaign, replies: c.replies, replies_total: c.replies_total, handoffs: c.handoffs, answered: c.answered, answered_in_time: c.answered_in_time,
    answered_late: c.answered_late, open_overdue: c.open_overdue, pending: c.pending, median_minutes: c.median_minutes ?? c.median_minutes_to_first_answer ?? null,
    outcomes: c.outcomes, answered_no_outcome: c.answered_no_outcome, referrals: c.referrals });
  const deep = (x) => JSON.stringify(x, (k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((y) => [y, v[y]])) : v));
  const liveTotals = shape({ ...(r1.outbound?.totals || {}), campaign: "all" });
  const sqlTotals = shape({ ...truth, campaign: "all" });
  const byName = (xs) => Object.fromEntries(xs.map((c) => [c.campaign, deep(shape(c))]));
  const liveRows = byName(r1.outbound?.campaigns || []), sqlRows = byName(truth.campaigns);
  const rowsDiff = [...new Set([...Object.keys(liveRows), ...Object.keys(sqlRows)])].filter((c) => liveRows[c] !== sqlRows[c]);
  const rev = (r1.outbound?.campaigns || []).find((c) => c.campaign === "revops-leaders");
  const inbound = (r) => { const { outbound, outbound_summary, comparison, markdown, ...rest } = r; return rest; };
  const writes = (x) => x.nodes.filter((n) => fw.nodes.find((y) => y.name === n)?.type === "n8n-nodes-base.httpRequest" && !REPORT_READ_NODES.includes(n));

  // funnel guard
  const rowIds = new Set((r1.rows || []).map((x) => String(x.id)));
  const bothIds = BEFORE.map((id) => w.contact(id)?.id).filter(Boolean).map(String);
  const outIds = w.outboundOnly.map((c) => String(c.id));

  const checks = {
    ...outcomeChecks(o, w),
    "6 test runs: manual executions, all succeeded (complete, w1, w2, read of the watchdog; r1, r2 of the funnel report)":
      names.every((k) => X[k].status === "success" && X[k].mode === "manual") && ["complete", "w1", "w2", "read"].every((k) => X[k].workflowId === String(ids.watchdog)) &&
      ["r1", "r2"].every((k) => X[k].workflowId === String(ids.funnel)),
    [`complete: ${NO_OUTCOME.join(", ")}'s rep task marked done`]: sameList(X.complete.out.completed_task_ids || [], NO_OUTCOME.map(task)),
    [`w1: escalated exactly ${ESCALATE.join(", ")}, ${ESCALATE.length} manager tasks`]: sameList(h1.escalated_ids || [], ESCALATE.map(task)) &&
      (h1.task_creates || []).length === ESCALATE.length && (h1.task_creates || []).every((t) => HANDOFF.subjects.manager.test(t.properties?.hs_task_subject || "")),
    [`read-back: the ${ESCALATE.length} are HIGH with one marker ending "priority was MEDIUM)."`]: ESCALATE.every((id) => readback[task(id)]?.priority === "HIGH" &&
      readback[task(id)]?.escalated_marks === 1 && escalatedLine(id).length === 1 && escalatedLine(id)[0].endsWith("priority was MEDIUM).")),
    [`read-back: ${NOT_DUE.join(", ")} still LOW, no marker`]: NOT_DUE.every((id) => readback[task(id)]?.priority === "LOW" && readback[task(id)]?.escalated_marks === 0),
    "w2: escalated 0, created 0": (h2.escalated_ids || []).length === 0 && (h2.task_creates || []).length === 0,
    [`${answeredIds.length} first answers recorded; minutes_to_first_answer = completed - received for ${minutesOk.length}/${answeredIds.length}`]:
      sameList((h1.answer_records || []).map((r) => r.taskId), answeredIds.map(task)) && minutesOk.length === answeredIds.length && (h2.answer_records || []).length === 0,
    "inbound part of both watchdog summaries still starts \"SLA watchdog \"": [X.w1, X.w2].every((x) => typeof x.out.summary === "string" && x.out.summary.startsWith("SLA watchdog ")),
    "non-demo hand-off tasks touched: none": nonDemo.length === 0,
    "report: outbound totals = the SQL recount (median minutes to first answer included)": deep(liveTotals) === deep(sqlTotals),
    [`report: every campaign row = the SQL recount (${Object.keys(sqlRows).length} campaigns)`]: rowsDiff.length === 0,
    "report: R12's hand-off is in revops-leaders (3 hand-offs); scope counted 19, excluded_non_demo 0": rev?.handoffs === 3 && r1.outbound?.scope?.counted === 19 && r1.outbound?.scope?.excluded_non_demo === 0,
    "report: r1 = r2 (outbound section and inbound keys)": deep(r1.outbound) === deep(r2.outbound) && deep(inbound(r1)) === deep(inbound(r2)),
    "report: r1 and r2 made 0 writes (only search and batch-read nodes ran)": writes(X.r1).length === 0 && writes(X.r2).length === 0,
    [`funnel guard: ${BEFORE.join(", ")} are in the inbound rows`]: bothIds.length === BEFORE.length && bothIds.every((id) => rowIds.has(id)),
    [`funnel guard: none of the ${outIds.length} outbound-only contacts is an inbound row or has a last_submission_id`]: outIds.length === 15 && outIds.every((id) => !rowIds.has(id)) &&
      w.outboundOnly.every((c) => c.last_submission_id === null || c.last_submission_id === undefined || c.last_submission_id === ""),
    "watchdog and funnel workflows are inactive (schedules off)": ww.active === false && fw.active === false,
  };
  const out = { ran_at: new Date().toISOString(), execution_ids: ex, checks, non_demo_touched: nonDemo, truth, rows_diff: rowsDiff.map((c) => ({ c, live: liveRows[c], sql: sqlRows[c] })),
    report: { outbound: r1.outbound, outbound_summary: r1.outbound_summary, comparison: r1.comparison }, watchdog: { w1: h1, w2: h2, read: X.read.out.handoff?.readback || [] } };
  save(f, { ...data, check: out });
  for (const k of ["w1", "w2"]) console.log(`run   ${k}  ${X[k].out.summary}`);
  for (const k of ["w1", "w2"]) console.log(`run   ${k}  ${X[k].out.handoff?.summary}`);
  console.log(`run   r1  ${r1.outbound_summary}`);
  console.log(`run   r1  ${r1.comparison}`);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  console.log(`info  non-demo hand-off tasks touched: ${nonDemo.length ? nonDemo.join(", ") : "none"}`);
  if (rowsDiff.length) console.log(`info  rows diff: ${JSON.stringify(out.rows_diff).slice(0, 1500)}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  const cmds = { plan: () => Promise.resolve(plan()), smoke, run, outcomes, check: () => check(args) };
  (cmds[cmd] ? cmds[cmd]() : Promise.reject(new Error("usage: node handoff_live.js plan | smoke | run | outcomes | check complete=<id> w1=<id> w2=<id> read=<id> r1=<id> r2=<id>")))
    .catch((e) => { console.error(String(e.message || e)); process.exit(2); });
}

module.exports = { recount, OUTCOMES };
