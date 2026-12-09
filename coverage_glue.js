// ---- n8n glue (deploy.py appends this after coverage_reads_glue.js in the coverage workflow's "Plan" Code node) ----
// Plans the night's writes from the fresh reads and the fixture provider. Writes nothing itself: the nodes after it do, when
// write is true, in this order: creates and their company links, contact updates (targeting removals ride here, so they never
// wait for the post), the targeting events, targeting adds (only after the post went through), requests.
const run = $('Run settings').first().json;
const reads = coverageReads();
const p = planCoverage({ ...reads, provider: coverageProvider(COVERAGE_FIXTURE), now: run.now, dry_run: !run.write });
// HubSpot's batch limit is 100
const batches = (xs) => Array.from({ length: Math.ceil(xs.length / 100) }, (_, i) => xs.slice(i * 100, i * 100 + 100));
return [{ json: {
  now: run.now_iso, write: run.write, truncated: reads.truncated, search_total: reads.total, ...p,
  update_batches: batches(p.updates.filter((u) => Object.keys(u.properties).length).map((u) => ({ id: u.id, properties: u.properties }))),
  create_batches: batches(p.creates.map((c) => ({ properties: c.properties }))),
  company_batches: batches(p.company_updates),
  summary: coverageSummary(p, run.now_iso),
  stored: coverageStored({ ...reads, now: run.now }),
} }];
