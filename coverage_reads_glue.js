// ---- n8n glue (deploy.py appends this to the coverage rules in the coverage workflow's "Plan" node) ----
// coverageReads() turns the read chain's answers into planCoverage's input. The HTTP nodes are set to "never error" and return
// { body, statusCode }: a read that was asked for and failed stops the run, because planning on a half-read portal could create
// a contact that exists. A read with nothing to ask for is "nothing".
function coverageReads() {
  const ok = (node, r) => {
    if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
    return r.body || {};
  };
  const cap = $('Read captured').first().json;
  if (cap.statusCode !== 200) throw new Error(`Read captured: the capture workflow answered ${cap.statusCode}`);
  const captured = (((cap.body || {}).events) || []).map((e) => ({ contact_id: String(e.contact_id), seat: String(e.seat) }));
  const t = $('Target ids').first().json;
  if (t.error) throw new Error(t.error);
  const out = { companies: t.companies, total: t.total, truncated: t.truncated, companyContacts: {}, contacts: [], captured };
  if (!t.ids.length) return out;
  out.companyContacts = Object.fromEntries((ok('Contacts of targets', $('Contacts of targets').first().json).results || [])
    .map((r) => [String(r.from?.id), [...new Set((r.to || []).map((x) => String(x.toObjectId)))]]));
  const asked = $('Contact reads').all().map((i) => i.json);
  if (asked.some((a) => a.error)) throw new Error(asked.find((a) => a.error).error);
  const byId = {};
  $('Read contacts').all().forEach((it, i) => {
    if (!asked[i] || !asked[i].body.inputs.length) return;
    for (const c of ok('Read contacts', it.json).results || []) byId[String(c.id)] = c;
  });
  out.contacts = Object.values(byId);
  return out;
}
