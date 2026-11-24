// Live replay: posts all 20 made-up leads to the published webhook, then posts them all again (5 with new UTMs, a second
// visit from another channel), then a third time with pass 2's payloads so "Find contact" reads back what HubSpot stored.
// Pass = live results equal the offline replay (queues, scores, companies, deals, tasks), passes 2 and 3 create nothing,
// first touch in HubSpot never moves after pass 1, and last touch equals pass 2's normalised UTMs.
// Run: node replay_live.js     (writes replay-live-<date>.json; the webhook URL comes from .env (env.js), never printed)
const fs = require("node:fs");
const path = require("node:path");
const { readCsv, replay } = require("./replay.js");
const { normalizeUtm } = require("./route.js");

// pass 2: these leads come back from another channel (messy on purpose); everyone else re-sends the same UTMs
const PASS2_UTM = {
  L01: { utm_source: "LinkedIn ", utm_medium: "Paid Social", utm_campaign: "Retarget Q1" },
  L05: { utm_source: "fb", utm_medium: "paidsocial", utm_campaign: "Lookalike Nov" },
  L09: { utm_source: "", utm_medium: "", utm_campaign: "" }, // came back direct: last-touch medium/campaign must clear
  L12: { utm_source: "Bing", utm_medium: "PPC", utm_campaign: "brand" },
  L14: { utm_source: "tiktok", utm_medium: "", utm_campaign: "" }, // unknown source -> other
};

const { loadEnv } = require("./env.js");
const env = loadEnv(); // .env path: env.js
const HOOK = env.N8N_URL.replace(/\/$/, "") + "/webhook/inbound-lead-demo";
// the webhooks need the shared key (README, "Webhook key"): INBOUND_DEMO_WEBHOOK_KEY from .env (env.js), sent as x-demo-key, never printed
const KEY = env.INBOUND_DEMO_WEBHOOK_KEY;

async function post(lead, key = KEY, hook = HOOK) {
  const headers = { "content-type": "application/json", ...(key === null ? {} : { "x-demo-key": key }) };
  const res = await fetch(hook, { method: "POST", headers, body: JSON.stringify(lead) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
  return { status: res.status, ...body };
}

(async () => {
  const leads = readCsv(path.join(__dirname, "leads.csv")).map(({ routed_to_by_hand, ...l }) => l);
  const state = { contacts: {}, companies: {} };
  const offline = Object.fromEntries(replay(leads, state).map((r) => [r.id, r]));
  const pass2 = leads.map((l) => ({ ...l, ...PASS2_UTM[l.id] }));
  const first = [], second = [], third = [];
  for (const l of leads) first.push({ id: l.id, ...(await post(l)) });
  for (const l of pass2) second.push({ id: l.id, ...(await post(l)) });
  for (const l of pass2) third.push({ id: l.id, ...(await post(l)) });

  const count = (rows, f) => rows.filter(f).length;
  const mismatches = first.filter((r) => r.queue !== offline[r.id].queue || r.score !== offline[r.id].score || r.company_action !== offline[r.id].company_action);
  const errors = [...first, ...second, ...third].filter((r) => r.status !== 200);
  const ids1 = new Set(first.map((r) => r.contact_id));
  const want = {
    companies: Object.keys(state.companies).length,
    deals: count(Object.values(offline), (r) => r.deal),
    tasks: count(Object.values(offline), (r) => r.task_created),
  };
  const got = {
    companies: new Set(first.filter((r) => r.company_id).map((r) => r.company_id)).size,
    deals: count(first, (r) => r.deal_id),
    tasks: count(first, (r) => r.task_id),
  };
  const bad = await post({ email: "not-an-email" });
  // no key, or a wrong one: 401, and the lead is not written (a dry-run decision on its email answers 404: no such contact)
  const NOKEY = { ...leads[0], email: "sam@smoketest-demo.example.com", domain: "smoketest-demo.example.com", company: "Smoke Test" };
  const noKey = await post(NOKEY, null);
  const wrongKey = await post(NOKEY, "wrong-key-0000000000000000000000000000");
  const notMade = await post({ email: NOKEY.email, decision: "accept", dry_run: true }, KEY, HOOK.replace("inbound-lead-demo", "inbound-rep-decision"));

  // attribution, read back from HubSpot: pass 2's stored_touch = state after pass 1, pass 3's = state after pass 2
  const v = (x) => x ?? "";
  const touchOf = (stored, t) => ["source", "medium", "campaign"].map((f) => v(stored?.[`${t}_touch_${f}`])).join("|");
  const utmOf = (u) => [u.source, u.medium, u.campaign].join("|");
  const s2 = Object.fromEntries(second.map((r) => [r.id, r.stored_touch]));
  const s3 = Object.fromEntries(third.map((r) => [r.id, r.stored_touch]));
  const touchAfterPass1 = leads.filter((l) => {
    const want = utmOf(normalizeUtm(l));
    return !s2[l.id] || touchOf(s2[l.id], "first") !== want || touchOf(s2[l.id], "last") !== want || !s2[l.id].first_touch_at;
  }).map((l) => l.id);
  const firstMoved = leads.filter((l) => !s3[l.id] || touchOf(s3[l.id], "first") !== touchOf(s2[l.id], "first") || v(s3[l.id].first_touch_at) !== v(s2[l.id]?.first_touch_at)).map((l) => l.id);
  const lastWrong = pass2.filter((l) => !s3[l.id] || touchOf(s3[l.id], "last") !== utmOf(normalizeUtm(l)) || !(v(s3[l.id].last_touch_at) > v(s3[l.id].first_touch_at))).map((l) => l.id);
  const changed = Object.keys(PASS2_UTM).length;

  const checks = {
    "all 60 posts answered 200": errors.length === 0,
    "live queue, score, company action = offline for 20/20": mismatches.length === 0,
    [`pass 1: 20 contacts, ${want.companies} companies, ${want.deals} deals, ${want.tasks} tasks`]: ids1.size === 20 && JSON.stringify(got) === JSON.stringify(want),
    "pass 2: 0 new contacts": second.every((r) => ids1.has(r.contact_id)),
    "pass 2: 0 companies, 0 deals, 0 tasks created": second.every((r) => r.company_action !== "create" && !r.deal_id && !r.task_id),
    "pass 2: 20/20 flagged duplicate": second.every((r) => r.duplicate),
    // HubSpot auto-creates a company per new email domain; the workflow must link to one, never leave two
    "pass 2: exactly 1 company per business domain": second.filter((r) => offline[r.id].company_action && offline[r.id].company_action !== "none").every((r) => r.company_matches === 1),
    "bad input gets 400": bad.status === 400,
    "no x-demo-key -> 401, wrong key -> 401, and that lead was not written (decision read-back: 404)": noKey.status === 401 && wrongKey.status === 401 && notMade.status === 404,
    "pass 3: 0 new contacts, nothing created, 20/20 duplicate": third.every((r) => ids1.has(r.contact_id) && r.company_action !== "create" && !r.deal_id && !r.task_id && r.duplicate),
    "attribution: first + last touch in HubSpot after pass 1 = offline for 20/20": touchAfterPass1.length === 0,
    "attribution: pass 2 sent no first-touch write for 20/20": second.every((r) => r.first_touch_written === false),
    "attribution: first touch in HubSpot unchanged after pass 2 for 20/20": firstMoved.length === 0,
    [`attribution: last touch in HubSpot = pass 2's normalised UTMs for 20/20 (${changed} changed channel)`]: lastWrong.length === 0,
  };
  // companies HubSpot made on its own for leads we chose not to give one (competitor, student, junk)
  const autoMade = second.filter((r) => offline[r.id].company_action === "none" && r.company_matches > 0).map((r) => r.id);
  const out = { auto_made_companies: autoMade, ran_at: new Date().toISOString(), checks, want, got, mismatches, attribution_misses: { touchAfterPass1, firstMoved, lastWrong }, errors: errors.slice(0, 5), first, second, third };
  fs.writeFileSync(path.join(__dirname, `replay-live-${out.ran_at.slice(0, 10)}.json`), JSON.stringify(out, null, 1));
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  console.log(`info  HubSpot auto-made a company for: ${autoMade.join(", ") || "none"}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
})();
