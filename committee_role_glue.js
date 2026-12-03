// ---- n8n glue (deploy.py appends this to hygiene.js + committee.js in the rep decision workflow's "Decide role" node) ----
// The rep's buying-role override: reads the contact by id or email (a GET, not a search), plans with planRoleOverride above.
const v = $('Check role').first().json;
const r = $('Read role contact').first().json;
// never-error HTTP node: 200 = found, 404 = no such contact, anything else stops the run (a guess would write blind)
if (r.statusCode !== 200 && r.statusCode !== 404) throw new Error(`Read role contact: HubSpot answered ${r.statusCode}`);
const contact = r.statusCode === 200 ? { id: String(r.body.id), properties: r.body.properties || {} } : null;
const d = planRoleOverride(v, contact, Date.now());
return [{ json: { ...d, buying_role: v.auto ? 'auto' : v.roles, dry_run: v.dry_run } }];
