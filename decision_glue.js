// ---- n8n glue (deploy.py appends this to decision.js inside the rep decision workflow's "Decide" Code node) ----
// Reads the checked input and the fresh HubSpot reads, calls plan() above, and shapes every write.
const input = $('Check decision').first().json;
// these HTTP nodes are set to "never error" and return { body, statusCode }
const res = (node) => $(node).first().json;
const c = res('Read contact');
if (c.statusCode !== 200 && c.statusCode !== 404) throw new Error(`Read contact: HubSpot answered ${c.statusCode}`);
const contact = c.statusCode === 200 ? c.body : null;
const assocIds = (kind) => [...new Set(((contact?.associations?.[kind] || {}).results || []).map((a) => String(a.id)))];
// a failed read must stop the run: planning on "no deals" would leave an open deal behind a rejected lead
const batch = (node, kind) => {
  if (!assocIds(kind).length) return [];
  const r = res(node);
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
  return r.body.results || [];
};
const deals = batch('Read deals', 'deals');
const tasks = batch('Read tasks', 'tasks');
const p = plan({ input, contact, deals, tasks, now: Date.now() });

// what HubSpot held before this run (a resend or a dry run is the read-back)
const stored = contact ? {
  contact: { id: String(contact.id), ...contact.properties },
  deals: deals.map((d) => ({ id: String(d.id), ...d.properties })),
  tasks: tasks.map((t) => ({ id: String(t.id), ...t.properties })),
} : null;
const write = p.status === 200 && p.changed && !input.dry_run;
return [{ json: { ...p, dry_run: input.dry_run, write, contact_id: contact ? String(contact.id) : null, stored } }];
