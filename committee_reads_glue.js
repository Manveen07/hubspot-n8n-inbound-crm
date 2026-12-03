// ---- n8n glue (deploy.py appends this to hygiene.js + committee.js in the committee workflow's "Plan" node and the funnel
// report's "Committee section" node) ----
// committeeReads() turns the read chain's answers into planCommittee's / committeeReport's input. The HTTP nodes are set to
// "never error" and return { body, statusCode }: a read that was asked for and failed stops the run, because planning on a
// half-read portal would open a task on a deal that is in fact covered. A read with nothing to ask for is "nothing".
function committeeReads() {
  const ok = (node) => {
    const r = $(node).first().json;
    if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
    return r.body || {};
  };
  const assoc = (node) =>
    Object.fromEntries((ok(node).results || []).map((r) => [String(r.from?.id), [...new Set((r.to || []).map((t) => String(t.toObjectId)))]]));
  const found = $('Open deal ids').first().json;
  if (found.error) throw new Error(found.error);
  const out = { deals: found.deals, total: found.total, truncated: found.truncated, dealCompanies: {}, dealContacts: {}, dealTasks: {},
    companies: [], companyContacts: {}, contacts: [], tasks: [] };
  if (!found.deals.length) return out;
  out.dealCompanies = assoc('Companies of deals');
  out.dealContacts = assoc('Contacts of deals');
  const ids = $('Committee company ids').first().json;
  if (ids.error) throw new Error(ids.error);
  if (ids.company_ids.length) {
    out.companies = ok('Read deal companies').results || [];
    out.companyContacts = assoc('Contacts of companies');
  }
  const asked = $('Committee contact reads').all().map((i) => i.json);
  if (asked.some((a) => a.error)) throw new Error(asked.find((a) => a.error).error);
  $('Read committee contacts').all().forEach((it, i) => {
    if (!asked[i] || !asked[i].body.inputs.length) return;
    const r = it.json;
    if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`Read committee contacts: HubSpot answered ${r.statusCode}`);
    out.contacts.push(...((r.body || {}).results || []));
  });
  // the committee job also reads each deal's tasks (the "Committee check: deal <id>" line); the report does not
  if ($('Committee contact reads').first().json.with_tasks) {
    out.dealTasks = assoc('Tasks of deals');
    const taskIds = [...new Set(Object.values(out.dealTasks).flat())];
    if (taskIds.length) out.tasks = ok('Read deal tasks').results || [];
  }
  return out;
}

// the read-back a run returns: demo records in full; a non-demo company or contact only as an id (nothing about it is shown)
function committeeStored(reads) {
  const co = (c) => (isDemoDomain(cprop(c, 'domain'))
    ? { id: String(c.id), demo: true, domain: cprop(c, 'domain'), name: cprop(c, 'name'), account_queue: cprop(c, 'account_queue') }
    : { id: String(c.id), demo: false });
  const ct = (c) => (isDemoEmail(cprop(c, 'email'))
    ? { id: String(c.id), demo: true, email: cprop(c, 'email'), jobtitle: cprop(c, 'jobtitle'), hs_buying_role: cprop(c, 'hs_buying_role'),
      buying_role_source: cprop(c, 'buying_role_source'), buying_role_reason: cprop(c, 'buying_role_reason'), last_submission_id: cprop(c, 'last_submission_id') }
    : { id: String(c.id), demo: false });
  return {
    deals: reads.deals.map((d) => ({ id: String(d.id), dealname: cprop(d, 'dealname'), dealstage: cprop(d, 'dealstage') })),
    deal_companies: reads.dealCompanies, deal_contacts: reads.dealContacts, deal_tasks: reads.dealTasks, company_contacts: reads.companyContacts,
    companies: reads.companies.map(co), contacts: reads.contacts.map(ct),
    tasks: reads.tasks.map((t) => ({ id: String(t.id), subject: cprop(t, 'hs_task_subject'), status: cprop(t, 'hs_task_status'), marker: cprop(t, 'hs_task_body').split('\n')[0] })),
  };
}
