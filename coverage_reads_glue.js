// ---- n8n glue (deploy.py appends this to the coverage rules in the coverage workflow's "Plan" node and the funnel report's
// "Coverage section" node) ----
// coverageReads() turns the read chain's answers into planCoverage's input. The HTTP nodes are set to "never error" and return
// { body, statusCode }: a read that was asked for and failed stops the run, because planning on a half-read portal could create
// a contact that exists. A read with nothing to ask for is "nothing". The report reads no capture and no company links, and
// names its two contact-read nodes differently (the funnel workflow has its own).
function coverageReads({ captured: withCaptured = true, links = true, reads = 'Contact reads', read = 'Read contacts' } = {}) {
  const ok = (node, r) => {
    if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
    return r.body || {};
  };
  let captured = [];
  if (withCaptured) {
    const cap = $('Read captured').first().json;
    if (cap.statusCode !== 200) throw new Error(`Read captured: the capture workflow answered ${cap.statusCode}`);
    captured = (((cap.body || {}).events) || []).map((e) => ({ contact_id: String(e.contact_id), seat: String(e.seat) }));
  }
  const t = $('Target ids').first().json;
  if (t.error) throw new Error(t.error);
  const out = { companies: t.companies, total: t.total, truncated: t.truncated, companyContacts: {}, contacts: [], contactCompanies: {}, captured };
  if (!t.ids.length) return out;
  out.companyContacts = Object.fromEntries((ok('Contacts of targets', $('Contacts of targets').first().json).results || [])
    .map((r) => [String(r.from?.id), [...new Set((r.to || []).map((x) => String(x.toObjectId)))]]));
  const asked = $(reads).all().map((i) => i.json);
  if (asked.some((a) => a.error)) throw new Error(asked.find((a) => a.error).error);
  const byId = {};
  $(read).all().forEach((it, i) => {
    if (!asked[i] || !asked[i].body.inputs.length) return;
    for (const c of ok(read, it.json).results || []) byId[String(c.id)] = c;
  });
  out.contacts = Object.values(byId);
  if (!links) return out;
  // the company links of contacts read by email that no target account lists (fix B: a create whose link failed)
  const askedLinks = $('Company reads').all().map((i) => i.json);
  if (askedLinks.some((a) => a.error)) throw new Error(askedLinks.find((a) => a.error).error);
  out.contactCompanies = {};
  $('Companies of found').all().forEach((it, i) => {
    const inputs = (askedLinks[i] && askedLinks[i].body.inputs) || [];
    if (!inputs.length) return;
    const got = Object.fromEntries((ok('Companies of found', it.json).results || [])
      .map((r) => [String(r.from?.id), (r.to || []).map((x) => String(x.toObjectId))]));
    for (const { id } of inputs) out.contactCompanies[String(id)] = got[String(id)] || []; // left out of the answer = no company
  });
  return out;
}
