// ---- n8n glue (deploy.py appends this after coverage_reads_glue.js in the funnel report's "Coverage section" node) ----
// Adds the coverage section to the report "Committee section" built: counts what is stored on the target accounts. Writes
// nothing. `coverage_stored` is the rows it read (a non-demo record keeps only its id), for the live check's SQL recount.
const prev = $('Committee section').first().json;
try {
  const now = $('Run settings').first().json.now;
  const reads = coverageReads({ captured: false, links: false, reads: 'Coverage contact reads', read: 'Read coverage contacts' });
  const c = { ...coverageReport({ ...reads, now }), search_total: reads.total, truncated: reads.truncated };
  return [{ json: { ...prev, coverage: c, coverage_summary: coverageReportLine(c), coverage_stored: coverageStored({ ...reads, now }),
    markdown: prev.markdown + '\n\n' + coverageMarkdown(c) } }];
} catch (e) {
  // the rest of the report is already built: a failed coverage read costs only this section, and the answer says so
  return [{ json: { ...prev, coverage: null, coverage_error: String(e.message) } }];
}
