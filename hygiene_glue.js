// ---- n8n glue (deploy.py appends this to hygiene.js inside the hygiene workflow's "Plan" Code node) ----
// Reads the run settings and the fresh HubSpot reads, calls plan() above, and shapes every write.
const run = $('Run settings').first().json;
const ids = $('Collect ids').first().json;
// these HTTP nodes are set to "never error" and return { body, statusCode }. A read with nothing to ask for is "nothing";
// any other failure stops the run, because planning on a half-read portal would merge or recycle the wrong records.
const read = (node, asked) => {
  if (!asked) return {};
  const r = $(node).first().json;
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
  return r.body || {};
};
const assoc = (node, asked) =>
  Object.fromEntries((read(node, asked).results || []).map((r) => [String(r.from?.id), [...new Set((r.to || []).map((t) => String(t.toObjectId)))]]));

const contacts = read('Read contacts', ids.contact_ids.length).results || [];
const contactCompanies = assoc('Companies of contacts', ids.contact_ids.length);
const contactTasks = assoc('Tasks of contacts', ids.contact_ids.length);
const tasks = read('Read tasks', ids.task_ids.length).results || [];
// archived companies drop out here: a batch read by id returns only live records (207 lists the rest as errors)
const companies = read('Read companies', ids.company_ids.length).results || [];
const companyContacts = assoc('Contacts of companies', ids.company_ids.length);
const companyDeals = assoc('Deals of companies', ids.company_ids.length);

const p = plan({ contacts, companies, contactCompanies, companyContacts, companyDeals, tasks, contactTasks, now: run.now });

// what HubSpot held when this run read it (the live check's read-back)
const flat = (x) => ({ id: String(x.id), ...x.properties });
const stored = {
  contacts: contacts.map(flat),
  companies: companies.map(flat),
  contact_companies: contactCompanies,
  contact_tasks: contactTasks,
  company_contacts: companyContacts,
  company_deals: companyDeals,
  tasks: tasks.map((t) => ({ id: String(t.id), subject: prop(t, 'hs_task_subject'), status: prop(t, 'hs_task_status'), due: prop(t, 'hs_timestamp') })),
};
return [{ json: {
  mode: 'clean', now: run.now_iso, write: run.write, truncated: ids.truncated,
  ...p, summary: summaryLine(p, run), stored,
} }];
