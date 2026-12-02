// Offline replay of the seeded agency replies (handoff-replies.csv) against the inbound leads, carrying HubSpot's state forward.
// Run: node handoff_replay.js   (prints one line per reply)
// pass 2 of the same replies on the same state = every reply is a duplicate or ignored.
const path = require("node:path");
const { validateReply, planReply } = require("./handoff.js");
const { readCsv, replay } = require("./replay.js");

const MIN = 60000;
const DAY = 86400e3;

// the webhook body the agency would send for one CSV row
function replyBody(row, now) {
  const received = now - Number(row.age_min) * MIN;
  return {
    reply_id: row.reply_id,
    received_at: new Date(received).toISOString(),
    campaign: row.campaign,
    label: row.label,
    email: row.email,
    first_name: row.first_name,
    last_name: row.last_name,
    title: row.title,
    company_name: row.company,
    company_domain: row.domain,
    company_size: row.employees,
    reply_text: row.reply_text,
    thread: [
      { from: "jo@wrenhollow.example.com", at: new Date(received - 3 * DAY).toISOString(), text: `First email of the ${row.campaign} campaign.` },
      { from: "jo@wrenhollow.example.com", at: new Date(received - DAY).toISOString(), text: `Follow-up in the ${row.campaign} campaign.` },
    ],
  };
}

// HubSpot as the inbound replay leaves it, in the shape planReply reads
function inboundState(leads) {
  const inbound = { contacts: {}, companies: {} };
  replay(leads, inbound);
  const submission = Object.fromEntries(leads.map((l) => [l.email.trim().toLowerCase(), l.id]));
  const contacts = {};
  for (const [email, c] of Object.entries(inbound.contacts))
    contacts[email] = { id: `ct-${submission[email]}`, properties: { email, routed_to: c.queue, last_submission_id: `sub-${submission[email]}` } };
  const companies = {};
  for (const [domain, co] of Object.entries(inbound.companies)) companies[domain] = { id: co.id, properties: { domain, ...co.properties } };
  return { contacts, companies, tasks: {}, notes: {} };
}

// writes one plan into state, in the glue's order: company, contact, note, tasks, then the contact's hand-off fields
function applyPlan(state, reply, plan) {
  const email = reply.email;
  const domain = reply.company_domain;
  if (plan.company.action === "create") state.companies[domain] = { id: `c-${domain}`, properties: { ...plan.company.properties } };
  if (plan.company.action === "update") Object.assign(state.companies[domain].properties, plan.company.properties);
  const contact = (state.contacts[email] ||= { id: `ct-${reply.reply_id}`, properties: {} });
  Object.assign(contact.properties, plan.contact_properties);
  const notes = (state.notes[email] ||= []);
  let createdNoteId = null;
  if (plan.note.action === "create") {
    createdNoteId = `n-${reply.reply_id}`;
    notes.push({ id: createdNoteId, properties: { ...plan.note.properties } });
  }
  if (plan.note.action === "append") Object.assign(notes.find((n) => n.id === plan.note.id).properties, plan.note.properties);
  const tasks = (state.tasks[email] ||= []);
  plan.tasks.forEach((t, i) => tasks.push({ id: `t-${reply.reply_id}-${i + 1}`, properties: { ...t } }));
  // R5: only a hand-off's note becomes handoff_note_id, never a referral or note-only note
  const mark = { ...plan.contact_mark };
  if (createdNoteId && plan.note_sets_handoff_note_id) mark.handoff_note_id = createdNoteId;
  Object.assign(contact.properties, mark);
}

function replayReplies(rows, state, { now = Date.now() } = {}) {
  return rows.map((row) => {
    const v = validateReply(replyBody(row, now), now);
    const base = { id: row.id, reply_id: row.reply_id };
    if (!v.ok) return { ...base, ok: false, status: "invalid", queue: null, why: v.errors.join("; "), company_action: "none", note_action: "none", tasks: 0, task_subjects: [] };
    const r = v.reply;
    const plan = planReply({
      reply: r,
      contact: state.contacts[r.email] || null,
      company: (r.company_domain && state.companies[r.company_domain]) || null,
      tasks: state.tasks[r.email] || [],
      notes: state.notes[r.email] || [],
      now,
    });
    if (plan.changed) applyPlan(state, r, plan);
    return {
      ...base,
      ok: true,
      status: plan.status,
      queue: plan.queue,
      why: plan.why,
      company_action: plan.company.action,
      note_action: plan.note.action,
      tasks: plan.tasks.length,
      task_subjects: plan.tasks.map((t) => t.hs_task_subject),
    };
  });
}

module.exports = { replyBody, inboundState, replayReplies };

if (require.main === module) {
  const rows = readCsv(path.join(__dirname, "handoff-replies.csv"));
  const state = inboundState(readCsv(path.join(__dirname, "leads.csv")));
  for (const g of replayReplies(rows, state)) {
    console.log(`${g.id}  ${g.reply_id}  ${g.status.padEnd(9)} ${String(g.queue || "-").padEnd(13)} company ${g.company_action.padEnd(6)} note ${g.note_action.padEnd(6)} ${g.task_subjects.join(" | ") || "no task"}`);
  }
}
