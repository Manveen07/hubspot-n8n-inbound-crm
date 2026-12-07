// ---- n8n glue (deploy.py appends this to coverage.js's rules in the targeting capture workflow's "Capture" node) ----
// Stands in for the outbound tool's webhook: it keeps every targeting event the coverage job posts, once per contact id and
// seat, in this workflow's static data (saved on production calls, so the workflow is active, webhook only). The caller sends
// `x-capture-key`: the SHA-256 of INBOUND_DEMO_WEBHOOK_KEY, which deploy.py pastes over the placeholder below when it pushes
// (the committed export keeps the placeholder, which lets nothing in).
const req = $('Targeting event').first().json;
const CAPTURE_KEY = '__KEY_SHA256__';
const sent = String((req.headers || {})['x-capture-key'] || '');
if (!/^[0-9a-f]{64}$/.test(CAPTURE_KEY) || sent !== CAPTURE_KEY) {
  return [{ json: { status: 401, body: { status: 401, error: 'missing or wrong x-capture-key header' } } }];
}
const data = $getWorkflowStaticData('global');
const r = captureEvents(data.events || [], req.body, Date.now());
if (r.status === 200 && !(req.body && req.body.list === true)) data.events = r.held;
return [{ json: { status: r.status, body: r.body } }];
