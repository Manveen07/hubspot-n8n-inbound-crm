// ---- n8n glue (deploy.py appends this to handoff.js inside the watchdog's "Plan hand-offs" Code node) ----
// Reads the run settings and the same fresh HubSpot reads the inbound "Plan" used, calls watchHandoffs() above, and shapes every write.
const run = $('Run settings').first().json;
// HTTP nodes set to "never error" return { body, statusCode }; the others return the body itself
const bodyOf = (node) => {
  if (!$(node).isExecuted) return {};
  const j = $(node).first().json;
  return j.statusCode !== undefined ? j.body || {} : j;
};
const tasks = bodyOf('Read tasks').results || [];
const contactOf = Object.fromEntries(
  (bodyOf('Contacts of tasks').results || [])
    .map((l) => [String(l.from?.id), String((l.to || [])[0]?.toObjectId ?? '')])
    .filter(([, c]) => c),
);
const contacts = Object.fromEntries((bodyOf('Read contacts').results || []).map((c) => [String(c.id), c]));
// a failed read must stop the run: planning on "no contacts" would mark tasks whose contact was never read.
// With no task there was nothing to look up, and with no linked contact the contact read ran with no inputs.
for (const n of ['Contacts of tasks', 'Read contacts']) {
  if (!$(n).isExecuted) continue;
  const s = $(n).first().json.statusCode;
  if (s === undefined || !tasks.length || (n === 'Read contacts' && !Object.keys(contactOf).length)) continue;
  if (s !== 200 && s !== 207) throw new Error(`${n}: HubSpot answered ${s}`);
}

if (run.mode === 'read') {
  // test path: read back the hand-off and manager tasks earlier runs wrote, write nothing
  const field = (t, k) => String(t?.properties?.[k] ?? '');
  const marks = (t, marker) => field(t, 'hs_task_body').split('\n').filter((l) => l.startsWith(marker)).length;
  const readback = tasks
    .filter((t) => HANDOFF.subjects.handoff.test(field(t, 'hs_task_subject')) || HANDOFF.subjects.manager.test(field(t, 'hs_task_subject')))
    .map((t) => {
      const cid = contactOf[String(t.id)] || null;
      const c = cid ? contacts[cid] : null;
      return {
        id: String(t.id),
        subject: field(t, 'hs_task_subject'),
        status: field(t, 'hs_task_status'),
        priority: field(t, 'hs_task_priority'),
        due: field(t, 'hs_timestamp'),
        completed: field(t, 'hs_task_completion_date'),
        handoff_id: handoffRecord(t)?.handoff_id ?? null,
        escalated_marks: marks(t, HANDOFF.escalatedMarker),
        measured_marks: marks(t, HANDOFF.measuredMarker),
        contact_id: cid,
        contact_handoff_id: c ? c.properties?.handoff_id ?? null : null,
        contact_minutes_to_first_answer: c ? c.properties?.minutes_to_first_answer ?? null : null,
      };
    });
  return [{ json: { mode: 'read', now: run.now_iso, readback, task_creates: [], task_updates: [], contact_updates: [], summary: `Hand-off watchdog read-back: ${readback.length} tasks` } }];
}

const p = watchHandoffs({ tasks, contactOf, contacts, now: run.now });
return [{ json: { mode: 'watch', now: run.now_iso, test_clock: run.test_clock, ...p, summary: handoffSummaryLine(p, run) } }];
