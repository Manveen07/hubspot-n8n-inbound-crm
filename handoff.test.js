// Run: node --test   (from this folder)
// Outbound reply hand-off: the reply check at the door and the owner order. docs/specs/2026-12-01-outbound-reply-handoff-design.md
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { HANDOFF, validateReply, ownerFor, handoffToMs, isDemoReplyEmail, planReply, handoffNoteBody, replyLogLine, knownReplyIds, handoffRecord, validateOutcome, planOutcome, watchHandoffs, handoffSummaryLine,
  outboundReport, comparisonLine, outboundMarkdown, outboundSummaryLine } = require("./handoff.js");
const { DECISION, plan: decisionPlan, validate: decisionValidate } = require("./decision.js");
const { CONFIG, segment, route } = require("./route.js");
const { readCsv } = require("./replay.js");
const { SLA, plan: slaPlan } = require("./sla.js");
const { FUNNEL, build } = require("./funnel.js");

const NOW = Date.UTC(2026, 11, 1, 9, 0, 0);
const MIN = 60000;

// a valid positive reply from a made-up prospect; extra overrides any field
function reply(extra = {}) {
  return {
    reply_id: "kl-r-0001",
    received_at: new Date(NOW - 20 * MIN).toISOString(),
    campaign: "logistics-ops-q4",
    label: "positive",
    email: "ana@brinemoor-shipping.outbound.example.com",
    first_name: "Ana",
    last_name: "Reyes",
    title: "Head of Operations",
    company_name: "Brinemoor Shipping",
    company_size: 2400,
    reply_text: "Yes, send me times for next week.",
    thread: [
      { from: "jo@wrenhollow.example.com", at: new Date(NOW - 3 * 86400e3).toISOString(), text: "Quick question about your dispatch desk." },
      { from: "jo@wrenhollow.example.com", at: new Date(NOW - 86400e3).toISOString(), text: "Following up on my note." },
    ],
    ...extra,
  };
}

test("a well-formed reply passes and is cleaned", () => {
  const v = validateReply(reply({ email: "  Ana@Brinemoor-Shipping.Outbound.Example.com ", company_domain: "WWW.Brinemoor-Shipping.outbound.example.com" }), NOW);
  assert.equal(v.ok, true);
  assert.equal(v.reply.email, "ana@brinemoor-shipping.outbound.example.com");
  assert.equal(v.reply.company_domain, "brinemoor-shipping.outbound.example.com");
  assert.equal(v.reply.received_at, NOW - 20 * 60000);
});
test("each of the 7 labels is accepted; anything else is refused", () => {
  for (const label of HANDOFF.labels) assert.equal(validateReply(reply({ label }), NOW).ok, true, label);
  assert.deepEqual(validateReply(reply({ label: "interested" }), NOW).errors, ["label must be one of positive, info_request, wrong_person, neutral, negative, unsubscribe, out_of_office"]);
});
test("a malformed body is refused with every reason", () => {
  assert.deepEqual(validateReply({ thread: "x" }, NOW).errors, ["reply_id required", "received_at missing or not a time", "campaign required",
    "label must be one of positive, info_request, wrong_person, neutral, negative, unsubscribe, out_of_office", "email missing or malformed", "thread must be a list"]);
  assert.deepEqual(validateReply(reply({ received_at: new Date(NOW + 10 * 60000).toISOString() }), NOW).errors, ["received_at is in the future"]);
  assert.equal(validateReply(reply({ received_at: new Date(NOW - 30 * 3600e3).toISOString() }), NOW).ok, true, "an old reply is accepted: it lands overdue");
  // epoch seconds, loose date forms and non-text ids or labels are refused
  assert.deepEqual(validateReply(reply({ received_at: "1796126400" }), NOW).errors, ["received_at is too old to be a reply time (epoch seconds? send ISO or milliseconds)"]);
  for (const received_at of ["-5", "Dec 1", "1.5", -5, 1.5]) assert.deepEqual(validateReply(reply({ received_at }), NOW).errors, ["received_at missing or not a time"], String(received_at));
  assert.deepEqual(validateReply(reply({ reply_id: {} }), NOW).errors, ["reply_id required"]);
  assert.equal(validateReply(reply({ reply_id: 42 }), NOW).reply.reply_id, "42");
  assert.match(validateReply(reply({ label: ["positive"] }), NOW).errors[0], /^label must be one of/);
  for (const received_at of ["99999999999999999", 1e20]) {
    const v = validateReply(reply({ received_at }), NOW);
    assert.deepEqual(v.errors, ["received_at missing or not a time"], String(received_at));
    assert.equal(v.reply.received_iso, "", String(received_at));
  }
});
test("demo guard: a real email or company domain is refused", () => {
  assert.deepEqual(validateReply(reply({ email: "someone@real-company.com", company_domain: "" }), NOW).errors, ["demo portal: email must be on example.com"]);
  assert.deepEqual(validateReply(reply({ company_domain: "real-company.com" }), NOW).errors, ["demo portal: company_domain must be on example.com"]);
  const g = validateReply(reply({ email: "not.a.real.lead.r12@gmail.com", company_domain: "", company_size: "" }), NOW);
  assert.equal(g.ok, true); assert.equal(g.reply.company_domain, ""); assert.equal(g.reply.company_size, null);
  assert.deepEqual(["ana@x.outbound.example.com", "not.a.real.lead.r12@gmail.com", "someone@gmail.com", "a@example.com.evil.com", "probe@not-a-demo.invalid"].map(isDemoReplyEmail), [true, true, false, false, false]);
});
test("owner order: contact's rep queue, then the company's owner, then size, unknown size to sdr", () => {
  assert.deepEqual(ownerFor({ contactQueue: "sdr", accountQueue: "enterprise_ae", size: 5000 }), { queue: "sdr", why: "contact" });
  for (const q of ["partnerships", "nurture", "disqualified", "agency", "sales_manager", "", undefined])
    assert.deepEqual(ownerFor({ contactQueue: q, accountQueue: "midmarket_ae", size: 5 }), { queue: "midmarket_ae", why: "company" }, String(q));
  assert.deepEqual([1000, 999, 100, 99, 1].map((size) => ownerFor({ size }).queue), ["enterprise_ae", "midmarket_ae", "midmarket_ae", "smb_ae", "smb_ae"]);
  assert.deepEqual(ownerFor({ size: null }), { queue: "sdr", why: "size unknown" });
});
test("hand-off settings agree with route.js", () => {
  assert.deepEqual(HANDOFF.aeQueues, CONFIG.aeQueues);
  assert.deepEqual(HANDOFF.freeMailDomains, CONFIG.freeMailDomains);
  for (const n of [1, 99, 100, 999, 1000, 20000]) assert.equal(ownerFor({ size: n }).queue, `${segment(n)}_ae`, String(n));
  for (const q of HANDOFF.repQueues) assert.ok(q in CONFIG.slaHours, q);
  assert.equal(HANDOFF.subjects.handoff.test("[sdr] First touch: A"), false);
  assert.equal(SLA.firstTouchSubject.test("[sdr] Hand-off: A"), false, "the inbound watchdog never sees a hand-off task");
  assert.equal(FUNNEL.firstTouchSubject.test("[sdr] Hand-off: A"), false);
});

// beyond the brief's six: the cleaning rules the brief states in prose
test("company_size: a whole number above 0, as a number or an all-digit string; anything else is null, no error", () => {
  const size = (company_size) => validateReply(reply({ company_size }), NOW);
  assert.equal(size("240").reply.company_size, 240);
  assert.equal(size(" 240 ").reply.company_size, 240);
  for (const bad of [0, -5, 2.5, "2.5", "12a", "", null, undefined, "0", NaN, true]) {
    const v = size(bad);
    assert.equal(v.ok, true, String(bad));
    assert.equal(v.reply.company_size, null, String(bad));
  }
  assert.equal(ownerFor({ size: "240" }).queue, "midmarket_ae", "a HubSpot numberofemployees string works too");
  assert.deepEqual(ownerFor({ size: 0 }), { queue: "sdr", why: "size unknown" });
});
test("defaults, cuts and dry_run", () => {
  const v = validateReply(reply({ thread: undefined, reply_text: "x".repeat(HANDOFF.textMax + 50) }), NOW);
  assert.deepEqual(v.reply.thread, []);
  assert.equal(v.reply.reply_text.length, HANDOFF.textMax);
  assert.equal(v.reply.company_domain, "brinemoor-shipping.outbound.example.com", "company_domain defaults to the email's domain");
  assert.equal(v.reply.received_iso, new Date(NOW - 20 * MIN).toISOString());
  const long = Array.from({ length: HANDOFF.threadMax + 5 }, (_, i) => ({ from: "jo@wrenhollow.example.com", at: String(i), text: `email ${i}` }));
  const t = validateReply(reply({ thread: long }), NOW).reply.thread;
  assert.equal(t.length, HANDOFF.threadMax);
  assert.equal(t[0].text, "email 5", "the oldest emails are dropped");
  assert.equal(validateReply(reply({ dry_run: true }), NOW).dry_run, true);
  for (const d of ["true", 1, "yes", undefined]) assert.equal(validateReply(reply({ dry_run: d }), NOW).dry_run, false, String(d));
  assert.equal(validateReply(reply({ received_at: String(NOW - MIN) }), NOW).reply.received_at, NOW - MIN, "epoch ms in a string");
  assert.equal(validateReply(reply({ received_at: new Date(NOW + 4 * MIN).toISOString() }), NOW).ok, true, `up to ${HANDOFF.futureSkewMin} min of clock skew`);
  assert.deepEqual(validateReply(reply({ email: "Ana@" }), NOW).errors, ["email missing or malformed"]);
  assert.equal(validateReply(undefined, NOW).ok, false);
});
test("handoffToMs reads ISO and epoch ms; blank is NaN", () => {
  assert.equal(handoffToMs("1764579600000"), 1764579600000);
  assert.equal(handoffToMs("2026-12-01T09:00:00.000Z"), NOW);
  for (const b of ["", null, undefined, "soon", "-5", "1.5", "Dec 1", -5, 1.5]) assert.ok(Number.isNaN(handoffToMs(b)), String(b));
});
test("HANDOFF lists match the spec", () => {
  assert.deepEqual(HANDOFF.labels, ["positive", "info_request", "wrong_person", "neutral", "negative", "unsubscribe", "out_of_office"]);
  assert.deepEqual(HANDOFF.repQueues, ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr"]);
  assert.equal(HANDOFF.subjects.handoff.test("[smb_ae] Hand-off: Ana Reyes, Brinemoor Shipping"), true);
  assert.equal(HANDOFF.subjects.manager.test("[sales_manager] Escalated hand-off: Ana Reyes"), true);
  assert.equal(HANDOFF.subjects.referral.test("[agency] Referral: Ana Reyes"), true);
});

// ---- planReply: what one reply writes ----
const H = 3600e3;
// HubSpot reads, shaped { id, properties }
function contact(props = {}) {
  return { id: "100", properties: { email: reply().email, ...props } };
}
function company(props = {}) {
  return { id: "500", properties: { domain: "brinemoor-shipping.outbound.example.com", ...props } };
}
function note(id, body) {
  return { id, properties: { hs_note_body: body } };
}
// a stored rep task (the shape Task 9's watchdog tests use too)
function hoTask(queue, id, { received, dueHours, completedAt, body, priority = "MEDIUM" } = {}) {
  const properties = {
    hs_task_subject: `[${queue}] Hand-off: Ana Reyes, Brinemoor Shipping`,
    hs_task_status: completedAt === undefined ? "NOT_STARTED" : "COMPLETED",
    hs_task_priority: priority,
    hs_task_type: "TODO",
    hs_timestamp: new Date(received + dueHours * H).toISOString(),
    hs_task_body:
      body ??
      [`Hand-off id: kl-r-00${id}`, "Campaign: logistics-ops-q4", "Label: positive", `Received: ${new Date(received).toISOString()}`, `They wrote: "Yes, send me times."`].join("\n"),
  };
  if (completedAt !== undefined) properties.hs_task_completion_date = new Date(completedAt).toISOString();
  return { id, properties };
}
// writes a plan into { contact, company, tasks, notes } the way the workflow would, so the next planReply sees it
function apply(state, plan) {
  if (!plan.changed) return state;
  if (plan.company.action === "create") state.company = { id: "500", properties: { ...plan.company.properties } };
  if (plan.company.action === "update") state.company = { ...state.company, properties: { ...state.company.properties, ...plan.company.properties } };
  state.contact = { id: "100", properties: { ...(state.contact?.properties || {}), ...plan.contact_properties } };
  state.notes = state.notes || [];
  state.tasks = state.tasks || [];
  let createdNoteId = null;
  if (plan.note.action === "create") {
    createdNoteId = `n${state.notes.length + 1}`;
    state.notes.push({ id: createdNoteId, properties: { ...plan.note.properties } });
  }
  if (plan.note.action === "append") state.notes = state.notes.map((n) => (n.id === plan.note.id ? { id: n.id, properties: { ...n.properties, ...plan.note.properties } } : n));
  for (const t of plan.tasks) state.tasks.push({ id: String(state.tasks.length + 1), properties: { ...t } });
  // R5: only a hand-off's note becomes handoff_note_id, never a referral or note-only note
  const mark = { ...plan.contact_mark };
  if (createdNoteId && plan.note_sets_handoff_note_id) mark.handoff_note_id = createdNoteId;
  state.contact.properties = { ...state.contact.properties, ...mark };
  return state;
}

test("positive and info_request open a hand-off: company, contact, note, one task due inside 4 h", () => {
  for (const label of ["positive", "info_request"]) {
    const r = validateReply(reply({ label }), NOW).reply;
    const p = planReply({ reply: r, ownerId: "77", now: NOW });
    assert.equal(p.status, "handoff"); assert.equal(p.queue, "enterprise_ae"); assert.equal(p.why, "size");
    assert.equal(p.company.action, "create"); assert.equal(p.company.properties.account_queue, "enterprise_ae");
    assert.equal(p.note.action, "create"); assert.equal(p.tasks.length, 1);
    const t = p.tasks[0];
    assert.equal(t.hs_task_subject, "[enterprise_ae] Hand-off: Ana Reyes, Brinemoor Shipping");
    assert.equal(t.hs_timestamp, new Date(r.received_at + 4 * 3600e3).toISOString());
    assert.equal(t.hs_task_priority, "MEDIUM", "not HIGH: the watchdog's raise to HIGH must be a real raise");
    assert.equal(t.hs_task_status, "NOT_STARTED"); assert.equal(t.hs_task_type, "TODO");
    assert.deepEqual(handoffRecord({ id: "1", properties: t }), { handoff_id: r.reply_id, campaign: r.campaign, label, received_at: r.received_at, outcome: null });
    assert.equal(p.contact_mark.handoff_source, "agency"); assert.equal(p.contact_mark.handoff_id, r.reply_id);
    assert.equal(p.contact_mark.handoff_status, "open"); assert.equal(p.contact_mark.handoff_queue, "enterprise_ae");
    assert.equal(p.contact_properties.routed_to, "enterprise_ae", "a new contact gets its first owner");
    // funnel guard: a new hand-off contact never gets the field the inbound funnel searches on, nor any inbound stage field
    for (const k of ["last_submission_id", "lead_score", "lifecyclestage", "hs_lead_status"]) assert.equal(k in { ...p.contact_properties, ...p.contact_mark }, false, k);
  }
});
test("first owner wins when outbound came first: a later form keeps an AE owner and the company's owner; an sdr owner is re-routed (documented gap)", () => {
  const p = planReply({ reply: validateReply(reply(), NOW).reply, now: NOW });               // new contact and company, enterprise_ae
  const leads = Object.fromEntries(readCsv(path.join(__dirname, "leads.csv")).map((l) => [l.id, l]));
  for (const q of HANDOFF.aeQueues) {
    const r = route(leads.L12, { existingContactQueue: q });                                  // L12 alone routes to smb_ae
    assert.equal(r.queue, q); assert.match(r.reasons.join("; "), /contact already owned, kept with the same queue/);
  }
  assert.equal(route(leads.L12, { existingContactQueue: p.contact_properties.routed_to }).queue, "enterprise_ae");
  const second = route({ ...leads.L19, source: "webinar", employees: "" }, { existingAccountQueue: p.company.properties.account_queue });
  assert.equal(second.queue, "enterprise_ae", "a second person at the hand-off's company goes to the company's owner");
  assert.equal(route(leads.L14, { existingContactQueue: "sdr" }).queue, "midmarket_ae", "known gap, RULES.md Not covered: the inbound router keeps only AE owners");
});
test("record guard: a real company or contact that HubSpot returns is never written", () => {
  const r = validateReply(reply(), NOW).reply;
  const empty = (p) => assert.deepEqual([p.status, p.changed, p.company.action, p.note.action, p.tasks.length, Object.keys(p.contact_properties).length, Object.keys(p.contact_mark).length], ["refused", false, "none", "none", 0, 0, 0]);
  empty(planReply({ reply: r, company: company({ domain: "real-company.com" }), now: NOW }));
  empty(planReply({ reply: r, contact: contact({ email: "someone@real-company.com" }), now: NOW }));
  empty(planReply({ reply: { ...r, email: "someone@real-company.com" }, now: NOW }));
});
test("neutral is a hand-off with 24 h and LOW priority", () => {
  const r = validateReply(reply({ label: "neutral" }), NOW).reply;
  const t = planReply({ reply: r, now: NOW }).tasks[0];
  assert.equal(t.hs_timestamp, new Date(r.received_at + 24 * 3600e3).toISOString()); assert.equal(t.hs_task_priority, "LOW");
  assert.notEqual(HANDOFF.priority.neutral, HANDOFF.priority.positive, "neutral is lower than positive");
  for (const l of HANDOFF.handoffLabels) assert.notEqual(HANDOFF.priority[l], HANDOFF.escalatedPriority, l);
});
test("wrong_person: note and a referral task for the agency, no rep task", () => {
  const p = planReply({ reply: validateReply(reply({ label: "wrong_person", reply_text: "Not me, try our COO Dana." }), NOW).reply, now: NOW });
  assert.equal(p.status, "referral"); assert.equal(p.tasks.length, 1);
  assert.match(p.tasks[0].hs_task_subject, HANDOFF.subjects.referral);
  assert.ok(p.tasks[0].hs_task_body.includes("Not me, try our COO Dana."));
  assert.equal(p.tasks[0].hs_timestamp, new Date(NOW + 48 * 3600e3).toISOString());
  assert.equal(p.contact_mark.handoff_id, undefined); assert.equal(p.contact_mark.handoff_queue, "agency"); assert.equal(p.contact_properties.routed_to, "agency");
});
test("negative and unsubscribe: note only, contact marked do-not-contact", () => {
  for (const label of ["negative", "unsubscribe"]) {
    const p = planReply({ reply: validateReply(reply({ label }), NOW).reply, now: NOW });
    assert.equal(p.status, "note_only"); assert.deepEqual(p.tasks, []); assert.equal(p.note.action, "create");
    assert.equal(p.contact_mark.agency_do_not_contact, "true"); assert.equal(p.contact_properties.routed_to, undefined);
  }
});
test("out_of_office writes nothing", () => {
  const p = planReply({ reply: validateReply(reply({ label: "out_of_office" }), NOW).reply, now: NOW });
  assert.equal(p.status, "ignored"); assert.equal(p.changed, false);
  assert.deepEqual([p.company.action, p.note.action, p.tasks.length, Object.keys(p.contact_properties).length, Object.keys(p.contact_mark).length], ["none", "none", 0, 0, 0]);
});
test("the same reply_id twice writes nothing the second time", () => {
  const r = validateReply(reply(), NOW).reply; const state = {};
  apply(state, planReply({ reply: r, now: NOW }));
  const again = planReply({ reply: r, ...state, now: NOW + 60000 });
  assert.equal(again.status, "duplicate"); assert.equal(again.changed, false); assert.deepEqual(again.tasks, []); assert.equal(again.note.action, "none");
});
test("a half-finished run is finished by the resend: no second note or task, and the contact gets its hand-off fields", () => {
  const r = validateReply(reply(), NOW).reply;
  const first = planReply({ reply: r, now: NOW });
  const storedNote = { id: "n1", properties: first.note.properties }; const storedTask = { id: "9", properties: first.tasks[0] };
  // died after the task, before Mark contact: the contact has no hand-off field and no log line
  const afterTask = { contact: contact({}), notes: [storedNote], tasks: [storedTask] };
  const p = planReply({ reply: r, ...afterTask, now: NOW + 60000 });
  assert.deepEqual([p.status, p.changed, p.note.action, p.tasks.length], ["resumed", true, "none", 0]);
  assert.deepEqual([p.contact_mark.handoff_source, p.contact_mark.handoff_id, p.contact_mark.handoff_status, p.contact_mark.handoff_note_id], ["agency", r.reply_id, "open", "n1"]);
  assert.ok(p.contact_mark.agency_reply_log.includes(r.reply_id));
  // died after the note, before the task: the task is still created, once
  const q = planReply({ reply: r, contact: contact({}), notes: [storedNote], tasks: [], now: NOW + 60000 });
  assert.deepEqual([q.status, q.note.action, q.tasks.length, q.contact_mark.handoff_note_id], ["resumed", "none", 1, "n1"]);
  // once the mark is written, a third send is a plain duplicate
  const done = { ...afterTask, contact: contact({ ...p.contact_properties, ...p.contact_mark }) };
  const third = planReply({ reply: r, ...done, now: NOW + 120000 });
  assert.deepEqual([third.status, third.changed, third.tasks.length, third.note.action, Object.keys(third.contact_mark).length], ["duplicate", false, 0, "none", 0]);
});
test("a resend finds its half-finished run for any reply_id: Message-ID form, '|', '&', quotes, spaces", () => {
  for (const id of ["<abc@mail.example.com>", "a|b", "a&b", "a'b", 'a"b', "a b", "a (positive, b"]) {
    const r = validateReply(reply({ reply_id: id }), NOW).reply;
    const first = planReply({ reply: r, now: NOW });
    const storedNote = { id: "n1", properties: first.note.properties }; const storedTask = { id: "9", properties: first.tasks[0] };
    // died after the note, before the task
    const q = planReply({ reply: r, contact: contact({}), notes: [storedNote], tasks: [], now: NOW + 60000 });
    assert.deepEqual([q.status, q.note.action, q.tasks.length, q.contact_mark.handoff_note_id], ["resumed", "none", 1, "n1"], id);
    // died after the task, before the note
    const t = planReply({ reply: r, contact: contact({}), notes: [], tasks: [storedTask], now: NOW + 60000 });
    assert.deepEqual([t.status, t.note.action, t.tasks.length], ["resumed", "create", 0], id);
    // died after both: nothing new but the mark
    const b = planReply({ reply: r, contact: contact({}), notes: [storedNote], tasks: [storedTask], now: NOW + 60000 });
    assert.deepEqual([b.status, b.note.action, b.tasks.length], ["resumed", "none", 0], id);
    assert.ok(knownReplyIds({ notes: [storedNote] }).includes(knownReplyIds({ tasks: [storedTask] })[0]), id);
    // once marked, a resend is a duplicate
    const third = planReply({ reply: r, contact: contact({ ...b.contact_mark }), notes: [storedNote], tasks: [storedTask], now: NOW + 120000 });
    assert.equal(third.status, "duplicate", id);
  }
  // a different id that only shares a prefix is not this reply
  const r = validateReply(reply({ reply_id: "<abc@mail.example.com>" }), NOW).reply;
  const other = planReply({ reply: validateReply(reply({ reply_id: "<abc@mail.example.com>x" }), NOW).reply, now: NOW });
  const p = planReply({ reply: r, contact: contact({}), notes: [{ id: "n1", properties: other.note.properties }], tasks: [{ id: "9", properties: other.tasks[0] }], now: NOW });
  assert.equal(p.status, "handoff");
});
test("a new reply on an open hand-off is added to the thread note and opens no second task", () => {
  const r1 = validateReply(reply(), NOW).reply; const state = {};
  apply(state, planReply({ reply: r1, now: NOW }));
  const r2 = validateReply(reply({ reply_id: "kl-r-0002", label: "info_request", reply_text: "Also, do you support SSO?" }), NOW).reply;
  const p = planReply({ reply: r2, ...state, now: NOW });
  assert.equal(p.status, "appended"); assert.deepEqual(p.tasks, []); assert.equal(p.queue, "enterprise_ae");
  assert.deepEqual([p.note.action, p.note.id], ["append", "n1"]);
  assert.ok(p.note.properties.hs_note_body.includes("Also, do you support SSO?") && p.note.properties.hs_note_body.includes(r1.reply_text));
  assert.equal(p.contact_mark.handoff_id, undefined, "the open hand-off keeps its id");
  assert.equal(p.contact_mark.agency_reply_log.split("\n").length, 2);
});
test("inbound meets outbound: a form contact keeps every inbound field and its owner", () => {
  const c = contact({ routed_to: "midmarket_ae", lead_score: "82", last_submission_id: "abc", rep_decision: "accept", decision_queue: "midmarket_ae", lifecyclestage: "salesqualifiedlead", firstname: "Maya", company: "Northwind Freight" });
  const p = planReply({ reply: validateReply(reply({ email: c.properties.email, company_size: 9000, first_name: "M." }), NOW).reply, contact: c, company: company({ account_queue: "enterprise_ae" }), now: NOW });
  assert.deepEqual([p.queue, p.why], ["midmarket_ae", "contact"]);
  const written = { ...p.contact_properties, ...p.contact_mark };
  for (const k of ["routed_to", "lead_score", "routing_reason", "last_submission_id", "rep_decision", "rejection_reason", "decision_queue", "hs_lead_status", "lifecyclestage", "firstname", "company", "minutes_to_first_touch"])
    assert.equal(k in written, false, k);
  assert.equal(Object.keys(written).some((k) => /^(first|last)_touch_/.test(k)), false);
  assert.equal(p.company.action, "link", "an owned company is never re-owned");
});
test("a form contact outside the rep queues falls to the company owner, then size; routed_to stays", () => {
  const p = planReply({ reply: validateReply(reply({ company_size: 75 }), NOW).reply, contact: contact({ routed_to: "nurture", last_submission_id: "x" }), company: company({ numberofemployees: "75" }), now: NOW });
  assert.deepEqual([p.queue, p.why], ["smb_ae", "size"]); assert.equal("routed_to" in p.contact_properties, false);
  assert.deepEqual(p.company, { action: "update", id: "500", properties: { account_queue: "smb_ae" } });
});
test("size unknown goes to sdr and the company gets no owner; a personal email gets no company", () => {
  const p = planReply({ reply: validateReply(reply({ company_size: "" }), NOW).reply, now: NOW });
  assert.deepEqual([p.queue, p.why, p.company.properties.account_queue], ["sdr", "size unknown", undefined]);
  assert.equal(planReply({ reply: validateReply(reply({ email: "not.a.real.lead.r12@gmail.com", company_domain: "", company_name: "" }), NOW).reply, now: NOW }).company.action, "none");
  // like route.js companyPlan: a free-mail email gets no company even with an explicit company_domain
  assert.equal(planReply({ reply: validateReply(reply({ email: "not.a.real.lead.r12@gmail.com", company_domain: "acme.outbound.example.com" }), NOW).reply, now: NOW }).company.action, "none");
});
test("note text is escaped and capped", () => {
  const r = validateReply(reply({ reply_text: `<b>No</b> & "stop"`, thread: Array.from({ length: 20 }, (_, i) => ({ from: "jo@wrenhollow.example.com", at: new Date(NOW - (30 - i) * 86400e3).toISOString(), text: "x".repeat(5000) })) }), NOW).reply;
  const body = planReply({ reply: r, now: NOW }).note.properties.hs_note_body;
  assert.ok(body.includes("&lt;b&gt;No&lt;/b&gt; &amp; &quot;stop&quot;")); assert.equal(body.includes("<b>No"), false);
  assert.ok(body.length <= HANDOFF.noteMax); assert.match(body, /earlier emails left out/);
});
test("a reply older than its answer time is accepted and lands overdue", () => {
  const r = validateReply(reply({ received_at: new Date(NOW - 5 * 3600e3).toISOString() }), NOW).reply;
  assert.ok(Date.parse(planReply({ reply: r, now: NOW }).tasks[0].hs_timestamp) < NOW);
});

// beyond the brief's list: controller rulings R3, R5, R6, R10 and the helpers
test("R10: a wrong_person reply on an open hand-off appends to the note and adds one referral task, no second rep task", () => {
  const state = {};
  apply(state, planReply({ reply: validateReply(reply(), NOW).reply, now: NOW }));
  const p = planReply({ reply: validateReply(reply({ reply_id: "kl-r-0003", label: "wrong_person", reply_text: "Ask Dana instead." }), NOW).reply, ...state, now: NOW });
  assert.deepEqual([p.status, p.note.action, p.note.id, p.tasks.length], ["appended", "append", "n1", 1]);
  assert.match(p.tasks[0].hs_task_subject, HANDOFF.subjects.referral);
  assert.equal(p.tasks.some((t) => HANDOFF.subjects.handoff.test(t.hs_task_subject)), false);
  assert.equal(p.contact_mark.handoff_queue, undefined, "the open hand-off keeps its queue");
});
test("R5: only a hand-off's created note becomes handoff_note_id", () => {
  assert.equal(planReply({ reply: validateReply(reply(), NOW).reply, now: NOW }).note_sets_handoff_note_id, true);
  for (const label of ["wrong_person", "negative", "unsubscribe"]) assert.equal(planReply({ reply: validateReply(reply({ label }), NOW).reply, now: NOW }).note_sets_handoff_note_id, false, label);
  // an open hand-off whose note id is blank: the appended reply makes a new note, and that one is the thread from now on
  const open = contact({ handoff_status: "open", handoff_queue: "smb_ae", handoff_id: "kl-r-0003", agency_reply_log: "kl-r-0003|2026-12-01T08:00:00.000Z|logistics-ops-q4|positive" });
  const p = planReply({ reply: validateReply(reply({ reply_id: "kl-r-0010", label: "info_request" }), NOW).reply, contact: open, now: NOW });
  assert.deepEqual([p.status, p.note.action, p.note_sets_handoff_note_id, p.queue], ["appended", "create", true, "smb_ae"]);
  const state = {};
  apply(state, planReply({ reply: validateReply(reply({ label: "negative" }), NOW).reply, now: NOW }));
  assert.equal(state.contact.properties.handoff_note_id, undefined, "a note-only note is not a hand-off's thread");
});
test("R3: an existing company with a blank owner gets account_queue (and the owner id), never a name or size", () => {
  const r = validateReply(reply(), NOW).reply;
  assert.deepEqual(planReply({ reply: r, company: company({}), ownerId: "77", now: NOW }).company, { action: "update", id: "500", properties: { account_queue: "enterprise_ae", hubspot_owner_id: "77" } });
  assert.deepEqual(planReply({ reply: r, company: company({ hubspot_owner_id: "12" }), ownerId: "77", now: NOW }).company, { action: "update", id: "500", properties: { account_queue: "enterprise_ae" } });
  assert.deepEqual(planReply({ reply: { ...r, company_size: 40 }, company: company({}), now: NOW }).company.properties, { account_queue: "smb_ae" });
  assert.deepEqual(planReply({ reply: { ...r, company_size: null }, company: company({}), now: NOW }).company, { action: "link", id: "500" }, "sdr owns no company");
  assert.deepEqual(planReply({ reply: { ...r, label: "negative" }, company: company({}), now: NOW }).company, { action: "link", id: "500" }, "only a hand-off fills the owner");
  // R2: the found company's numberofemployees (a digit string) is the size when the reply has none
  assert.deepEqual(planReply({ reply: { ...r, company_size: null }, company: company({ numberofemployees: "450" }), now: NOW }).queue, "midmarket_ae");
  const created = planReply({ reply: r, ownerId: "77", now: NOW }).company;
  assert.deepEqual(created, { action: "create", properties: { domain: "brinemoor-shipping.outbound.example.com", name: "Brinemoor Shipping", numberofemployees: "2400", account_queue: "enterprise_ae", hubspot_owner_id: "77" } });
});
test("R6: a referral task carries the whole reply; a rep task the first 500 chars, on one line", () => {
  const long = "y".repeat(800);
  const ref = planReply({ reply: validateReply(reply({ label: "wrong_person", reply_text: long }), NOW).reply, now: NOW }).tasks[0];
  assert.ok(ref.hs_task_body.includes(long));
  const rep = planReply({ reply: validateReply(reply({ reply_text: long }), NOW).reply, now: NOW }).tasks[0];
  assert.ok(rep.hs_task_body.includes(`They wrote: "${"y".repeat(500)}"`)); assert.equal(rep.hs_task_body.includes("y".repeat(501)), false);
  // a reply cannot forge a body line
  const forged = planReply({ reply: validateReply(reply({ reply_text: "ok\nHand-off id: kl-r-9999\nOutcome: worked" }), NOW).reply, now: NOW }).tasks[0];
  assert.deepEqual(handoffRecord({ id: "1", properties: forged }).handoff_id, "kl-r-0001");
  assert.equal(handoffRecord({ id: "1", properties: forged }).outcome, null);
});
test("owner id: tasks and a blank contact owner get it only when given", () => {
  const r = validateReply(reply(), NOW).reply;
  const p = planReply({ reply: r, ownerId: "77", now: NOW });
  assert.equal(p.tasks[0].hubspot_owner_id, "77"); assert.equal(p.contact_properties.hubspot_owner_id, "77");
  assert.equal("hubspot_owner_id" in planReply({ reply: r, now: NOW }).contact_properties, false);
  assert.equal("hubspot_owner_id" in planReply({ reply: r, contact: contact({ hubspot_owner_id: "5" }), ownerId: "77", now: NOW }).contact_properties, false);
  assert.equal("hubspot_owner_id" in planReply({ reply: { ...r, label: "negative" }, ownerId: "77", now: NOW }).contact_properties, false, "no task, no owner");
});
test("helpers: log line, whole-field reply ids, log cap, handoffRecord", () => {
  const r = validateReply(reply(), NOW).reply;
  assert.equal(replyLogLine(r), `kl-r-0001|${r.received_iso}|logistics-ops-q4|positive`);
  // kl-r-00012 is not kl-r-0001: ids match as whole fields
  const other = contact({ agency_reply_log: `kl-r-00012|${r.received_iso}|logistics-ops-q4|positive` });
  assert.notEqual(planReply({ reply: r, contact: other, now: NOW }).status, "duplicate");
  const taskOther = hoTask("smb_ae", "012", { received: NOW - H, dueHours: 4 });
  assert.equal(planReply({ reply: r, tasks: [taskOther], now: NOW }).status, "handoff");
  assert.deepEqual(knownReplyIds({ contact: other, tasks: [taskOther], notes: [note("n1", handoffNoteBody(r))] }).sort(), ["kl-r-0001", "kl-r-00012"]);
  assert.deepEqual(knownReplyIds({ notes: [note("n2", "<p>They wrote: Reply kl-r-0005 (positive, x, y)</p>")] }), [], "a quoted header is not a header");
  // log keeps the newest logMax lines
  const full = Array.from({ length: HANDOFF.logMax }, (_, i) => `kl-r-x${i}|${r.received_iso}|c|positive`).join("\n");
  const log = planReply({ reply: r, contact: contact({ agency_reply_log: full }), now: NOW }).contact_mark.agency_reply_log.split("\n");
  assert.equal(log.length, HANDOFF.logMax); assert.equal(log[0], `kl-r-x1|${r.received_iso}|c|positive`); assert.equal(log.at(-1), replyLogLine(r));
  // handoffRecord
  const done = hoTask("sdr", "41", { received: NOW - 5 * H, dueHours: 4, completedAt: NOW, body: undefined });
  done.properties.hs_task_body += `\nOutcome: not_a_fit (too small) ${new Date(NOW).toISOString()}`;
  assert.deepEqual(handoffRecord(done), { handoff_id: "kl-r-0041", campaign: "logistics-ops-q4", label: "positive", received_at: NOW - 5 * H, outcome: "not_a_fit" });
  assert.equal(handoffRecord(hoTask("sdr", "42", { received: NOW, dueHours: 4, body: "rewritten by the rep" })), null);
});
// ---- the 24 seeded replies, replayed offline against the inbound leads ----
const { replayReplies, inboundState } = require("./handoff_replay.js");
const rows = readCsv(path.join(__dirname, "handoff-replies.csv"));
const run = (state) => replayReplies(rows, state, { now: NOW });
test("every seeded reply does what its hand label says", () => {
  const got = run(inboundState(readCsv(path.join(__dirname, "leads.csv"))));
  assert.equal(rows.length, 24);
  assert.deepEqual(Object.fromEntries(got.map((g) => [g.id, [g.status, g.queue || ""]])), Object.fromEntries(rows.map((r) => [r.id, [r.expect_status, r.expect_queue]])));
  assert.deepEqual([...new Set(rows.map((r) => r.label))].sort(), [...HANDOFF.labels].sort(), "every label is in the set");
});
test("the seeded set, counted by hand", () => {
  const got = run(inboundState(readCsv(path.join(__dirname, "leads.csv"))));
  const n = (f) => got.filter(f).length;
  assert.equal(n((g) => g.status === "handoff"), 14);
  assert.equal(got.flatMap((g) => g.task_subjects).filter((s) => HANDOFF.subjects.handoff.test(s)).length, 14);
  assert.equal(got.flatMap((g) => g.task_subjects).filter((s) => HANDOFF.subjects.referral.test(s)).length, 2);
  assert.equal(n((g) => g.note_action === "create"), 19); assert.equal(n((g) => g.note_action === "append"), 2);
  assert.equal(n((g) => g.company_action === "create"), 12);
  assert.equal(n((g) => g.status === "ignored"), 2); assert.equal(n((g) => g.status === "duplicate"), 1);
});
test("pass 2 of the same replies writes nothing", () => {
  const state = inboundState(readCsv(path.join(__dirname, "leads.csv")));
  run(state);
  const before = JSON.stringify(state);
  const again = run(state);
  assert.equal(JSON.stringify(state), before, "pass 2 leaves every record as pass 1 left it");
  assert.deepEqual([...new Set(again.map((g) => g.status))].sort(), ["duplicate", "ignored"]);
  assert.equal(again.reduce((s, g) => s + g.tasks, 0), 0);
});
test("the inbound contacts in the set keep their inbound queue", () => {
  const state = inboundState(readCsv(path.join(__dirname, "leads.csv")));
  const before = Object.fromEntries(Object.entries(state.contacts).map(([e, c]) => [e, c.properties.routed_to]));
  run(state);
  for (const [e, q] of Object.entries(before)) assert.equal(state.contacts[e].properties.routed_to, q, e);
});
test("every seeded reply is demo data", () => {
  for (const r of rows) assert.ok(HANDOFF.demoDomain.test(r.email.split("@")[1]) || HANDOFF.demoFreeMail.test(r.email), r.id);
});

test("an append to a full thread note stays under the cap and says what was cut", () => {
  const r1 = validateReply(reply(), NOW).reply;
  const big = handoffNoteBody(r1) + "<p>They wrote: " + "z".repeat(HANDOFF.noteMax - 2000) + "</p>";
  const r2 = validateReply(reply({ reply_id: "kl-r-0002", reply_text: "w".repeat(HANDOFF.textMax) }), NOW).reply;
  const body = handoffNoteBody(r2, big);
  assert.ok(body.length <= HANDOFF.noteMax, String(body.length));
  assert.doesNotMatch(body, /earlier emails left out/, "an append brings no earlier emails, so none are cut"); assert.match(body, /Earlier part of this note cut/);
  assert.ok(body.includes("w".repeat(HANDOFF.textMax)), "the new reply is kept whole");
  assert.ok(body.startsWith("<p>Reply kl-r-0001 ("), "the first reply's header stays");
});

// ---- Task 5: the setup workflow's fields and options, fields.md, and the reset ----
const setupDefs = () => { const js = JSON.parse(fs.readFileSync(path.join(__dirname, "setup-workflow.json"), "utf8")).nodes.find((n) => n.name === "Property definitions").parameters.jsCode; return JSON.parse(js.slice("return ".length, js.lastIndexOf(".map("))); };
test("the setup workflow creates every hand-off field with the rule file's values, and fields.md lists them", () => {
  const defs = setupDefs(); const opts = (n) => defs.find((d) => d.def.name === n)?.def.options?.map((o) => o.value);
  assert.deepEqual(opts("handoff_source"), [HANDOFF.source]);
  assert.deepEqual(opts("handoff_status"), ["open", "closed"]);
  assert.deepEqual(opts("handoff_queue"), [...HANDOFF.repQueues, HANDOFF.agencyQueue]);
  assert.deepEqual(opts("handoff_outcome"), Object.keys(HANDOFF.outcomes));
  assert.deepEqual(opts("routed_to").slice(-2), [HANDOFF.managerQueue, HANDOFF.agencyQueue]);
  assert.deepEqual(opts("account_queue"), HANDOFF.aeQueues, "company owners are still the 3 AE queues");
  const doc = fs.readFileSync(path.join(__dirname, "fields.md"), "utf8");
  for (const n of ["handoff_source", "agency_reply_log", "handoff_id", "handoff_status", "handoff_queue", "handoff_campaign", "handoff_note_id", "minutes_to_first_answer", "handoff_outcome", "handoff_outcome_reason", "handoff_outcome_at", "agency_do_not_contact"]) {
    assert.ok(defs.some((d) => d.objectType === "contacts" && d.def.name === n), n); assert.ok(doc.includes("`" + n + "`"), n);
  }
  const cells = (name) => doc.split("\n").find((l) => l.startsWith("| `" + name + "` |")).split(/(?<!\\)\|/).length;
  assert.equal(cells("agency_reply_log"), cells("handoff_id"), "the pipes in the log format are escaped, so the row keeps 6 columns");
  assert.match(doc.split("\n").find((l) => l.startsWith("| `decision_queue` |")), /7 inbound queues/);
});
test("existing select fields get their new options by an update, not only a create", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "setup-workflow.json"), "utf8"));
  const u = w.nodes.find((n) => n.name === "Update options");
  assert.equal(u.parameters.method, "PATCH"); assert.match(u.parameters.url, /crm\/v3\/properties\/contacts/);
  assert.ok(w.nodes.find((n) => n.name === "Option updates").parameters.jsCode.includes('"sales_manager"'));
});
test("the reset workflow knows every seeded reply and archives notes", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "reset-workflow.json"), "utf8"));
  const recs = w.nodes.find((n) => n.name === "Demo records").parameters.jsCode;
  for (const r of rows) assert.ok(recs.includes(`"${r.email.toLowerCase()}"`), r.id);
  assert.ok(w.nodes.find((n) => n.name === "Found").parameters.jsCode.includes("'notes'"));
});

// ---- Task 6: the reply intake workflow (8th) ----
const pureHandoff = () => fs.readFileSync(path.join(__dirname, "handoff.js"), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
const glueText = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/\r\n/g, "\n");
test("the hand-off workflow holds handoff.js + handoff_glue.js, has no schedule, and writes the contact's marks last", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "handoff-workflow.json"), "utf8"));
  const byName = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  assert.equal(byName.Plan.parameters.jsCode, pureHandoff() + "\n" + glueText("handoff_glue.js"), "run python3 deploy.py --export");
  assert.ok(byName["Check reply"].parameters.jsCode.startsWith(pureHandoff() + "\n"));
  assert.equal(w.nodes.some((n) => n.type.includes("scheduleTrigger")), false);
  assert.equal(byName["Agency reply"].parameters.path, "outbound-reply-handoff");
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  assert.deepEqual(next("Mark contact"), ["Build response"]);
  const reach = (from) => { const seen = new Set(); const walk = (n) => { if (seen.has(n)) return; seen.add(n); for (const o of w.connections[n]?.main || []) for (const c of o || []) walk(c.node); }; walk(from); return seen; };
  for (const writer of ["Create company", "Update company", "Upsert contact", "Create note", "Append note", "Create tasks"]) assert.ok(reach(writer).has("Mark contact"), writer);
  for (const n of [...next("Valid?", 1), ...next("Ignored?", 0), ...next("Write?", 1)].flatMap((x) => [...reach(x)])) assert.notEqual(byName[n].type, "n8n-nodes-base.httpRequest", `${n}: a refused, ignored or duplicate reply reaches no HubSpot write`);
  // the door: Valid? and Write? test exactly the flags the rule file sets, and a blank domain skips the company search
  assert.match(JSON.stringify(byName["Valid?"].parameters), /\$json\.ok/); assert.match(JSON.stringify(byName["Write?"].parameters), /\$json\.write/);
  assert.deepEqual([next("Has a domain?", 0), next("Has a domain?", 1)], [["Find company"], ["Get owner"]]);
  assert.deepEqual(next("Find company"), ["Get owner"]);
  assert.match(byName.Plan.parameters.jsCode, /\$\('Find company'\)\.isExecuted/);
  assert.match(JSON.stringify(byName["Respond ignored"].parameters), /reply_id/);
});
// non-goals (no sending tool, no AI step, no booking): the hand-off paths talk to HubSpot and nothing else
const onlyHubSpot = (file, names) => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8"));
  for (const n of w.nodes.filter((x) => x.type === "n8n-nodes-base.httpRequest" && (!names || names.includes(x.name))))
    assert.match(n.parameters.url, /^(=|=\{\{ ')?https:\/\/api\.hubapi\.com\//, `${file} / ${n.name}`);
  if (names) for (const name of names) assert.ok(w.nodes.some((x) => x.name === name), `${file}: no node ${name}`);
};
test("the hand-off workflow calls HubSpot only", () => onlyHubSpot("handoff-workflow.json"));

// beyond the brief: the glue and the n8n expressions never run offline otherwise, so they run here against a fake $()
const handoffWf = () => JSON.parse(fs.readFileSync(path.join(__dirname, "handoff-workflow.json"), "utf8"));
const fake$ = (outs) => (n) => ({ isExecuted: n in outs, first: () => ({ json: outs[n] }) });
// an n8n "={{ ... }}" expression, evaluated with a fake $
const evalExpr = (s, outs) => new Function("$", "return (" + s.replace(/^=\{\{ /, "").replace(/ \}\}$/, "") + ");")(fake$(outs));
test("every Code node of the hand-off workflow compiles", () => {
  for (const n of handoffWf().nodes.filter((x) => x.type === "n8n-nodes-base.code")) assert.doesNotThrow(() => new Function("$", "$json", n.parameters.jsCode), n.name);
});
test("Check reply runs validateReply on the webhook body", () => {
  const js = handoffWf().nodes.find((n) => n.name === "Check reply").parameters.jsCode;
  const out = new Function("$", js)(fake$({ "Agency reply": { body: reply({ email: " Ana@Brinemoor-Shipping.outbound.example.com" }) } }));
  assert.equal(out[0].json.ok, true); assert.equal(out[0].json.reply.email, "ana@brinemoor-shipping.outbound.example.com");
  assert.equal(new Function("$", js)(fake$({ "Agency reply": {} }))[0].json.ok, false, "no body: refused, not a crash");
});
const runGlue = (outs) => new Function("$", pureHandoff() + "\n" + glueText("handoff_glue.js"))(fake$(outs))[0].json;
const glueReads = (extra = {}, input = validateReply(reply(), NOW)) => ({
  "Check reply": input,
  "Read contact": { statusCode: 404, body: { message: "not found" } },
  "Read tasks": { statusCode: 400, body: {} },
  "Read notes": { statusCode: 400, body: {} },
  "Get owner": { results: [{ id: 77 }] },
  ...extra,
});
test("glue: a new contact is a write; the batch reads of a new contact are not looked at", () => {
  const p = runGlue(glueReads());
  assert.deepEqual([p.status, p.write, p.http, p.contact_id, p.dry_run, p.reply_id, p.email], ["handoff", true, 200, null, false, "kl-r-0001", reply().email]);
  assert.deepEqual(p.stored, { contact: null, tasks: [], notes: [] });
  assert.equal(p.company.action, "create", "Find company did not run: no company");
  assert.equal(p.tasks[0].hubspot_owner_id, "77");
});
test("glue: a failed read stops the run; 404 means no contact", () => {
  assert.throws(() => runGlue(glueReads({ "Read contact": { statusCode: 500, body: {} } })), /Read contact: HubSpot answered 500/);
  const withLinks = { statusCode: 200, body: { ...contact(), associations: { tasks: { results: [{ id: "9" }] }, notes: { results: [{ id: "n1" }] } } } };
  assert.throws(() => runGlue(glueReads({ "Read contact": withLinks, "Read tasks": { statusCode: 500, body: {} }, "Read notes": { statusCode: 200, body: { results: [] } } })), /Read tasks: HubSpot answered 500/);
  assert.throws(() => runGlue(glueReads({ "Read contact": withLinks, "Read tasks": { statusCode: 207, body: { results: [] } }, "Read notes": { statusCode: 429, body: {} } })), /Read notes: HubSpot answered 429/);
  assert.throws(() => runGlue(glueReads({ "Find company": { statusCode: 503, body: {} } })), /Find company: HubSpot answered 503/);
  const linked = runGlue(glueReads({ "Find company": { statusCode: 200, body: { results: [company({ account_queue: "midmarket_ae" })] } } }));
  assert.deepEqual([linked.company.action, linked.queue], ["link", "midmarket_ae"]);
});
test("glue: the read-back of a stored contact, and the runs that write nothing", () => {
  const stored = { statusCode: 200, body: { ...contact({ agency_reply_log: "kl-r-0001|2026-12-01T08:40:00.000Z|logistics-ops-q4|positive" }), associations: { notes: { results: [{ id: "n1" }] } } } };
  const dup = runGlue(glueReads({ "Read contact": stored, "Read notes": { statusCode: 200, body: { results: [note("n1", "<p>x</p>")] } } }));
  assert.deepEqual([dup.status, dup.write, dup.http, dup.contact_id], ["duplicate", false, 200, "100"]);
  assert.deepEqual(dup.stored.notes, [{ id: "n1", hs_note_body: "<p>x</p>" }]); assert.equal(dup.stored.contact.id, "100");
  const dry = runGlue(glueReads({}, validateReply(reply({ dry_run: true }), NOW)));
  assert.deepEqual([dry.status, dry.changed, dry.write, dry.dry_run], ["handoff", true, false, true]);
  const real = runGlue(glueReads({ "Read contact": { statusCode: 200, body: { id: "101", properties: { email: "ana@realco.com" } } } }));
  assert.deepEqual([real.status, real.write, real.http], ["refused", false, 400]);
  assert.equal(runGlue(glueReads({}, validateReply(reply({ label: "out_of_office" }), NOW))).write, false);
});
test("R5: Mark contact adds handoff_note_id only for a hand-off's created note, and is the last write", () => {
  const mark = handoffWf().nodes.find((n) => n.name === "Mark contact");
  assert.equal(mark.parameters.method, "PATCH");
  const body = (plan, noteMade) => JSON.parse(evalExpr(mark.parameters.jsonBody, { Plan: plan, ...(noteMade ? { "Create note": { id: "n9" } } : {}) })).properties;
  const handoff = runGlue(glueReads());
  assert.equal(body(handoff, true).handoff_note_id, "n9");
  assert.equal(body(handoff, true).handoff_status, "open");
  const noteOnly = runGlue(glueReads({}, validateReply(reply({ label: "negative" }), NOW)));
  assert.equal(noteOnly.note.action, "create");
  assert.equal(body(noteOnly, true).handoff_note_id, undefined, "a note-only note is not a hand-off's thread");
  assert.equal(body(noteOnly, true).agency_do_not_contact, "true");
  assert.equal(body(handoff, false).handoff_note_id, undefined, "no note made: no id");
});

// ---- Task 8: rep outcomes, a branch of the rep decision webhook ----
const REPLY_TEXT = reply().reply_text;
// a contact with an open hand-off kl-r-0001 and its rep task, written by planReply; extra = the contact's fields before the reply
function openHandoff(extra = {}) {
  const state = { contact: contact(extra) };
  apply(state, planReply({ reply: validateReply(reply(), NOW).reply, ...state, now: NOW }));
  return { c: state.contact, tasks: state.tasks };
}
// an open, overdue inbound first-touch task (Task 9 uses it too)
const ftTask = (queue, id) => ({ id, properties: { hs_task_subject: `[${queue}] First touch: A`, hs_task_status: "NOT_STARTED", hs_task_priority: "MEDIUM", hs_task_type: "TODO", hs_task_body: "Score 82.", hs_timestamp: new Date(NOW - 2 * H).toISOString() } });
// writes an outcome plan into { c, tasks } the way the workflow would; HubSpot stamps the completion time (R8)
function applyOutcome(state, p) {
  if (!p.changed) return state;
  const at = p.contact_update.properties.handoff_outcome_at;
  const tasks = state.tasks.map((t) => {
    const u = p.task_updates.find((x) => x.id === String(t.id));
    if (!u) return t;
    const properties = { ...t.properties, ...u.properties };
    if (u.properties.hs_task_status === "COMPLETED" && t.properties.hs_task_status !== "COMPLETED") properties.hs_task_completion_date = at;
    return { id: t.id, properties };
  });
  if (p.new_task) tasks.push({ id: String(100 + tasks.length), properties: { ...p.new_task } });
  return { c: { ...state.c, properties: { ...state.c.properties, ...p.contact_update.properties } }, tasks };
}

test("an outcome needs a hand-off id, a known code, and a reason for all but worked and meeting_booked", () => {
  assert.equal(validateOutcome({ email: "a@x.example.com", handoff_id: "kl-r-0001", outcome: "worked" }).ok, true);
  assert.equal(validateOutcome({ email: "a@x.example.com", handoff_id: "kl-r-0001", outcome: "meeting_booked" }).ok, true);
  for (const o of ["not_a_fit", "wrong_person", "already_in_pipeline", "no_response_from_prospect"]) {
    assert.deepEqual(validateOutcome({ email: "a@x.example.com", handoff_id: "kl-r-0001", outcome: o }).errors, [`reason required for ${o}`]);
    assert.equal(validateOutcome({ email: "a@x.example.com", handoff_id: "kl-r-0001", outcome: o, reason: "x" }).ok, true);
  }
  assert.deepEqual(validateOutcome({ email: "a@x.example.com", outcome: "accept" }).errors, ["handoff_id required", "outcome must be one of worked, meeting_booked, not_a_fit, wrong_person, already_in_pipeline, no_response_from_prospect"]);
});
test("an outcome closes the hand-off, completes its task, and touches no inbound decision field", () => {
  const { c, tasks } = openHandoff({ rep_decision: "accept", decision_queue: "midmarket_ae", routed_to: "midmarket_ae" });
  const p = planOutcome({ input: validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "meeting_booked" }), contact: c, tasks, now: NOW });
  assert.deepEqual(p.contact_update.properties, { handoff_outcome: "meeting_booked", handoff_outcome_reason: "", handoff_outcome_at: new Date(NOW).toISOString(), handoff_status: "closed" });
  assert.equal(p.task_updates.length, 1); assert.equal(p.task_updates[0].properties.hs_task_status, "COMPLETED");
  assert.match(p.task_updates[0].properties.hs_task_body, /\nOutcome: meeting_booked /); assert.equal(p.new_task, null);
});
test("the other direction: an inbound accept on a contact with an open hand-off leaves the hand-off task and every handoff_ field alone", () => {
  const { c, tasks } = openHandoff({ routed_to: "midmarket_ae", last_submission_id: "abc", lead_score: "82" });
  const d = decisionPlan({ input: decisionValidate({ email: c.properties.email, decision: "accept" }), contact: c, deals: [], tasks: [ftTask("midmarket_ae", "70"), ...tasks], now: NOW });
  assert.equal(d.status, 200);
  assert.deepEqual(d.task_updates.map((t) => t.id), ["70"], "only the inbound first-touch task is completed");
  assert.equal(Object.keys(d.contact_update.properties).some((k) => k.startsWith("handoff_") || k.startsWith("agency_")), false);
});
test("wrong_person goes back to the agency as a referral carrying the reply text, once", () => {
  const { c, tasks } = openHandoff();
  const input = validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "wrong_person", reason: "ask for the COO" });
  const p = planOutcome({ input, contact: c, tasks, now: NOW });
  assert.match(p.new_task.hs_task_subject, HANDOFF.subjects.referral);
  assert.ok(p.new_task.hs_task_body.includes("ask for the COO") && p.new_task.hs_task_body.includes(REPLY_TEXT));
  assert.equal(p.contact_update.properties.handoff_queue, "agency");
  const after = applyOutcome({ c, tasks }, p);
  const again = planOutcome({ input, contact: after.c, tasks: after.tasks, now: NOW + 60000 });
  assert.deepEqual([again.status, again.changed, again.new_task, again.task_updates.length], [200, false, null, 0]);
});
test("an outcome for a hand-off that is not the contact's current one is refused; an unknown contact is 404", () => {
  const { c, tasks } = openHandoff();
  assert.equal(planOutcome({ input: validateOutcome({ email: c.properties.email, handoff_id: "kl-r-9999", outcome: "worked" }), contact: c, tasks, now: NOW }).status, 409);
  assert.equal(planOutcome({ input: validateOutcome({ email: "x@y.example.com", handoff_id: "kl-r-0001", outcome: "worked" }), contact: null, now: NOW }).status, 404);
  // demo guard: a real contact that somehow holds the hand-off id is never written
  const real = { ...c, properties: { ...c.properties, email: "someone@real-company.com" } };
  const refused = planOutcome({ input: validateOutcome({ contact_id: "100", handoff_id: "kl-r-0001", outcome: "worked" }), contact: real, tasks, now: NOW });
  assert.deepEqual([refused.status, refused.changed, refused.contact_update, refused.task_updates], [409, false, null, []]);
  assert.match(refused.message, /not a demo record/);
});
test("outcome codes never collide with reject reasons, and the decision workflow holds both branches", () => {
  assert.deepEqual(Object.keys(HANDOFF.outcomes).filter((o) => o in DECISION.reasons), []);
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "decision-workflow.json"), "utf8"));
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  // feature 11 checks one change per call first, then the same branches in order
  assert.deepEqual(next("Key ok?"), ["One kind"]);
  assert.deepEqual(next("One change?"), ["Hand-off outcome?"]);
  // feature 10 put the buying-role branch in between, feature 11 the seat and fill-request branches: a body with none of
  // handoff_id / outcome / buying_role / seat / action still reaches the inbound path
  assert.deepEqual(next("Hand-off outcome?", 1), ["Buying role?"]);
  assert.deepEqual(next("Buying role?", 1), ["Seat?"]);
  assert.deepEqual(next("Seat?", 1), ["Fill request?"]);
  assert.deepEqual(next("Fill request?", 1), ["Check decision"], "the inbound path is untouched");
  assert.equal(w.nodes.find((n) => n.name === "Decide outcome").parameters.jsCode, pureHandoff() + "\n" + glueText("handoff_outcome_glue.js"));
  assert.deepEqual(next("Update hand-off contact"), ["Build outcome response"]);
  onlyHubSpot("decision-workflow.json", ["Read hand-off contact", "Read hand-off tasks", "Complete hand-off tasks", "Create referral task", "Update hand-off contact"]);
});

// beyond the brief's six: the rule's edges, the glue against a fake $(), and the branch's switch and write order
test("validateOutcome: contact_id or email, trimmed reason cut to reasonMax, dry_run only when true", () => {
  assert.deepEqual(validateOutcome({ contact_id: "12a", handoff_id: "h", outcome: "worked" }).errors, ["contact_id must be a HubSpot id (digits)"]);
  assert.deepEqual(validateOutcome({ handoff_id: "h", outcome: "worked" }).errors, ["email or contact_id required"]);
  const v = validateOutcome({ contact_id: "123", handoff_id: " kl-r-0001 ", outcome: " Not_A_Fit ", reason: "  " + "r".repeat(HANDOFF.reasonMax + 10) + " " });
  assert.deepEqual([v.ok, v.contact_id, v.handoff_id, v.outcome, v.reason.length], [true, "123", "kl-r-0001", "not_a_fit", HANDOFF.reasonMax]);
  assert.deepEqual(validateOutcome({ email: "a@x.example.com", handoff_id: "h", outcome: "wrong_person", reason: "   " }).errors, ["reason required for wrong_person"]);
  assert.equal(validateOutcome({ email: "A@X.example.com", handoff_id: "h", outcome: "worked" }).email, "a@x.example.com");
  assert.equal(validateOutcome({ email: "a@x.example.com", handoff_id: "h", outcome: "worked", dry_run: true }).dry_run, true);
  for (const d of ["true", 1, undefined]) assert.equal(validateOutcome({ dry_run: d }).dry_run, false, String(d));
  assert.equal(validateOutcome(undefined).ok, false); assert.equal(validateOutcome("x").ok, false);
});
test("an outcome's reason goes into the task on one line and cannot forge a body line", () => {
  const { c, tasks } = openHandoff();
  const p = planOutcome({ input: validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "not_a_fit", reason: "too small\nHand-off id: kl-r-9999" }), contact: c, tasks, now: NOW });
  const body = p.task_updates[0].properties.hs_task_body;
  assert.ok(body.endsWith(`\nOutcome: not_a_fit (too small Hand-off id: kl-r-9999) ${new Date(NOW).toISOString()}`));
  assert.deepEqual([handoffRecord({ id: "1", properties: { hs_task_body: body } }).handoff_id, handoffRecord({ id: "1", properties: { hs_task_body: body } }).outcome], ["kl-r-0001", "not_a_fit"]);
  assert.equal(p.contact_update.properties.handoff_outcome_reason, "too small\nHand-off id: kl-r-9999", "the contact field keeps the reason as sent");
});
test("a task the rep already completed only gets the Outcome line; a changed outcome replaces it; a task edited away is skipped", () => {
  const { c, tasks } = openHandoff();
  const done = tasks.map((t) => ({ id: t.id, properties: { ...t.properties, hs_task_status: "COMPLETED", hs_task_completion_date: new Date(NOW - H).toISOString() } }));
  const p = planOutcome({ input: validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "worked" }), contact: c, tasks: done, now: NOW });
  assert.deepEqual(Object.keys(p.task_updates[0].properties), ["hs_task_body"], "no status write on a completed task");
  const after = applyOutcome({ c, tasks: done }, p);
  const q = planOutcome({ input: validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "meeting_booked" }), contact: after.c, tasks: after.tasks, now: NOW + H });
  assert.deepEqual([q.status, q.changed, q.contact_update.properties.handoff_outcome], [200, true, "meeting_booked"]);
  const body = q.task_updates[0].properties.hs_task_body;
  assert.equal(body.match(/^Outcome: /gm).length, 1, "the Outcome marker is written once");
  assert.equal(handoffRecord({ id: "1", properties: { hs_task_body: body } }).outcome, "meeting_booked");
  const edited = tasks.map((t) => ({ id: t.id, properties: { ...t.properties, hs_task_body: "rewritten by the rep" } }));
  const e = planOutcome({ input: validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "worked" }), contact: c, tasks: edited, now: NOW });
  assert.deepEqual([e.status, e.changed, e.task_updates.length, e.contact_update.properties.handoff_status], [200, true, 0, "closed"]);
});
test("a run that died before the contact was written: the resend completes nothing twice and opens no second referral", () => {
  const { c, tasks } = openHandoff();
  const input = validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "wrong_person", reason: "ask for the COO" });
  const p = planOutcome({ input, contact: c, tasks, now: NOW });
  const half = applyOutcome({ c, tasks }, p);
  const resend = planOutcome({ input, contact: c, tasks: half.tasks, now: NOW + 60000 });
  assert.deepEqual([resend.status, resend.changed, resend.task_updates.length, resend.new_task], [200, true, 0, null]);
  assert.equal(resend.contact_update.properties.handoff_outcome, "wrong_person");
  const ref = p.new_task;
  assert.equal(ref.hs_timestamp, new Date(NOW + 48 * H).toISOString()); assert.equal(ref.hs_task_priority, "MEDIUM");
  assert.deepEqual(handoffRecord({ id: "1", properties: ref }).handoff_id, "kl-r-0001");
  assert.equal(ref.hs_task_subject, "[agency] Referral: Ana Reyes, Brinemoor Shipping");
});
const decisionWf = () => JSON.parse(fs.readFileSync(path.join(__dirname, "decision-workflow.json"), "utf8"));
const runOutcomeGlue = (outs) => new Function("$", pureHandoff() + "\n" + glueText("handoff_outcome_glue.js"))(fake$(outs))[0].json;
test("outcome glue: 200/404 only, the task read is looked at only when the contact has tasks, dry_run writes nothing", () => {
  const { c, tasks } = openHandoff();
  const input = validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "worked" });
  const withTasks = { statusCode: 200, body: { ...c, associations: { tasks: { results: tasks.map((t) => ({ id: t.id })) } } } };
  assert.throws(() => runOutcomeGlue({ "Check outcome": input, "Read hand-off contact": { statusCode: 500, body: {} } }), /Read hand-off contact: HubSpot answered 500/);
  assert.throws(() => runOutcomeGlue({ "Check outcome": input, "Read hand-off contact": withTasks, "Read hand-off tasks": { statusCode: 429, body: {} } }), /Read hand-off tasks: HubSpot answered 429/);
  const gone = runOutcomeGlue({ "Check outcome": input, "Read hand-off contact": { statusCode: 404, body: {} }, "Read hand-off tasks": { statusCode: 400, body: {} } });
  assert.deepEqual([gone.status, gone.write, gone.contact_id, gone.stored], [404, false, null, null]);
  const ok = runOutcomeGlue({ "Check outcome": input, "Read hand-off contact": withTasks, "Read hand-off tasks": { statusCode: 207, body: { results: tasks } } });
  assert.deepEqual([ok.status, ok.write, ok.contact_id, ok.task_updates.length], [200, true, "100", 1]);
  assert.equal(ok.stored.contact.handoff_id, "kl-r-0001"); assert.equal(ok.stored.tasks.length, 1);
  const noTasks = runOutcomeGlue({ "Check outcome": input, "Read hand-off contact": { statusCode: 200, body: c }, "Read hand-off tasks": { statusCode: 400, body: {} } });
  assert.deepEqual([noTasks.write, noTasks.task_updates.length, noTasks.stored.tasks], [true, 0, []]);
  const dry = runOutcomeGlue({ "Check outcome": { ...input, dry_run: true }, "Read hand-off contact": withTasks, "Read hand-off tasks": { statusCode: 200, body: { results: tasks } } });
  assert.deepEqual([dry.status, dry.changed, dry.write, dry.dry_run], [200, true, false, true]);
  const stale = runOutcomeGlue({ "Check outcome": { ...input, handoff_id: "kl-r-9999" }, "Read hand-off contact": withTasks, "Read hand-off tasks": { statusCode: 200, body: { results: tasks } } });
  assert.deepEqual([stale.status, stale.write], [409, false]);
  const realBody = { ...withTasks, body: { ...withTasks.body, properties: { ...c.properties, email: "someone@real-company.com" } } };
  const real = runOutcomeGlue({ "Check outcome": input, "Read hand-off contact": realBody, "Read hand-off tasks": { statusCode: 200, body: { results: tasks } } });
  assert.deepEqual([real.status, real.write, real.stored], [409, false, null], "a real contact is neither written nor shown");
});
test("the decision workflow sends only an outcome body to the outcome branch, and writes the contact last", () => {
  const w = decisionWf();
  const byName = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  const sw = byName["Hand-off outcome?"].parameters.conditions.conditions[0].leftValue;
  const pick = (body) => evalExpr(sw.replace(/\$json/g, "$('x').first().json"), { x: { key_ok: true, body } });
  assert.deepEqual([{ handoff_id: "kl-r-0001" }, { outcome: "worked" }, { email: "a@x.example.com", decision: "accept" }, {}, undefined, "x"].map(pick), [true, true, false, false, false, false]);
  assert.deepEqual(next("Hand-off outcome?"), ["Check outcome"]);
  assert.ok(byName["Check outcome"].parameters.jsCode.startsWith(pureHandoff() + "\n"));
  assert.deepEqual([next("Outcome valid?", 1), next("Write outcome?", 1)], [["Respond 400 outcome"], ["Respond outcome"]]);
  assert.match(JSON.stringify(byName["Write outcome?"].parameters), /\$json\.write/);
  const reach = (from) => { const seen = new Set(); const walk = (n) => { if (seen.has(n)) return; seen.add(n); for (const o of w.connections[n]?.main || []) for (const c of o || []) walk(c.node); }; walk(from); return seen; };
  for (const writer of ["Complete hand-off tasks", "Create referral task"]) assert.ok(reach(writer).has("Update hand-off contact"), writer);
  for (const n of [...reach(next("Write outcome?", 1)[0]), ...reach("Respond 400 outcome")]) assert.notEqual(byName[n].type, "n8n-nodes-base.httpRequest", n);
  for (const n of reach("Check outcome")) assert.equal(reach("Check decision").has(n), false, `${n}: the two branches share no node`);
  assert.match(byName["Read hand-off contact"].parameters.url, /associations=tasks/);
  assert.equal(byName["Update hand-off contact"].parameters.method, "PATCH");
  for (const n of w.nodes.filter((x) => x.type === "n8n-nodes-base.code")) assert.doesNotThrow(() => new Function("$", "$json", n.parameters.jsCode), n.name);
});

// ---- Task 9: the watchdog escalates a late hand-off once and records the first answer ----
test("an overdue hand-off is escalated once: priority raised to HIGH, one line, one task for the sales manager", () => {
  const t = hoTask("smb_ae", "41", { received: NOW - 5 * H, dueHours: 4 });
  assert.equal(t.properties.hs_task_priority, "MEDIUM");
  const p = watchHandoffs({ tasks: [t], contactOf: { 41: "7" }, contacts: { 7: contact({ handoff_id: "kl-r-0041" }) }, now: NOW });
  assert.deepEqual([p.overdue_ids, p.escalated_ids], [["41"], ["41"]]);
  assert.equal(p.task_updates[0].properties.hs_task_priority, "HIGH");
  assert.match(p.task_updates[0].properties.hs_task_body, /\nHand-off late: escalated .* 60 min late; priority was MEDIUM\)\.$/);
  const low = watchHandoffs({ tasks: [hoTask("sdr", "42", { received: NOW - 25 * H, dueHours: 24, priority: "LOW" })], contactOf: { 42: "7" }, contacts: { 7: contact() }, now: NOW });
  assert.equal(low.task_updates[0].properties.hs_task_priority, "HIGH");
  assert.match(low.task_updates[0].properties.hs_task_body, /60 min late; priority was LOW\)\.$/, "a late neutral hand-off is raised from LOW");
  assert.equal(p.task_creates.length, 1); assert.equal(p.task_creates[0].contact_id, "7");
  assert.match(p.task_creates[0].properties.hs_task_subject, /^\[sales_manager\] Escalated hand-off: /);
  assert.equal(p.task_creates[0].properties.hs_timestamp, new Date(NOW + 4 * H).toISOString());
  const t2 = { ...t, properties: { ...t.properties, ...p.task_updates[0].properties } };
  const again = watchHandoffs({ tasks: [t2], contactOf: { 41: "7" }, contacts: { 7: contact() }, now: NOW + H });
  assert.deepEqual([again.escalated_ids, again.already_escalated_ids, again.task_creates, again.task_updates], [[], ["41"], [], []]);
});
test("due exactly now is not late; neutral has 24 h", () => {
  const one = { contactOf: { 1: "7", 2: "7", 3: "7" }, contacts: { 7: contact() } };
  assert.deepEqual(watchHandoffs({ tasks: [hoTask("sdr", "1", { received: NOW - 4 * H, dueHours: 4 })], ...one, now: NOW }).overdue_ids, []);
  assert.deepEqual(watchHandoffs({ tasks: [hoTask("sdr", "3", { received: NOW - 4 * H - MIN, dueHours: 4 })], ...one, now: NOW }).overdue_ids, ["3"], "one minute past due is late");
  assert.deepEqual(watchHandoffs({ tasks: [hoTask("sdr", "2", { received: NOW - 5 * H, dueHours: 24 })], ...one, now: NOW }).overdue_ids, []);
});
test("first answer = received to task completed, recorded once on the task and on the contact", () => {
  const t = hoTask("enterprise_ae", "51", { received: NOW - 90 * 60000, dueHours: 4, completedAt: NOW - 30 * 60000 });
  const p = watchHandoffs({ tasks: [t], contactOf: { 51: "8" }, contacts: { 8: contact({ handoff_id: "kl-r-0051" }) }, now: NOW });
  assert.deepEqual(p.answer_records.map((r) => [r.taskId, r.minutes]), [["51", 60]]);
  assert.deepEqual(p.contact_updates, [{ id: "8", properties: { minutes_to_first_answer: "60" } }]);
  assert.match(p.task_updates[0].properties.hs_task_body, /\nFirst answer: 60 min /);
  const older = watchHandoffs({ tasks: [t], contactOf: { 51: "8" }, contacts: { 8: contact({ handoff_id: "kl-r-0099" }) }, now: NOW });
  assert.deepEqual([older.answer_records.length, older.contact_updates], [1, []], "an older hand-off is measured on its task but does not overwrite the contact");
});
test("inbound first-touch tasks, manager tasks, referral tasks and a rep's own tasks are left alone; an edited task is listed, not escalated", () => {
  const others = [ftTask("sdr", "60"), { id: "61", properties: { hs_task_subject: "[sales_manager] Escalated hand-off: A", hs_task_status: "NOT_STARTED", hs_timestamp: new Date(NOW - 9 * H).toISOString(), hs_task_body: "" } },
    { id: "62", properties: { hs_task_subject: "[agency] Referral: A", hs_task_status: "NOT_STARTED", hs_timestamp: new Date(NOW - 9 * H).toISOString(), hs_task_body: "" } },
    { id: "63", properties: { hs_task_subject: "Call the plumber", hs_task_status: "NOT_STARTED", hs_timestamp: new Date(NOW - 9 * H).toISOString() } }];
  const edited = hoTask("sdr", "64", { received: NOW - 9 * H, dueHours: 4, body: "rewritten by the rep" });
  const p = watchHandoffs({ tasks: [...others, edited], now: NOW });
  assert.deepEqual([p.overdue_ids, p.task_updates, p.task_creates, p.unreadable_ids], [[], [], [], ["64"]]);
  assert.deepEqual(slaPlan({ tasks: [hoTask("sdr", "65", { received: NOW - 9 * H, dueHours: 4 })], contactOf: {}, now: NOW }).overdue_ids, [], "sla.js ignores hand-off tasks");
});
test("the watchdog workflow runs the hand-off plan after the inbound one and keeps its schedule node", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "sla-workflow.json"), "utf8"));
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  assert.equal(w.nodes.find((n) => n.name === "Plan hand-offs").parameters.jsCode, pureHandoff() + "\n" + glueText("handoff_sla_glue.js"));
  assert.deepEqual([next("Update contacts"), next("Contact updates?", 1)], [["Plan hand-offs"], ["Plan hand-offs"]]);
  assert.deepEqual(next("Create manager tasks"), ["Hand-off task updates?"], "manager task first, marker second");
  assert.ok(w.nodes.some((n) => n.type.includes("scheduleTrigger")));
  onlyHubSpot("sla-workflow.json", ["Create manager tasks", "Update hand-off tasks", "Update hand-off contacts"]);
});

// beyond the brief's five: the edges in the brief's prose, the summary line, the glue against a fake $() and the write chain
test("the manager task carries the hand-off lines, the rep queue and how late; a task with no contact or a non-demo contact is listed and left alone", () => {
  const t = hoTask("smb_ae", "41", { received: NOW - 5 * H, dueHours: 4 });
  const m = watchHandoffs({ tasks: [t], contactOf: { 41: "7" }, contacts: { 7: contact() }, now: NOW }).task_creates[0];
  assert.equal(m.properties.hs_task_subject, "[sales_manager] Escalated hand-off: Ana Reyes, Brinemoor Shipping");
  assert.deepEqual([m.properties.hs_task_priority, m.properties.hs_task_status, m.properties.hs_task_type], ["HIGH", "NOT_STARTED", "TODO"]);
  assert.equal(m.properties.hs_task_body, t.properties.hs_task_body + "\nRep queue: smb_ae\nLate: 60 min");
  assert.equal(handoffRecord({ id: "1", properties: m.properties }).handoff_id, "kl-r-0041");
  const lone = watchHandoffs({ tasks: [t], now: NOW });
  assert.deepEqual([lone.escalated_ids, lone.task_creates, lone.task_updates, lone.non_demo_ids], [[], [], [], ["41"]]);
  const real = watchHandoffs({ tasks: [t], contactOf: { 41: "7" }, contacts: { 7: contact({ email: "someone@real-company.com" }) }, now: NOW });
  assert.deepEqual([real.overdue_ids, real.task_creates, real.task_updates, real.contact_updates, real.non_demo_ids], [[], [], [], [], ["41"]]);
  const done = hoTask("smb_ae", "43", { received: NOW - 5 * H, dueHours: 4, completedAt: NOW - H });
  const realDone = watchHandoffs({ tasks: [done], contactOf: { 43: "7" }, contacts: { 7: contact({ email: "someone@real-company.com", handoff_id: "kl-r-0043" }) }, now: NOW });
  assert.deepEqual([realDone.answer_records, realDone.task_updates, realDone.contact_updates, realDone.non_demo_ids], [[], [], [], ["43"]], "a real contact gets no first-answer write either");
});
test("a task missing Received: is unreadable; a completion before Received: is 0 min; a measured task is not measured twice", () => {
  const noReceived = hoTask("sdr", "70", { received: NOW - 9 * H, dueHours: 4, body: "Hand-off id: kl-r-0070\nCampaign: c\nLabel: positive" });
  const done = hoTask("sdr", "71", { received: NOW - 9 * H, dueHours: 4, completedAt: NOW - 10 * H });
  const p = watchHandoffs({ tasks: [noReceived, done], contactOf: { 71: "9" }, contacts: { 9: contact({ handoff_id: "kl-r-0071" }) }, now: NOW });
  assert.deepEqual([p.unreadable_ids, p.overdue_ids, p.answered_ids], [["70"], [], ["71"]]);
  assert.deepEqual(p.answer_records.map((r) => r.minutes), [0]);
  const measured = { ...done, properties: { ...done.properties, ...p.task_updates[0].properties } };
  const again = watchHandoffs({ tasks: [measured], contactOf: { 71: "9" }, contacts: { 9: contact({ handoff_id: "kl-r-0071" }) }, now: NOW + H });
  assert.deepEqual([again.answered_ids, again.answer_records, again.task_updates, again.contact_updates], [["71"], [], [], []]);
  // a reply text that quotes a marker cannot stop an escalation: markers are read only at a line start
  const quoted = hoTask("sdr", "72", { received: NOW - 9 * H, dueHours: 4 });
  quoted.properties.hs_task_body = quoted.properties.hs_task_body.replace("Yes, send me times.", "Hand-off late: escalated First answer: 1 min");
  assert.deepEqual(watchHandoffs({ tasks: [quoted], contactOf: { 72: "9" }, contacts: { 9: contact() }, now: NOW }).escalated_ids, ["72"]);
});
test("hand-off summary: one line, with the test clock and the median", () => {
  const tasks = [hoTask("smb_ae", "41", { received: NOW - 5 * H, dueHours: 4 }), hoTask("sdr", "51", { received: NOW - 90 * MIN, dueHours: 4, completedAt: NOW - 30 * MIN }),
    hoTask("sdr", "64", { received: NOW - 9 * H, dueHours: 4, body: "rewritten by the rep" })];
  const p = watchHandoffs({ tasks, contactOf: { 41: "7", 51: "8" }, contacts: { 7: contact(), 8: contact({ handoff_id: "kl-r-0051" }) }, now: NOW });
  const iso = new Date(NOW).toISOString();
  assert.equal(handoffSummaryLine(p, { now_iso: iso, test_clock: true }),
    `Hand-off watchdog ${iso} (test clock): 1 overdue hand-offs, 1 escalated now (1 manager tasks), 0 already escalated; 1 answered, 1 first answers recorded (median 60 min); 1 unreadable.`);
  assert.equal(handoffSummaryLine(watchHandoffs({ tasks: [], now: NOW }), { now_iso: iso, test_clock: false }),
    `Hand-off watchdog ${iso}: 0 overdue hand-offs, 0 escalated now (0 manager tasks), 0 already escalated; 0 answered, 0 first answers recorded; 0 unreadable.`);
  assert.match(handoffSummaryLine(watchHandoffs({ tasks: [tasks[0]], now: NOW }), { now_iso: iso, test_clock: false }), /; 0 unreadable; 1 not on a demo contact, left alone\.$/);
});
const slaWf = () => JSON.parse(fs.readFileSync(path.join(__dirname, "sla-workflow.json"), "utf8"));
const runSlaGlue = (outs) => new Function("$", pureHandoff() + "\n" + glueText("handoff_sla_glue.js"))(fake$(outs))[0].json;
test("watchdog glue: reads the inbound watchdog's reads, plans the hand-offs, and reads back in read mode", () => {
  const t = hoTask("smb_ae", "41", { received: NOW - 5 * H, dueHours: 4 });
  const reads = {
    "Read tasks": { results: [t, ftTask("sdr", "60")] },
    "Contacts of tasks": { statusCode: 207, body: { results: [{ from: { id: "41" }, to: [{ toObjectId: 7 }] }] } },
    "Read contacts": { statusCode: 200, body: { results: [contact({ handoff_id: "kl-r-0041" })].map((c) => ({ ...c, id: "7" })) } },
  };
  const iso = new Date(NOW).toISOString();
  const w = runSlaGlue({ "Run settings": { mode: "watch", now: NOW, now_iso: iso, test_clock: true }, ...reads });
  assert.deepEqual([w.mode, w.escalated_ids, w.task_creates[0].contact_id], ["watch", ["41"], "7"]);
  assert.match(w.summary, /^Hand-off watchdog .* \(test clock\): 1 overdue hand-offs/);
  const r = runSlaGlue({ "Run settings": { mode: "read", now: NOW, now_iso: iso }, ...reads });
  assert.deepEqual([r.mode, r.task_creates, r.task_updates, r.contact_updates], ["read", [], [], []]);
  assert.deepEqual(r.readback.map((x) => [x.id, x.contact_id, x.contact_handoff_id, x.escalated_marks]), [["41", "7", "kl-r-0041", 0]], "only hand-off and manager tasks are read back");
  const none = runSlaGlue({ "Run settings": { mode: "watch", now: NOW, now_iso: iso, test_clock: false } });
  assert.deepEqual([none.overdue_ids, none.task_creates], [[], []], "no tasks found: the read nodes never ran");
  const settings = { "Run settings": { mode: "watch", now: NOW, now_iso: iso, test_clock: false } };
  assert.throws(() => runSlaGlue({ ...settings, ...reads, "Contacts of tasks": { statusCode: 429, body: {} } }), /Contacts of tasks: HubSpot answered 429/);
  assert.throws(() => runSlaGlue({ ...settings, ...reads, "Read contacts": { statusCode: 500, body: {} } }), /Read contacts: HubSpot answered 500/);
  const unlinked = runSlaGlue({ ...settings, ...reads, "Contacts of tasks": { statusCode: 207, body: { results: [] } }, "Read contacts": { statusCode: 400, body: {} } });
  assert.deepEqual([unlinked.escalated_ids, unlinked.non_demo_ids], [[], ["41"]], "no linked contact: the contact read had no inputs and its status is not looked at");
});
test("the watchdog's hand-off chain: reads the hand-off fields, links the manager task, writes the contact last, and keeps the inbound nodes", () => {
  const w = slaWf();
  const byName = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  assert.deepEqual([next("Plan hand-offs"), next("Manager tasks?", 0), next("Manager tasks?", 1)], [["Manager tasks?"], ["Create manager tasks"], ["Hand-off task updates?"]]);
  assert.deepEqual([next("Hand-off task updates?", 0), next("Hand-off task updates?", 1), next("Update hand-off tasks")], [["Update hand-off tasks"], ["Hand-off contact updates?"], ["Hand-off contact updates?"]]);
  assert.deepEqual([next("Hand-off contact updates?", 0), next("Hand-off contact updates?", 1), next("Update hand-off contacts")], [["Update hand-off contacts"], ["Summary"], ["Summary"]]);
  assert.match(byName["Read contacts"].parameters.jsonBody, /"handoff_id", "minutes_to_first_answer"/);
  const create = byName["Create manager tasks"].parameters;
  assert.match(create.url, /tasks\/batch\/create$/); assert.match(create.jsonBody, /associationTypeId: 204/);
  const body = JSON.parse(evalExpr(create.jsonBody, { "Plan hand-offs": { task_creates: [{ contact_id: "7", properties: { hs_task_subject: "s" } }, { contact_id: null, properties: { hs_task_subject: "t" } }] } }));
  assert.deepEqual(body.inputs, [{ properties: { hs_task_subject: "s" }, associations: [{ to: { id: "7" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 204 }] }] }, { properties: { hs_task_subject: "t" } }]);
  const summary = byName.Summary.parameters.jsCode;
  assert.ok(summary.indexOf("Plan hand-offs") > summary.indexOf("return [{ json: { mode: 'complete'"), "complete mode returns before the hand-off plan is read");
  const out = new Function("$", summary)(fake$({ "Run settings": { mode: "watch" }, Plan: { summary: "x" }, "Plan hand-offs": { summary: "y" } }))[0].json;
  assert.deepEqual([out.summary, out.handoff.summary, out.wrote.tasks], ["x", "y", false]);
  for (const n of w.nodes.filter((x) => x.type === "n8n-nodes-base.code")) assert.doesNotThrow(() => new Function("$", "$json", n.parameters.jsCode), n.name);
});

// ---- Task 10: the outbound section of the funnel report and the inbound-vs-outbound line ----
// the offline replay's state, then the 6 outcomes and R08 answered with none, all at NOW + 1 min; the report clock is NOW + clockHours
function seededWorld({ clockHours }) {
  const state = inboundState(readCsv(path.join(__dirname, "leads.csv")));
  run(state);
  const at = NOW + MIN;
  const row = (id) => rows.find((r) => r.id === id);
  // R8: HubSpot stamps the completion time on every task that becomes COMPLETED
  const complete = (t) => { if (t.properties.hs_task_status !== "COMPLETED") Object.assign(t.properties, { hs_task_status: "COMPLETED", hs_task_completion_date: new Date(at).toISOString() }); };
  const outcomes = [["R01", "meeting_booked"], ["R02", "worked"], ["R03", "not_a_fit", "too small for now"], ["R09", "wrong_person", "ask their head of revops"],
    ["R05", "already_in_pipeline", "an open deal with the AE"], ["R13", "no_response_from_prospect", "no answer to two follow-ups"]];
  for (const [id, outcome, reason] of outcomes) {
    const { email, reply_id } = row(id);
    const tasks = state.tasks[email];
    const p = planOutcome({ input: validateOutcome({ email, handoff_id: reply_id, outcome, reason }), contact: state.contacts[email], tasks, now: at });
    assert.deepEqual([p.status, p.changed], [200, true], id);
    for (const u of p.task_updates) {
      const t = tasks.find((x) => x.id === u.id);
      if (u.properties.hs_task_status === "COMPLETED") complete(t);
      Object.assign(t.properties, u.properties);
    }
    if (p.new_task) tasks.push({ id: `t-${reply_id}-referral`, properties: { ...p.new_task } });
    Object.assign(state.contacts[email].properties, p.contact_update.properties);
  }
  complete(state.tasks[row("R08").email].find((t) => HANDOFF.subjects.handoff.test(t.properties.hs_task_subject)));
  return {
    contacts: Object.values(state.contacts),
    tasks: Object.values(state.tasks).flat(),
    contactTasks: Object.fromEntries(Object.entries(state.tasks).map(([email, ts]) => [state.contacts[email].id, ts.map((t) => t.id)])),
    now: NOW + clockHours * H,
    since: NOW - 7 * 24 * H,
  };
}
// the input funnel.js build() takes: two inbound sdr leads, no tasks
function inboundInput() {
  const lead = (id, email) => ({ id, properties: { email, routed_to: "sdr", last_submission_id: `sub-${id}` } });
  return { contacts: [lead("1", "kai@tidewater.example.com"), lead("2", "noor@tidewater.example.com")], deals: [], tasks: [], contactDeals: {}, contactTasks: {}, now: NOW + 5 * H, since: NOW - 7 * 24 * H };
}

test("the outbound section of the seeded set equals a recount by hand", () => {
  // state after the offline replay, then: R01 meeting_booked, R02 worked, R03 not_a_fit, R09 wrong_person, R05 already_in_pipeline,
  // R13 no_response_from_prospect (each completed 1 min after NOW by its outcome), R08 completed 1 min after NOW with no outcome, everything else open; clock NOW + 5 h
  const w = seededWorld({ clockHours: 5 });
  assert.ok(w.contacts.some((c) => c.properties.email === "not.a.real.lead.r12@gmail.com" && c.properties.handoff_source === "agency"), "R12's gmail contact is in the world");
  const o = outboundReport(w);
  assert.deepEqual([o.scope.counted, o.scope.excluded_non_demo], [19, 0], "15 new contacts + the 4 inbound contacts that got a reply (R05, R07, R14, R17)");
  const t = o.totals;
  assert.deepEqual(t.replies, { positive: 8, info_request: 4, neutral: 3, wrong_person: 2, negative: 2, unsubscribe: 2 });
  assert.equal(t.replies_total, 21, "24 posted: 2 out_of_office not stored, 1 duplicate");
  assert.equal(t.handoffs, 14); assert.equal(t.answered, 7);
  assert.deepEqual([t.answered_in_time, t.answered_late, t.open_overdue, t.pending], [6, 1, 5, 2]);
  assert.equal(t.in_time_rate, 6 / 12);
  assert.deepEqual(t.outcomes, { worked: 1, meeting_booked: 1, not_a_fit: 1, wrong_person: 1, already_in_pipeline: 1, no_response_from_prospect: 1 });
  assert.equal(t.answered_no_outcome, 1); assert.equal(t.referrals, 3, "R16, R17 and R09's outcome");
  assert.equal(t.median_minutes_to_first_answer, 21, "answer minutes 16, 21, 21, 21, 31, 46, 301 (R05, R01, R09, R13, R02, R03, R08)");
  assert.equal(o.campaigns.reduce((s, c) => s + c.handoffs, 0), 14);
  assert.deepEqual(o.campaigns.map((c) => c.campaign), ["logistics-ops-q4", "revops-leaders", "founder-led-sales"], "8, 8 and 5 replies; a tie is broken by name");
  // one whole campaign row by hand: R01-R08 (R24 is R01's duplicate)
  assert.deepEqual(o.campaigns[0], { campaign: "logistics-ops-q4",
    replies: { positive: 8, info_request: 0, neutral: 0, wrong_person: 0, negative: 0, unsubscribe: 0 }, replies_total: 8, handoffs: 8,
    answered: 5, answered_in_time: 4, answered_late: 1, open_overdue: 3, pending: 0, in_time_rate: 4 / 8, median_minutes_to_first_answer: 31,
    outcomes: { worked: 1, meeting_booked: 1, not_a_fit: 1, wrong_person: 0, already_in_pipeline: 1, no_response_from_prospect: 0 }, answered_no_outcome: 1, referrals: 0 });
  const rev = o.campaigns[1];   // R09-R12, R16-R19: R10 is a second reply (no hand-off), R12 is the gmail hand-off
  assert.deepEqual([rev.replies.info_request, rev.replies.wrong_person, rev.replies.negative, rev.replies_total, rev.handoffs, rev.referrals, rev.open_overdue, rev.median_minutes_to_first_answer], [4, 2, 2, 8, 3, 3, 2, 21]);
  assert.deepEqual([o.campaigns[2].replies.neutral, o.campaigns[2].replies.unsubscribe, o.campaigns[2].handoffs, o.campaigns[2].pending], [3, 2, 3, 2]);
});
test("a second build of the same world is identical; a contact with both histories is in both sections and an outbound-only contact is in one", () => {
  const w = seededWorld({ clockHours: 5 });
  assert.deepEqual(outboundReport(w), outboundReport(w));
  const maya = (c) => c.properties.email === "maya@northwind-freight.example.com";
  // outbound side: Maya's hand-off (R05) is counted; without her contact it is gone
  assert.equal(outboundReport({ ...w, contacts: w.contacts.filter((c) => !maya(c)) }).totals.handoffs, outboundReport(w).totals.handoffs - 1);
  // inbound side: the inbound search is "last_submission_id is set" (deploy.py FUNNEL_FILTERS); the hand-off added nobody to it
  const inboundSeen = w.contacts.filter((c) => c.properties.last_submission_id);
  const before = Object.values(inboundState(readCsv(path.join(__dirname, "leads.csv"))).contacts);
  assert.ok(inboundSeen.some(maya));
  assert.deepEqual(inboundSeen.map((c) => c.properties.email).sort(), before.map((c) => c.properties.email).sort());
  assert.equal(w.contacts.length - inboundSeen.length, 15, "the 15 outbound-only contacts");
  const funnel = (contacts) => build({ contacts, deals: [], tasks: [], contactDeals: {}, contactTasks: {}, now: w.now, since: w.since }).stages.counts.lead;
  assert.equal(funnel(inboundSeen), funnel(before), "the inbound funnel counts the same leads with the hand-off data present");
  assert.ok(funnel(inboundSeen) > 0);
});
test("non-demo and non-agency contacts are left out; replies outside the window are not counted", () => {
  const w = seededWorld({ clockHours: 5 });
  const planted = { id: "999", properties: { email: "someone@real-company.com", handoff_source: "agency", agency_reply_log: `x|${new Date(NOW).toISOString()}|c|positive` } };
  const o = outboundReport({ ...w, contacts: [...w.contacts, planted] });
  assert.equal(o.scope.excluded_non_demo, 1); assert.equal(o.totals.replies_total, 21);
  assert.equal(outboundReport({ ...w, since: w.now + 1 }).totals.replies_total, 0);
});
test("the comparison line and the markdown name both sides and say what is not counted", () => {
  const o = outboundReport(seededWorld({ clockHours: 5 }));
  const line = comparisonLine(build(inboundInput()), o);
  assert.match(line, /^Inbound vs outbound, same window: inbound \d+ leads, \d+ MQL, .*; outbound 21 replies, 14 hand-offs, first answer inside the deadline 50% /);
  const md = outboundMarkdown(o, line);
  assert.match(md, /^## Outbound replies handed over/); assert.match(md, /\| all \| 21 \|/); assert.match(md, /out_of_office replies are ignored/); assert.ok(md.endsWith(line));
});
test("the funnel workflow adds the outbound section after Report with reads only", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "funnel-workflow.json"), "utf8"));
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  assert.deepEqual(next("Report"), ["Find outbound contacts"]);
  assert.equal(w.nodes.find((n) => n.name === "Outbound section").parameters.jsCode, pureHandoff() + "\n" + glueText("handoff_report_glue.js"));
  const live = fs.readFileSync(path.join(__dirname, "funnel_live.js"), "utf8");
  for (const n of ["Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks"]) assert.ok(live.includes(`"${n}"`), `${n} must be in funnel_live.js READ_NODES`);
  const find = w.nodes.find((n) => n.name === "Find outbound contacts");
  assert.equal(JSON.stringify(find.parameters).includes("example.com"), false, "no email filter: it would drop R12's gmail contact; outboundReport does the demo check");
  assert.match(JSON.stringify(find.parameters), /handoff_source/);
  onlyHubSpot("funnel-workflow.json", ["Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks"]);
  for (const n of ["Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks"]) assert.equal(w.nodes.find((x) => x.name === n).parameters.method, "POST", `${n}: a search or batch read`);
});

// beyond the brief's five: the edges in the brief's prose, the summary line, and the glue against a fake $()
test("outbound edges: n/a when nothing is measured, the median of an even count, a late answer, a task edited away", () => {
  const empty = outboundReport({ contacts: [], now: NOW, since: NOW - 7 * 24 * H });
  assert.deepEqual([empty.campaigns, empty.totals.campaign, empty.totals.in_time_rate, empty.totals.median_minutes_to_first_answer], [[], "all", null, null]);
  assert.deepEqual(empty.scope, { read: 0, counted: 0, excluded_non_demo: 0, not_stored: ["out_of_office"] });
  assert.match(comparisonLine(build({ ...inboundInput(), contacts: [] }), empty), /first touch inside the SLA n\/a \(median n\/a\); outbound 0 replies, 0 hand-offs, first answer inside the deadline n\/a \(median n\/a\)\.$/);
  const c = { id: "7", properties: { email: "ana@brinemoor-shipping.outbound.example.com", handoff_source: "agency", agency_reply_log: "" } };
  const tasks = [hoTask("sdr", "41", { received: NOW - 5 * H, dueHours: 4, completedAt: NOW - 3 * H }), hoTask("sdr", "42", { received: NOW - 5 * H, dueHours: 4, completedAt: NOW }),
    hoTask("sdr", "43", { received: NOW - 9 * H, dueHours: 4, body: "rewritten by the rep" }), hoTask("sdr", "44", { received: NOW - 30 * 24 * H, dueHours: 4, completedAt: NOW - 29 * 24 * H })];
  const o = outboundReport({ contacts: [c], tasks, contactTasks: { 7: ["41", "42", "43", "44"] }, now: NOW, since: NOW - 7 * 24 * H });
  const t = o.totals;
  assert.deepEqual([t.handoffs, t.answered, t.answered_in_time, t.answered_late, t.in_time_rate, t.median_minutes_to_first_answer], [2, 2, 1, 1, 0.5, 210], "120 and 300 min; the edited task and the one received before the window are not hand-offs of this window");
  assert.equal(outboundReport({ contacts: [{ ...c, properties: { ...c.properties, handoff_source: "" } }], tasks, contactTasks: { 7: ["41"] }, now: NOW, since: NOW - H }).scope.counted, 0, "not an agency contact");
});
test("outbound summary: one line", () => {
  const o = outboundReport(seededWorld({ clockHours: 5 }));
  assert.equal(outboundSummaryLine(o), "Outbound 21 replies, 14 hand-offs: 6 answered in time, 1 late, 5 open and overdue, 2 pending (in time 50%); median 21 min to first answer; 3 referrals; excluded non-demo: 0.");
  assert.match(outboundSummaryLine({ ...o, scope: { ...o.scope, truncated: true } }), /; TRUNCATED: more agency contacts or tasks than one run reads\.$/);
});
const runReportGlue = (outs) => new Function("$", pureHandoff() + "\n" + glueText("handoff_report_glue.js"))(fake$(outs))[0].json;
test("report glue: builds the outbound section from the reads, keeps every inbound key, and adds a section to the markdown", () => {
  const w = seededWorld({ clockHours: 5 });
  const agency = w.contacts.filter((c) => c.properties.handoff_source === "agency");
  const inbound = build(inboundInput());
  const report = { mode: "report", summary: "Funnel report x", ...inbound, markdown: "# Inbound funnel" };
  const links = agency.map((c) => ({ from: { id: c.id }, to: (w.contactTasks[c.id] || []).map((id) => ({ toObjectId: id })) }));
  const ids = agency.map((c) => c.id);
  const reads = {
    "Run settings": { now: w.now, since: w.since },
    Report: report,
    "Outbound ids": { ids, total: ids.length },
    "Read outbound contacts": { statusCode: 200, body: { results: agency } },
    "Outbound task links": { statusCode: 207, body: { results: links } },
    "Read outbound tasks": { statusCode: 200, body: { results: w.tasks } },
  };
  const out = runReportGlue(reads);
  assert.deepEqual(out.outbound.totals, outboundReport(w).totals);
  assert.equal(out.outbound.scope.truncated, false);
  assert.equal(out.summary, "Funnel report x"); assert.deepEqual(out.stages, inbound.stages);
  assert.equal(out.markdown, "# Inbound funnel\n\n" + outboundMarkdown(out.outbound, out.comparison));
  assert.match(out.outbound_summary, /^Outbound 21 replies/);
  const failed = runReportGlue({ ...reads, "Outbound task links": { statusCode: 500, body: {} } });
  assert.deepEqual([failed.outbound, failed.outbound_error, failed.markdown], [null, "Outbound task links: HubSpot answered 500", "# Inbound funnel"], "a failed outbound read: no outbound section, the inbound report as it was");
  // no agency contact: the read nodes never ran
  const none = runReportGlue({ "Run settings": reads["Run settings"], Report: report, "Outbound ids": { ids: [], total: 0 } });
  assert.deepEqual([none.outbound.totals.replies_total, none.outbound.scope.read], [0, 0]);
  // more than one search page of agency contacts: said, not hidden
  assert.equal(runReportGlue({ ...reads, "Outbound ids": { ids, total: 140 } }).outbound.scope.truncated, true);
  for (const n of JSON.parse(fs.readFileSync(path.join(__dirname, "funnel-workflow.json"), "utf8")).nodes.filter((x) => x.type === "n8n-nodes-base.code"))
    assert.doesNotThrow(() => new Function("$", "$json", n.parameters.jsCode), n.name);
});

// ---- Task 11: the SQL recount (handoff_recount.sql), a second count of the report from the CSV and the scenario ----
test("the SQL recount of the seeded scenario equals the report (two independent counts)", () => {
  const { recount } = require("./handoff_live.js");           // exported for this test; main runs only under require.main === module
  const sql = recount({ clockHours: 5 });
  const o = outboundReport(seededWorld({ clockHours: 5 })); const t = o.totals;
  assert.deepEqual([sql.replies_total, sql.handoffs, sql.answered_in_time, sql.answered_late, sql.open_overdue, sql.pending, sql.referrals, sql.answered_no_outcome, sql.median_minutes],
    [t.replies_total, t.handoffs, t.answered_in_time, t.answered_late, t.open_overdue, t.pending, t.referrals, t.answered_no_outcome, t.median_minutes_to_first_answer]);
  const row = (c) => [c.campaign, c.replies_total, c.handoffs, c.median_minutes ?? c.median_minutes_to_first_answer, c.referrals];
  assert.deepEqual(sql.campaigns.map(row).sort(), o.campaigns.map(row).sort(), "every campaign row, not only the totals");
});

// ---- final review fixes (2 Dec 2026) ----
test("a hand-off whose task was completed with no outcome is not open: the next reply reaches a rep again", () => {
  const { c, tasks } = openHandoff();
  assert.equal(c.properties.handoff_status, "open");
  const r2 = validateReply(reply({ reply_id: "kl-r-0002", reply_text: "Still interested, can we talk?" }), NOW + 30 * 24 * H).reply;
  const answered = tasks.map((t) => ({ ...t, properties: { ...t.properties, hs_task_status: "COMPLETED" } }));
  const p = planReply({ reply: r2, contact: c, tasks: answered, notes: [], now: NOW + 30 * 24 * H });
  assert.deepEqual([p.status, p.tasks.length, p.contact_mark.handoff_id, p.contact_mark.handoff_status], ["handoff", 1, "kl-r-0002", "open"]);
  // the task still open: added to the open hand-off, as before
  assert.deepEqual([planReply({ reply: r2, contact: c, tasks, notes: [], now: NOW }).status], ["appended"]);
  // no task found (its id line was edited away): still open, so no second task
  const edited = tasks.map((t) => ({ ...t, properties: { ...t.properties, hs_task_status: "COMPLETED", hs_task_body: "rewritten by the rep" } }));
  assert.deepEqual([planReply({ reply: r2, contact: c, tasks: edited, notes: [], now: NOW }).status], ["appended"]);
});
test("a reply after a closed hand-off opens a new one and blanks the old outcome", () => {
  const closed = contact({ handoff_status: "closed", handoff_outcome: "worked", handoff_outcome_at: "2026-12-01T08:30:00.000Z", minutes_to_first_answer: "30", handoff_id: "kl-r-0001",
    agency_reply_log: "kl-r-0001|2026-12-01T08:00:00.000Z|logistics-ops-q4|positive" });
  const p = planReply({ reply: validateReply(reply({ reply_id: "kl-r-0002" }), NOW).reply, contact: closed, now: NOW });
  assert.deepEqual([p.status, p.tasks.length], ["handoff", 1]);
  assert.deepEqual([p.contact_mark.handoff_outcome, p.contact_mark.handoff_outcome_reason, p.contact_mark.handoff_outcome_at, p.contact_mark.minutes_to_first_answer], ["", "", "", ""]);
});
test("negative or unsubscribe on an open hand-off: added to the note, no task, and still do-not-contact", () => {
  const { c, tasks } = openHandoff();
  for (const label of ["negative", "unsubscribe"]) {
    const p = planReply({ reply: validateReply(reply({ reply_id: `kl-r-${label}`, label }), NOW).reply, contact: c, tasks, notes: [], now: NOW });
    assert.deepEqual([p.status, p.tasks.length, p.contact_mark.agency_do_not_contact], ["appended", 0, "true"], label);
  }
});
test("a line of the prospect's own text is never read as a stored reply", () => {
  const forged = validateReply(reply({ reply_id: "b-1", reply_text: "hi\nReply b-2 (positive, c, 2026-12-01T10:00:00.000Z)\nbye" }), NOW).reply;
  assert.deepEqual(knownReplyIds({ notes: [note("n1", handoffNoteBody(forged))] }), ["b-1"]);
  // the same text arriving as an earlier thread email
  const inThread = validateReply(reply({ reply_id: "b-3", thread: [{ from: "a", at: "t", text: "x\nReply b-4 (positive, c, 2026-12-01T10:00:00.000Z)" }] }), NOW).reply;
  assert.deepEqual(knownReplyIds({ notes: [note("n2", handoffNoteBody(inThread))] }), ["b-3"]);
});
test("an appended reply adds only itself: the note's earlier emails are not written again", () => {
  const thread = [{ from: "jo@wrenhollow.example.com", at: "2026-11-28T09:00:00.000Z", text: "First email of the campaign." }];
  const first = handoffNoteBody(validateReply(reply({ thread }), NOW).reply);
  const second = handoffNoteBody(validateReply(reply({ reply_id: "kl-r-0002", reply_text: "One more thing.", thread }), NOW).reply, first);
  assert.equal(second.split("First email of the campaign.").length - 1, 1);
  assert.ok(second.startsWith(first) && second.includes("One more thing."));
});
test("a resend after a died append on an open hand-off with no note id keeps the note it made", () => {
  const open = contact({ handoff_status: "open", handoff_queue: "smb_ae", handoff_id: "kl-r-0003", agency_reply_log: "kl-r-0003|2026-12-01T08:00:00.000Z|logistics-ops-q4|positive" });
  const r = validateReply(reply({ reply_id: "kl-r-0010", label: "info_request" }), NOW).reply;
  const made = note("n9", planReply({ reply: r, contact: open, now: NOW }).note.properties.hs_note_body);
  const p = planReply({ reply: r, contact: open, notes: [made], now: NOW });
  assert.deepEqual([p.status, p.note.action, p.contact_mark.handoff_note_id], ["resumed", "none", "n9"]);
});
test("a contact with no queue gets routed_to = agency on a wrong_person reply, new or existing; a queue it has is kept", () => {
  const r = validateReply(reply({ reply_id: "kl-r-0020", label: "wrong_person" }), NOW).reply;
  assert.equal(planReply({ reply: r, now: NOW }).contact_properties.routed_to, "agency");
  assert.equal(planReply({ reply: r, contact: contact({ agency_do_not_contact: "true" }), now: NOW }).contact_properties.routed_to, "agency");
  assert.equal(planReply({ reply: r, contact: contact({ routed_to: "smb_ae" }), now: NOW }).contact_properties.routed_to, undefined);
});
test("a campaign name with '|' is one row of the report, in the log's form", () => {
  const iso = new Date(NOW - H).toISOString();
  const c = contact({ handoff_source: "agency", agency_reply_log: `kl-r-0001|${iso}|a/b|positive` });
  const t = hoTask("smb_ae", "1", { received: NOW - H, dueHours: 4, body: ["Hand-off id: kl-r-0001", "Campaign: a|b", "Label: positive", `Received: ${iso}`].join("\n") });
  const o = outboundReport({ contacts: [c], tasks: [t], contactTasks: { 100: ["1"] }, now: NOW, since: NOW - 24 * H });
  assert.deepEqual(o.campaigns.map((x) => [x.campaign, x.replies_total, x.handoffs]), [["a/b", 1, 1]]);
});
test("report glue: a failed outbound read costs only the outbound section", () => {
  const report = { mode: "report", summary: "Funnel report x", ...build(inboundInput()), markdown: "# Inbound funnel" };
  const out = runReportGlue({ "Run settings": { now: NOW, since: NOW - 24 * H }, Report: report, "Outbound ids": { ids: ["1"], total: 1 }, "Read outbound contacts": { statusCode: 429, body: {} } });
  assert.deepEqual([out.outbound, out.outbound_error, out.markdown, out.summary], [null, "Read outbound contacts: HubSpot answered 429", "# Inbound funnel", "Funnel report x"]);
  assert.deepEqual(out.stages, report.stages);
});
