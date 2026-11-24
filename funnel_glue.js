// ---- n8n glue (deploy.py appends this to funnel.js inside the funnel workflow's "Report" Code node) ----
// Reads the run settings and the fresh HubSpot reads (all by id), calls build() above, and returns the report. Writes nothing.
const run = $('Run settings').first().json;
const ids = $('Contact ids').first().json;
// HTTP nodes set to "never error" return { body, statusCode }. Any failed read stops the run: a report on half the data is wrong.
const ok = (node, r) => {
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
  return r.body || {};
};
// each per-item read node answers in the order of the plan node's items
const reads = (planNode, readNode) =>
  $(readNode).isExecuted ? $(readNode).all().map((it, i) => ({ kind: $(planNode).all()[i].json.kind, body: ok(readNode, it.json) })) : [];
const all = [...reads('Plan reads', 'Read links'), ...reads('Plan record reads', 'Read records')];
const results = (kind) => all.filter((x) => x.kind === kind).flatMap((x) => x.body.results || []);
const links = (kind) => {
  const m = {};
  for (const r of results(kind)) m[String(r.from?.id)] = [...new Set([...(m[String(r.from?.id)] || []), ...(r.to || []).map((t) => String(t.toObjectId))])];
  return m;
};

const report = build({
  contacts: results('contacts'),
  deals: results('deals'),
  tasks: results('tasks'),
  contactDeals: links('contact_deals'),
  contactTasks: links('contact_tasks'),
  now: run.now,
  since: run.since,
  planted: run.plant,
});
return [{ json: {
  mode: 'report', test_clock: run.test_clock, truncated: ids.truncated, search_total: ids.total,
  summary: summaryLine(report, { truncated: ids.truncated }),
  ...report,
  markdown: markdown(report),
} }];
