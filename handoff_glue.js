// ---- n8n glue (deploy.py appends this to handoff.js inside the hand-off workflow's "Plan" Code node) ----
// Reads the checked reply and the fresh HubSpot reads, calls planReply() above, and shapes every write.
const input = $('Check reply').first().json;
const reply = input.reply;
// these HTTP nodes are set to "never error" and return { body, statusCode }
const res = (node) => $(node).first().json;
const c = res('Read contact');
if (c.statusCode !== 200 && c.statusCode !== 404) throw new Error(`Read contact: HubSpot answered ${c.statusCode}`);
const contact = c.statusCode === 200 ? c.body : null;
const assocIds = (kind) => [...new Set(((contact?.associations?.[kind] || {}).results || []).map((a) => String(a.id)))];
// a failed read must stop the run: planning on "no notes" would write a second thread note or task.
// A new contact has no links, so its batch reads ran with no inputs and their status means nothing.
const batch = (node, kind) => {
  if (!assocIds(kind).length) return [];
  const r = res(node);
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
  return (r.body || {}).results || [];
};
const tasks = batch('Read tasks', 'tasks');
const notes = batch('Read notes', 'notes');
// a reply with no company domain (free mail) skips the search
let company = null;
if ($('Find company').isExecuted) {
  const f = res('Find company');
  if (f.statusCode !== 200) throw new Error(`Find company: HubSpot answered ${f.statusCode}`);
  company = ((f.body || {}).results || [])[0] || null;
}
const owner = ($('Get owner').first().json.results || [])[0];
const ownerId = owner ? String(owner.id) : null;
const plan = planReply({ reply, contact, company, tasks, notes, ownerId, now: Date.now() });

// what HubSpot held before this run (a resend or a dry run is the read-back)
const stored = {
  contact: contact ? { id: String(contact.id), ...contact.properties } : null,
  tasks: tasks.map((t) => ({ id: String(t.id), ...t.properties })),
  notes: notes.map((n) => ({ id: String(n.id), ...n.properties })),
};
const dry_run = input.dry_run === true;
return [{ json: {
  ...plan,
  reply_id: reply.reply_id,
  email: reply.email,
  dry_run,
  http: plan.status === 'refused' ? 400 : 200,
  write: plan.changed && !dry_run,
  contact_id: contact ? String(contact.id) : null,
  stored,
} }];
