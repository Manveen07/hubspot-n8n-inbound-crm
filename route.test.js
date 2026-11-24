// Run: node --test   (from this folder)
// These check that the code does what RULES.md says. They are not an accuracy score:
// that comes from comparing against routed_to_by_hand in leads.csv, which a person fills in (score.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { route, companyPlan, dealPlan, openDealCount, normalizeUtm, attribution, CONFIG } = require("./route.js");
const { readCsv, replay } = require("./replay.js");

const leads = readCsv(path.join(__dirname, "leads.csv"));
const byId = Object.fromEntries(leads.map((l) => [l.id, l]));

test("every sample lead routes to the queue RULES.md predicts", () => {
  const expected = {
    L01: "midmarket_ae", L02: "nurture", L03: "enterprise_ae", L04: "smb_ae", L05: "smb_ae",
    L06: "disqualified", L07: "sdr", L08: "nurture", L09: "enterprise_ae", L10: "midmarket_ae",
    L11: "enterprise_ae", L12: "smb_ae", L13: "sdr", L14: "midmarket_ae", L15: "midmarket_ae",
    L16: "partnerships", L17: "enterprise_ae", L18: "nurture", L19: "enterprise_ae", L20: "disqualified",
  };
  const got = Object.fromEntries(replay(leads).map((r) => [r.id, r.queue]));
  assert.deepEqual(got, expected);
});

test("L13: someone researching for a decision-maker at a small company goes to sdr, not nurture and not an AE", () => {
  const r = route(byId.L13); // Office Manager, 40 staff, contact form, "My boss asked me to find out more."
  assert.equal(r.queue, "sdr");
  assert.match(r.reasons.join(" "), /decision-maker/);
  assert.equal(r.task.dueHours, 24);
  const small = { email: "jo@tinyco.example.com", company: "TinyCo", employees: "8", job_title: "Assistant", source: "content download" };
  for (const message of ["Researching this on behalf of our founder.", "My manager wants pricing info.", "I was asked to find out about CRMs."])
    assert.equal(route({ ...small, message }).queue, "sdr", message);
  // the same phrase is not a buying signal: it never lifts a lead to an AE queue
  assert.equal(route({ ...small, message: "My boss asked me to find out more." }).intent, route({ ...small, message: "" }).intent);
  // with a real buying signal the AE rule still wins; small and low intent with no phrase stays nurture; L08 (student) stays nurture
  assert.equal(route({ ...small, message: "My boss has budget approved." }).queue, "smb_ae");
  assert.equal(route({ ...small, message: "Just browsing." }).queue, "nurture");
  assert.equal(route(byId.L08).queue, "nurture");
});

test("a second person from an owned company goes to the same queue, even with low intent", () => {
  const r = route({ ...byId.L19, source: "webinar", employees: "" }, { existingAccountQueue: "enterprise_ae" });
  assert.equal(r.queue, "enterprise_ae");
  assert.match(r.reasons.join(" "), /company already owned/);
});

test("two gmail users are not the same company", () => {
  const r = route(
    { email: "not.a.real.lead.sam@gmail.com", company: "Sam's Bakery", employees: "6", job_title: "Owner", source: "webinar" },
    { existingAccountQueue: "enterprise_ae" },
  );
  assert.equal(r.queue, "nurture");
});

test("an owned contact who fills a form again keeps their queue", () => {
  const r = route(byId.L12, { existingContactQueue: "midmarket_ae" });
  assert.equal(r.queue, "midmarket_ae");
});

test("lifecycle never moves backwards", () => {
  assert.equal(route(byId.L09, { existingLifecycle: "opportunity" }).lifecycle, null);
  assert.equal(route(byId.L09, { existingLifecycle: "subscriber" }).lifecycle, "marketingqualifiedlead");
  assert.equal(route(byId.L09, {}).lifecycle, "marketingqualifiedlead");
});

test("bad input is rejected, not routed", () => {
  assert.equal(route({ email: "not-an-email", source: "demo form" }).ok, false);
  assert.equal(route({ email: "a@b.com" }).ok, false);
});

test("input is cleaned: case, spaces, domain from email, bad employee counts", () => {
  const r = route({ email: "  Jo@Acme-Co.Example.COM ", source: " Demo Form ", employees: "abc", job_title: "VP Sales" });
  assert.equal(r.lead.email, "jo@acme-co.example.com");
  assert.equal(r.lead.domain, "acme-co.example.com");
  assert.equal(r.lead.employees, null);
  assert.equal(r.queue, "sdr");
});

test("no task for nurture or disqualified; AE tasks due within an hour for enterprise", () => {
  const got = Object.fromEntries(replay(leads).map((r) => [r.id, r]));
  for (const r of Object.values(got)) {
    if (["nurture", "disqualified"].includes(r.queue)) assert.equal(r.task, null, r.id);
    else assert.ok(r.task, r.id);
  }
  assert.equal(got.L09.task.dueHours, 1);
  assert.equal(got.L09.task.priority, "HIGH");
});

test("companies: one per business domain, created once, owner never moved", () => {
  const state = { contacts: {}, companies: {} };
  const first = Object.fromEntries(replay(leads, state).map((r) => [r.id, r]));
  assert.equal(first.L03.company_action, "create");
  assert.equal(first.L19.company_action, "link"); // Lumen Health exists and is complete: just link Grace to it
  assert.equal(state.companies["lumen-health.example.com"].properties.account_queue, "enterprise_ae");
  for (const id of ["L02", "L08", "L20", "L06"]) assert.equal(first[id].company_action ?? "none", "none", id); // gmail, student, junk, competitor
  const created = Object.values(first).filter((r) => r.company_action === "create").length;
  assert.equal(created, Object.keys(state.companies).length);
  const again = replay(leads, state, { duplicates: true });
  assert.equal(again.filter((r) => r.company_action === "create").length, 0);
});

test("an existing company only gets blanks filled", () => {
  const r = route(byId.L10);
  const plan = companyPlan(r, { id: 5, properties: { name: "Kraftwerk GmbH", account_queue: "enterprise_ae", numberofemployees: "" } });
  assert.deepEqual(plan, { action: "update", id: "5", properties: { numberofemployees: "150", country: "DE" } });
});

test("deals: one per AE lead, none for SDR/nurture, none on a replay or for a contact who has one", () => {
  const state = { contacts: {}, companies: {} };
  const first = replay(leads, state);
  for (const r of first) assert.equal(Boolean(r.deal), ["enterprise_ae", "midmarket_ae", "smb_ae"].includes(r.queue), r.id);
  assert.equal(replay(leads, state, { duplicates: true }).filter((r) => r.deal).length, 0);
  assert.equal(dealPlan(route(byId.L09), { openDeals: 1 }), null);
  const d = dealPlan(route(byId.L09), { now: 0 });
  assert.equal(d.amount, "60000");
  assert.equal(d.closedate, new Date(90 * 86400e3).toISOString());
});

// ---- Feature 4: UTM capture, first-touch / last-touch attribution ----
test("UTMs are normalised: case, spaces, aliases, unknown source -> other, no UTM -> direct", () => {
  const n = (utm_source, utm_medium = "", utm_campaign = "", extra = {}) => normalizeUtm({ utm_source, utm_medium, utm_campaign, ...extra });
  assert.deepEqual(n("GOOGLE", " CPC ", " Spring Promo "), { source: "google", medium: "cpc", campaign: "spring_promo" });
  assert.deepEqual(n("LinkedIn ", "Paid Social", "Q1-launch"), { source: "linkedin", medium: "paid_social", campaign: "q1-launch" });
  for (const s of ["adwords", "Google Ads", "google.com"]) assert.equal(n(s).source, "google", s);
  for (const s of ["lnkd.in", "LI", "linkedin.com"]) assert.equal(n(s).source, "linkedin", s);
  for (const s of ["fb", "Facebook", "instagram", "IG", "meta"]) assert.equal(n(s).source, "meta", s);
  assert.equal(n("Bing").source, "bing");
  for (const s of ["newsletter", "Email"]) assert.equal(n(s).source, "email", s);
  assert.equal(n("tiktok-ads").source, "other");
  for (const m of ["ppc", "PAID", "paid search"]) assert.equal(n("google", m).medium, "cpc", m);
  for (const m of ["paidsocial", "paid-social", "Paid_Social"]) assert.equal(n("meta", m).medium, "paid_social", m);
  assert.equal(n("google", "carrier pigeon").medium, "other");
  assert.deepEqual(n(""), { source: "direct", medium: "", campaign: "" });
  assert.deepEqual(normalizeUtm({}), { source: "direct", medium: "", campaign: "" });
  assert.deepEqual(n("  ", " ", ""), { source: "direct", medium: "", campaign: "" });
  // a tagged link that lost its source is not direct traffic
  assert.equal(n("", "cpc", "spring").source, "other");
  // ad click ids with no utm_source
  assert.deepEqual(normalizeUtm({ gclid: "abc123" }), { source: "google", medium: "cpc", campaign: "" });
  assert.equal(normalizeUtm({ fbclid: "xyz" }).source, "meta");
});

test("google first, LinkedIn later: utm_source=google, then 3 days later 'LinkedIn ' -> first google, last linkedin", () => {
  const day0 = Date.UTC(2026, 10, 20, 9, 0, 0);
  const day3 = day0 + 3 * 86400e3;
  const stored = {};
  Object.assign(stored, attribution({ utm_source: "google" }, stored, day0));
  Object.assign(stored, attribution({ utm_source: "LinkedIn " }, stored, day3));
  assert.equal(stored.first_touch_source, "google");
  assert.equal(stored.first_touch_at, new Date(day0).toISOString());
  assert.equal(stored.last_touch_source, "linkedin");
  assert.equal(stored.last_touch_at, new Date(day3).toISOString());
});

test("first touch is written only when the contact has none; last touch on every submission", () => {
  const now = Date.UTC(2026, 10, 23);
  const fresh = attribution({ utm_source: "bing", utm_medium: "cpc", utm_campaign: "brand" }, undefined, now);
  assert.equal(fresh.first_touch_source, "bing");
  assert.equal(fresh.last_touch_source, "bing");
  const repeat = attribution({}, { first_touch_source: "google", last_touch_source: "google", last_touch_medium: "cpc" }, now);
  assert.equal("first_touch_source" in repeat, false);
  assert.equal("first_touch_at" in repeat, false);
  // a later direct visit clears last-touch medium and campaign instead of leaving the old ones behind
  assert.deepEqual(repeat, { last_touch_source: "direct", last_touch_medium: "", last_touch_campaign: "", last_touch_at: new Date(now).toISOString() });
  // a blank stored value (contact made before feature 4) counts as no first touch
  assert.equal(attribution({ utm_source: "fb" }, { first_touch_source: "" }, now).first_touch_source, "meta");
});

test("replaying leads.csv with new UTMs never moves first touch; last touch follows the newest form", () => {
  assert.ok("utm_source" in leads[0] && "utm_medium" in leads[0] && "utm_campaign" in leads[0], "leads.csv has UTM columns");
  const state = { contacts: {}, companies: {} };
  const first = Object.fromEntries(replay(leads, state).map((r) => [r.id, r]));
  const sources = new Set(Object.values(first).map((r) => r.touch.last_touch_source));
  for (const s of ["direct", "other", "google", "linkedin"]) assert.ok(sources.has(s), `leads.csv covers source ${s}`);
  const again = leads.map((l) => ({ ...l, utm_source: "LinkedIn ", utm_medium: "Paid Social", utm_campaign: "Retarget Q1" }));
  replay(again, state, { duplicates: true });
  for (const l of leads) {
    const c = state.contacts[l.email.trim().toLowerCase()];
    assert.equal(c.touch.first_touch_source, first[l.id].touch.first_touch_source, l.id);
    assert.equal(c.touch.last_touch_source, "linkedin", l.id);
    assert.equal(c.touch.last_touch_campaign, "retarget_q1", l.id);
  }
});

test("the n8n Code node holds the same route.js + glue.js as this folder", () => {
  const wf = path.join(__dirname, "workflow.json");
  assert.ok(fs.existsSync(wf), "run python3 deploy.py");
  const node = JSON.parse(fs.readFileSync(wf, "utf8")).nodes.find((n) => n.name === "Score and route");
  const src = fs.readFileSync(path.join(__dirname, "route.js"), "utf8").split("\nif (typeof module")[0] + "\n" + fs.readFileSync(path.join(__dirname, "glue.js"), "utf8");
  // git on the Windows drive may check files out with CRLF; deploy.py reads them as LF
  assert.equal(node.parameters.jsCode, src.replace(/\r\n/g, "\n"), "live workflow is out of date: run python3 deploy.py");
});

// ---- Feature 7: routing respects a rep's rejection. RULES.md check 7. ----
test("a rejected lead who fills a high-intent form stays where the rejection put it: no AE queue, no task, no deal", () => {
  const now = Date.UTC(2026, 10, 24, 12);
  const hot = { ...byId.L05, source: "demo form", message: "Ready to buy, budget approved, need a call this week." };
  const rej = (reason, routed_to, recycle_date = "") => ({ existingContactQueue: routed_to, existingAccountQueue: "smb_ae", now, rejection: { decision: "reject", reason, routed_to, recycle_date } });
  for (const [reason, queue, date] of [["no_budget", "nurture", "2027-05-22"], ["too_small", "nurture", "2027-05-22"], ["not_the_buyer", "sdr"], ["spam_or_competitor", "disqualified"]]) {
    const r = route(hot, rej(reason, queue, date));
    assert.equal(r.queue, queue, reason);
    assert.equal(r.held, true, reason);
    assert.equal(r.task, null, reason);
    assert.equal(r.leadStatus, null, `${reason}: lead status left as the rejection set it`);
    assert.equal(r.lifecycle, null, `${reason}: lifecycle unchanged`);
    assert.equal(dealPlan(r, { now }), null, reason);
    assert.match(r.reasons.join("; "), new RegExp(`rejected by a rep \\(${reason}\\)`), reason);
  }
  // bad_timing with no buying signal in the message (a demo form alone is not enough): held
  const calm = route({ ...byId.L05, source: "demo form", message: "Can we see the product?" }, rej("bad_timing", "nurture", "2027-02-21"));
  assert.deepEqual([calm.queue, calm.held], ["nurture", true]);
});

test("bad_timing + a buying signal lifts the hold; so does a recycle date that has come, or a lead that has moved on", () => {
  const now = Date.UTC(2026, 10, 24, 12);
  const hot = { ...byId.L05, source: "demo form", message: "Our timing changed: need a call this week." };
  const ctx = (rejection) => ({ existingContactQueue: rejection.routed_to, existingAccountQueue: "smb_ae", now, rejection: { decision: "reject", ...rejection } });
  const lifted = route(hot, ctx({ reason: "bad_timing", routed_to: "nurture", recycle_date: "2027-02-21" }));
  assert.deepEqual([lifted.queue, lifted.held], ["smb_ae", false]);
  assert.match(lifted.reasons.join("; "), /bad_timing rejection lifted: buying signal/);
  assert.ok(lifted.task);
  // the recycle date has come (today counts): routed like anyone else
  assert.equal(route(hot, ctx({ reason: "no_budget", routed_to: "nurture", recycle_date: "2026-11-24" })).held, false);
  // recycled to sdr by the hygiene job, or sent back to an AE: the rejection no longer holds it in nurture
  assert.equal(route(hot, ctx({ reason: "no_budget", routed_to: "sdr", recycle_date: "" })).held, false);
  // accepted later, duplicate reason, or never decided: no hold
  assert.equal(route(hot, { now, rejection: { decision: "accept", routed_to: "smb_ae" } }).held, false);
  assert.equal(route(hot, { now, rejection: { decision: "reject", reason: "duplicate", routed_to: "smb_ae" } }).held, false);
  assert.equal(route(hot, { now }).held, false);
  // junk still disqualifies first, whatever the rejection
  assert.equal(route({ ...hot, first_name: "asdf" }, ctx({ reason: "bad_timing", routed_to: "nurture", recycle_date: "2027-02-21" })).queue, "disqualified");
  // HubSpot may return the date as midnight epoch ms
  assert.equal(route(hot, ctx({ reason: "no_budget", routed_to: "nurture", recycle_date: String(Date.UTC(2027, 4, 22)) })).held, true);
});

// feature 8, gap (b) from feature 7: whether a lifted lead got a new deal depended on num_associated_deals, which HubSpot fills
// in late. Rule now: an AE-queue lead opens a deal only if it has no OPEN deal, counted from the deals read by association.
test("a lifted bad_timing lead back in an AE queue gets a new deal only if it has no open deal (association read, not a count)", () => {
  const now = Date.UTC(2026, 10, 24, 12);
  const hot = { ...byId.L05, source: "demo form", message: "Our timing changed: need a call this week." };
  const lifted = route(hot, { existingContactQueue: "nurture", existingAccountQueue: "smb_ae", now, rejection: { decision: "reject", reason: "bad_timing", routed_to: "nurture", recycle_date: "2027-02-21" } });
  assert.equal(lifted.queue, "smb_ae");
  const stage = (s) => ({ id: s, properties: { dealstage: s } });
  assert.equal(openDealCount([stage("closedlost")]), 0);
  assert.equal(openDealCount([stage("closedlost"), stage("appointmentscheduled")]), 1);
  assert.equal(openDealCount([stage("closedwon")]), 0, "a won deal is not open: a customer's new demo request opens a new deal");
  assert.equal(openDealCount([]), 0);
  // the old deal was closed lost by the reject: a new deal, every time
  assert.ok(dealPlan(lifted, { openDeals: openDealCount([stage("closedlost")]), now }));
  // an open deal already there: none
  assert.equal(dealPlan(lifted, { openDeals: openDealCount([stage("closedlost"), stage("qualifiedtobuy")]), now }), null);
  // the old search count is no longer an input: a stale count of 1 changes nothing
  assert.ok(dealPlan(lifted, { contactDeals: 1, openDeals: 0, now }));
});

test("route.js rejection holds agree with decision.js: each reason holds the lead in the queue the reject sent it to", () => {
  const { DECISION } = require("./decision.js");
  for (const [reason, queue] of Object.entries(CONFIG.rejectionHolds)) assert.equal(DECISION.reasons[reason].queue, queue, reason);
  const unheld = Object.keys(DECISION.reasons).filter((r) => !(r in CONFIG.rejectionHolds));
  assert.deepEqual(unheld, ["duplicate"]);
});
