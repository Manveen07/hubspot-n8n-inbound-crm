// ---- n8n glue (deploy.py appends this to sla.js inside the watchdog's "Plan" Code node) ----
// Reads the run settings and the fresh HubSpot reads, calls the pure functions above, and shapes every write.
const run = $('Run settings').first().json;
// HTTP nodes set to "never error" return { body, statusCode }; the others return the body itself
const bodyOf = (node) => {
  if (!$(node).isExecuted) return {};
  const j = $(node).first().json;
  return j.statusCode !== undefined ? j.body || {} : j;
};
// fresh batch reads, not the search results: HubSpot search lags a few seconds behind writes, a read by id does not
const tasks = bodyOf('Read tasks').results || [];
const contactOf = Object.fromEntries(
  (bodyOf('Contacts of tasks').results || [])
    .map((l) => [String(l.from?.id), String((l.to || [])[0]?.toObjectId ?? '')])
    .filter(([, c]) => c),
);
const contacts = Object.fromEntries((bodyOf('Read contacts').results || []).map((c) => [String(c.id), c]));

if (run.mode === 'read') {
  // test path: read back what earlier runs wrote, write nothing
  const readback = tasks.map((t) => {
    const c = contacts[contactOf[String(t.id)]];
    return {
      id: String(t.id),
      subject: prop(t, 'hs_task_subject'),
      status: prop(t, 'hs_task_status'),
      priority: prop(t, 'hs_task_priority'),
      due: prop(t, 'hs_timestamp'),
      created: prop(t, 'hs_createdate') || t.createdAt || '',
      completed: prop(t, 'hs_task_completion_date'),
      escalated_marks: String(prop(t, 'hs_task_body')).split(SLA.escalatedMarker).length - 1,
      measured_marks: String(prop(t, 'hs_task_body')).split(SLA.measuredMarker).length - 1,
      contact_id: contactOf[String(t.id)] || null,
      contact_minutes_to_first_touch: c ? c.properties?.minutes_to_first_touch ?? null : null,
    };
  });
  return [{ json: { mode: 'read', now: run.now_iso, readback, task_updates: [], contact_updates: [], summary: `SLA watchdog read-back: ${readback.length} tasks` } }];
}

const p = plan({ tasks, contactOf, now: run.now });
return [{ json: { mode: 'watch', now: run.now_iso, test_clock: run.test_clock, ...p, summary: summaryLine(p, run) } }];
