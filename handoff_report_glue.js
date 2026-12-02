// ---- n8n glue (deploy.py appends this to handoff.js inside the funnel workflow's "Outbound section" Code node) ----
// Reads the agency contacts and their tasks (searches and batch reads only), adds the outbound section to the report
// "Report" built, and returns it. Every inbound key, the summary included, is passed on unchanged. Writes nothing.
const run = $('Run settings').first().json;
const report = $('Report').first().json;
const found = $('Outbound ids').first().json;
// HTTP nodes set to "never error" return { body, statusCode }. A failed read gives no outbound section at all: one on half the data is wrong.
const ok = (node) => {
  const r = $(node).first().json;
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
  return r.body || {};
};
try {
  // "Any outbound?" was false: no agency contact, so the read nodes never ran
  const any = $('Read outbound contacts').isExecuted;
  const contacts = any ? ok('Read outbound contacts').results || [] : [];
  const contactTasks = {};
  if (any)
    for (const r of ok('Outbound task links').results || [])
      contactTasks[String(r.from?.id)] = [...new Set([...(contactTasks[String(r.from?.id)] || []), ...(r.to || []).map((t) => String(t.toObjectId))])];
  const taskIds = [...new Set(Object.values(contactTasks).flat())];
  // with no task linked, the task read had nothing to read and its answer is not looked at
  const tasks = taskIds.length && $('Read outbound tasks').isExecuted ? ok('Read outbound tasks').results || [] : [];

  const o = outboundReport({ contacts, tasks, contactTasks, now: run.now, since: run.since });
  o.scope.search_total = Number(found.total || 0);
  o.scope.truncated = o.scope.search_total > HANDOFF.reportReadMax || taskIds.length > HANDOFF.reportReadMax;
  const comparison = comparisonLine(report, o);
  return [{ json: {
    ...report,
    outbound: o,
    outbound_summary: outboundSummaryLine(o),
    comparison,
    markdown: report.markdown + '\n\n' + outboundMarkdown(o, comparison),
  } }];
} catch (e) {
  // the inbound report is already built: a failed outbound read costs only the outbound section, and the answer says so
  return [{ json: { ...report, outbound: null, outbound_error: String(e.message) } }];
}
