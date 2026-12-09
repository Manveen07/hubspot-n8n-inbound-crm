// ---- n8n glue (deploy.py appends this to the coverage rules in the rep decision workflow's "Decide seat" node) ----
// A rep sets a contact's seats: reads the contact by id or email (a GET, not a search), plans with planSeatOverride above.
const v = $('Check seat').first().json;
const r = $('Read seat contact').first().json;
// never-error HTTP node: 200 = found, 404 = no such contact, anything else stops the run (a guess would write blind)
if (r.statusCode !== 200 && r.statusCode !== 404) throw new Error(`Read seat contact: HubSpot answered ${r.statusCode}`);
const contact = r.statusCode === 200 ? { id: String(r.body.id), properties: r.body.properties || {} } : null;
const d = planSeatOverride(v, contact, Date.now());
return [{ json: { ...d, seat: v.auto ? 'auto' : v.seats, dry_run: v.dry_run } }];
