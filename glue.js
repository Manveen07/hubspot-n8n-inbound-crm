
// ---- n8n glue (deploy.py appends this to route.js inside the "Score and route" Code node) ----
// Reads the form and the HubSpot lookups, calls the pure functions above, and shapes every write.
const body = $('Form submission').first().json.body || {};
const found = ($('Find contact').first().json.results || [])[0];
// oldest company with this domain is the real one; more than one = a duplicate to merge (reported, not hidden)
const companySearch = $('Find company').first().json;
const company = (companySearch.results || [])[0];
const companyMatches = Number(companySearch.total || 0);
const owner = ($('Get owner').first().json.results || [])[0];
const r = route(body, {
  existingContactQueue: found?.properties?.routed_to,
  existingAccountQueue: company?.properties?.account_queue,
  existingLifecycle: found?.properties?.lifecyclestage,
  // feature 7: a rep's reject holds the lead where it sent it (RULES.md check 7)
  rejection: found ? {
    decision: found.properties?.rep_decision,
    reason: found.properties?.rejection_reason,
    recycle_date: found.properties?.recycle_date,
    routed_to: found.properties?.routed_to,
  } : null,
  now: Date.now(),
});

// one id per form submission: the form's own id if it sends one, else a hash of what was submitted
function fnv(s) { let h = 0x811c9dc5; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16); }
const submissionId = String(body.submission_id || '') || fnv(JSON.stringify([r.lead.email, r.lead.source, r.lead.message, r.lead.company]));
const duplicate = found?.properties?.last_submission_id === submissionId;
const ownerId = owner ? String(owner.id) : null;

const props = {
  email: r.lead.email,
  firstname: r.lead.first_name,
  lastname: r.lead.last_name,
  company: r.lead.company,
  jobtitle: r.lead.job_title,
  country: r.lead.country,
  message: r.lead.message,
  routed_to: r.queue,
  lead_score: String(r.score),
  routing_reason: r.reasons.join('; '),
  last_submission_id: submissionId,
  hs_lead_status: r.leadStatus,
  lifecyclestage: r.lifecycle,
  hubspot_owner_id: r.task ? ownerId : null,
};
for (const k of Object.keys(props)) if (props[k] === null || props[k] === '') delete props[k];

// attribution: first touch only when HubSpot has none (read by "Find contact"), last touch on every submission.
// Added after the blank-stripping above on purpose: an empty last_touch_medium clears the old value on a direct visit.
const TOUCH_FIELDS = ['source', 'medium', 'campaign', 'at'].flatMap((f) => [`first_touch_${f}`, `last_touch_${f}`]);
const storedTouch = found ? Object.fromEntries(TOUCH_FIELDS.map((k) => [k, found.properties?.[k] ?? null])) : null;
const touch = attribution(body, found?.properties, Date.now());
Object.assign(props, touch);

const co = companyPlan(r, company);
if (co.action === 'create' && co.properties.account_queue && ownerId) co.properties.hubspot_owner_id = ownerId;

// feature 8 (gap (b) from feature 7): open deals read by association ("Contact deals" + "Deal stages", only for a contact that
// already exists), not the search's num_associated_deals, which HubSpot fills in late. A failed read stops the run: guessing
// "no deals" would open a second deal.
function openDealsOfContact() {
  if (!$('Contact deals').isExecuted) return 0;
  const a = $('Contact deals').first().json;
  if (a.statusCode !== 200) throw new Error(`Contact deals: HubSpot answered ${a.statusCode}`);
  const ids = ((a.body || {}).results || []).map((x) => String(x.toObjectId));
  if (!ids.length) return 0;
  const s = $('Deal stages').first().json;
  if (s.statusCode !== 200 && s.statusCode !== 207) throw new Error(`Deal stages: HubSpot answered ${s.statusCode}`);
  return openDealCount((s.body || {}).results || []);
}
const openDeals = openDealsOfContact();
const deal = dealPlan(r, { duplicate, openDeals });
if (deal && ownerId) deal.hubspot_owner_id = ownerId;

const task = r.task && !duplicate ? {
  hs_timestamp: new Date(Date.now() + r.task.dueHours * 3600e3).toISOString(),
  hs_task_subject: r.task.subject,
  hs_task_body: r.task.body,
  hs_task_status: 'NOT_STARTED',
  hs_task_priority: r.task.priority,
  hs_task_type: 'TODO',
  ...(ownerId ? { hubspot_owner_id: ownerId } : {}),
} : null;

return [{ json: {
  email: r.lead.email, queue: r.queue, score: r.score, reasons: r.reasons, held: r.held, duplicate, submission_id: submissionId,
  properties: props,
  company: co, company_action: co.action, company_matches: companyMatches,
  deal, needs_deal: Boolean(deal), open_deals: openDeals,
  task, needs_task: Boolean(task),
  touch, first_touch_written: 'first_touch_source' in touch, stored_touch: storedTouch,
} }];
