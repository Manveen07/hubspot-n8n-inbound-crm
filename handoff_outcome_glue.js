// ---- n8n glue (deploy.py appends this to handoff.js inside the rep decision workflow's "Decide outcome" Code node) ----
// Reads the checked outcome and the fresh HubSpot reads, calls planOutcome() above, and shapes every write.
const input = $('Check outcome').first().json;
// these HTTP nodes are set to "never error" and return { body, statusCode }
const res = (node) => $(node).first().json;
const c = res('Read hand-off contact');
if (c.statusCode !== 200 && c.statusCode !== 404) throw new Error(`Read hand-off contact: HubSpot answered ${c.statusCode}`);
const contact = c.statusCode === 200 ? c.body : null;
// a failed read must stop the run: planning on "no tasks" would close the hand-off and leave its rep task open.
// A contact with no linked tasks made the batch read run with no inputs, so its status means nothing.
const taskIds = [...new Set(((contact?.associations?.tasks || {}).results || []).map((a) => String(a.id)))];
let tasks = [];
if (taskIds.length) {
  const r = res('Read hand-off tasks');
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`Read hand-off tasks: HubSpot answered ${r.statusCode}`);
  tasks = (r.body || {}).results || [];
}
const plan = planOutcome({ input, contact, tasks, now: Date.now() });

// what HubSpot held before this run (a resend or a dry run is the read-back); demo contacts only, so the answer never shows a real record
const stored = contact && isDemoReplyEmail(contact.properties?.email) ? {
  contact: { id: String(contact.id), ...contact.properties },
  tasks: tasks.map((t) => ({ id: String(t.id), ...t.properties })),
} : null;
const dry_run = input.dry_run === true;
return [{ json: { ...plan, dry_run, write: plan.status === 200 && plan.changed && !dry_run, contact_id: contact ? String(contact.id) : null, stored } }];
