// ---- n8n glue (deploy.py appends this after committee_reads_glue.js in the committee workflow's "Plan" Code node) ----
// Plans the night's role writes and tasks from the fresh reads. Writes nothing itself: the nodes after it do, when write is true.
const run = $('Run settings').first().json;
const reads = committeeReads();
const p = planCommittee({ ...reads, now: run.now });
// role writes in batches of 100 (HubSpot's batch limit)
const role_batches = Array.from({ length: Math.ceil(p.role_updates.length / 100) }, (_, i) => p.role_updates.slice(i * 100, i * 100 + 100));
return [{ json: {
  now: run.now_iso, write: run.write, truncated: reads.truncated, search_total: reads.total,
  ...p, role_batches, summary: committeeSummary(p, run.now_iso), stored: committeeStored(reads),
} }];
