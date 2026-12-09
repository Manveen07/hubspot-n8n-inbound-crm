// ---- n8n glue (deploy.py appends this to the coverage rules in the rep decision workflow's fill-request nodes) ----
// An AE asks for a seat to be filled. fillCompany() picks the company the search found (by id or domain) and says whether its
// people may be read (a demo target account only: a real company's people are never asked for); fillDecision() plans with
// planFillRequest above, from the company and its contacts.
function fillCompany() {
  const r = $('Find fill company').first().json;
  if (r.statusCode !== 200) throw new Error(`Find fill company: HubSpot answered ${r.statusCode}`);
  const hits = ((r.body || {}).results || []).slice().sort((a, b) => Number(a.id) - Number(b.id));
  const company = hits.length ? { id: String(hits[0].id), properties: hits[0].properties || {} } : null;
  const domain = company ? String(company.properties.domain || '').trim().toLowerCase() : '';
  const target = company ? String(company.properties[COVERAGE.targetField] || '').toLowerCase() === 'true' : false;
  return { company, read_people: Boolean(company && isDemoDomain(domain) && target) };
}

function fillDecision() {
  const v = $('Check fill').first().json;
  const { company } = $('Fill company').first().json;
  let contacts = [];
  if ($('Contacts of fill company').isExecuted) {
    const a = $('Contacts of fill company').first().json;
    if (a.statusCode !== 200 && a.statusCode !== 207) throw new Error(`Contacts of fill company: HubSpot answered ${a.statusCode}`);
    const ids = ((a.body || {}).results || []).flatMap((x) => (x.to || []).map((t) => String(t.toObjectId)));
    if (ids.length) {
      const c = $('Read fill contacts').first().json;
      if (c.statusCode !== 200 && c.statusCode !== 207) throw new Error(`Read fill contacts: HubSpot answered ${c.statusCode}`);
      contacts = ((c.body || {}).results || []).map((x) => ({ id: String(x.id), properties: x.properties || {} }));
    }
  }
  const d = planFillRequest(v, company, contacts, Date.now());
  return { ...d, seat: v.seat, dry_run: v.dry_run };
}
