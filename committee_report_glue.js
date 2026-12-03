// ---- n8n glue (deploy.py appends this after committee_reads_glue.js in the funnel report's "Committee section" node) ----
// Adds the committee section to the report "Outbound section" built: counts what is stored on the open deals. Writes nothing.
const prev = $('Outbound section').first().json;
try {
  const reads = committeeReads();
  const c = { ...committeeReport(reads), search_total: reads.total, truncated: reads.truncated };
  return [{ json: { ...prev, committee: c, committee_summary: committeeReportLine(c), markdown: prev.markdown + '\n\n' + committeeMarkdown(c) } }];
} catch (e) {
  // the rest of the report is already built: a failed committee read costs only this section, and the answer says so
  return [{ json: { ...prev, committee: null, committee_error: String(e.message) } }];
}
