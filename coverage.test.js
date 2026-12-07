// Run: node --test
// Feature 11, account coverage: rules in coverage.js, seats in seats.json, plain words in docs/specs/2026-12-05-account-coverage-design.md.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  COVERAGE, SEATS, seatsOf, isVerified, emailState, seatStatus, accountCoverage, orgChart, cleanReportsTo,
} = require("./coverage.js");

const NOW = Date.UTC(2026, 11, 7, 4, 0, 0);
const DAY = 864e5;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const ct = (id, email, title, extra = {}) => ({ id, properties: { email, firstname: email.split("@")[0], lastname: "", jobtitle: title, ...extra } });
const co = (staff, extra = {}) => ({ id: "1", properties: { domain: "acme.coverage.example.com", numberofemployees: staff === null ? "" : String(staff), ...extra } });
const seatOf = (title, staff = 500, extra = {}) => seatsOf(ct("1", "a@acme.coverage.example.com", title, extra), co(staff)).seats;

test("config: the plan's values, and seats.json's three seats with their buying roles", () => {
  assert.deepEqual(
    [COVERAGE.targetField, COVERAGE.verifiedDays, COVERAGE.maxCreates, COVERAGE.maxRechecks, COVERAGE.smallCompany, COVERAGE.statusOrder, COVERAGE.seatSources, COVERAGE.targets, COVERAGE.jobPrefix],
    ["abm_target", 90, 20, 50, 200, ["filled", "unverified", "requested", "left", "gap"], ["title_rule", "enrichment", "rep"], ["abm", "sequence", "signals"], "Set by the coverage job: "],
  );
  assert.deepEqual(COVERAGE.emailStatuses, ["valid", "invalid", "catch_all", "unknown"]);
  assert.deepEqual(SEATS.map((s) => [s.id, s.role]), [["economic_buyer", "BUDGET_HOLDER"], ["operational_owner", "DECISION_MAKER"], ["compliance_owner", "LEGAL_AND_COMPLIANCE"]]);
  for (const s of SEATS) assert.ok(s.label && s.rule && s.match.length, s.id);
});

test("seat rule: every row of the spec's seat table", () => {
  for (const t of ["VP Finance", "Chief Financial Officer"]) assert.deepEqual(seatOf(t), ["economic_buyer"], t);
  assert.deepEqual(seatOf("Founder", 60), ["economic_buyer"], "founder under 200 staff");
  assert.deepEqual(seatOf("CEO", 199), ["economic_buyer"]);
  assert.deepEqual(seatOf("Founder", 200), [], "200 staff is not under 200");
  assert.deepEqual(seatOf("Founder", 1200), []);
  assert.deepEqual(seatOf("Founder", null), [], "unknown staff count: no guess");
  for (const t of ["Chief Revenue Officer", "VP of Sales", "Vice President, Revenue Operations", "COO"]) assert.deepEqual(seatOf(t), ["operational_owner"], t);
  for (const t of ["General Counsel", "Head of Legal"]) assert.deepEqual(seatOf(t), ["compliance_owner"], t);
  for (const t of ["CTO", "Head of Sales", "Account Executive", "", "asdf"]) assert.deepEqual(seatOf(t), [], JSON.stringify(t));
  assert.match(seatsOf(ct("1", "a@x.example.com", "VP Finance"), co(500)).why, /economic_buyer: BUDGET_HOLDER \(title rule\)/);
});

test("seat rule: a stored buying role (any source) beats the title, and one person may hold two seats", () => {
  assert.deepEqual(seatOf("Sales Manager", 500, { hs_buying_role: "DECISION_MAKER", buying_role_source: "rep" }), ["operational_owner"]);
  assert.deepEqual(seatOf("VP of Sales", 500, { hs_buying_role: "INFLUENCER", buying_role_source: "title_rule" }), [], "the stored role moved the seat");
  assert.deepEqual(seatOf("Founder", 60, { hs_buying_role: "BLOCKER", buying_role_source: "rep" }), [], "a rep's relabel of a founder moves the seat too");
  assert.deepEqual(seatOf("Chief Financial Officer", 500, { hs_buying_role: "BUDGET_HOLDER;LEGAL_AND_COMPLIANCE" }), ["compliance_owner", "economic_buyer"]);
  assert.deepEqual(seatOf("Founder", 60, { hs_buying_role: "BUDGET_HOLDER;DECISION_MAKER" }), ["economic_buyer"], "a created founder's union role");
  assert.match(seatsOf(ct("1", "a@x.example.com", "Sales Manager", { hs_buying_role: "DECISION_MAKER" }), co(500)).why, /\(stored role\)/);
});

test("seat rule: a rep's seat is kept as it is", () => {
  const r = seatsOf(ct("1", "a@x.example.com", "VP of Sales", { committee_seat: "compliance_owner;economic_buyer", committee_seat_source: "rep" }), co(500));
  assert.deepEqual(r.seats, ["compliance_owner", "economic_buyer"]);
  assert.match(r.why, /rep/);
  assert.deepEqual(seatOf("VP of Sales", 500, { committee_seat: "", committee_seat_source: "rep" }), [], "a rep may say no seat");
});

test("verified email: valid and checked within 90 days; 89 vs 91 days; catch-all, invalid, unknown are not", () => {
  const e = (status, days) => ct("1", "a@x.example.com", "VP", { email_status: status, email_checked_at: days === null ? "" : ago(days) });
  assert.equal(isVerified(e("valid", 89), NOW), true);
  assert.equal(isVerified(e("valid", 90), NOW), true);
  assert.equal(isVerified(e("valid", 91), NOW), false);
  assert.equal(isVerified(e("valid", null), NOW), false, "never checked");
  assert.equal(isVerified(e("catch_all", 1), NOW), false);
  assert.deepEqual(
    [e("valid", 89), e("valid", 91), e("valid", null), e("catch_all", 1), e("invalid", 1), e("", null), e("unknown", 1)].map((x) => emailState(x, NOW)),
    ["verified", "stale", "stale", "catch_all", "invalid", "unknown", "unknown"],
  );
  assert.equal(isVerified(ct("1", "a@x.example.com", "VP", { email_status: "valid", email_checked_at: String(NOW - 10 * DAY) }), NOW), true, "epoch ms works too");
});

test("seat status: filled > unverified > requested > left > gap", () => {
  const ok = ct("1", "a@x.example.com", "VP", { email_status: "valid", email_checked_at: ago(1) });
  const ca = ct("2", "b@x.example.com", "VP", { email_status: "catch_all", email_checked_at: ago(1) });
  assert.equal(seatStatus([ok, ca], { requested: true, left: true, now: NOW }), "filled", "one filled, one unverified = filled");
  assert.equal(seatStatus([ca], { requested: true, left: true, now: NOW }), "unverified");
  assert.equal(seatStatus([], { requested: true, left: true, now: NOW }), "requested");
  assert.equal(seatStatus([], { requested: false, left: true, now: NOW }), "left");
  assert.equal(seatStatus([], { now: NOW }), "gap");
});

test("account coverage: each seat's status, holders and people who left; non-demo contacts are not read", () => {
  const company = co(500, { coverage_requested: "operational_owner" });
  const contacts = [
    ct("1", "cfo@acme.coverage.example.com", "Chief Financial Officer", { email_status: "valid", email_checked_at: ago(5) }),
    ct("2", "fin@acme.coverage.example.com", "VP Finance", { email_status: "catch_all", email_checked_at: ago(5) }),
    ct("3", "gc@acme.coverage.example.com", "General Counsel", { job_change: "left", former_seat: "compliance_owner" }),
    ct("4", "vp@realmail-planted.com", "VP of Sales", { email_status: "valid", email_checked_at: ago(5) }),
  ];
  const a = accountCoverage(company, contacts, NOW);
  assert.deepEqual(a.seats, {
    economic_buyer: { status: "filled", holders: ["1", "2"], left: [] },
    operational_owner: { status: "requested", holders: [], left: [] },
    compliance_owner: { status: "left", holders: [], left: ["3"] },
  });
});

// ---- reporting lines ----
const at = (id, email, company_id, reports_to_email) => ({ ...ct(id, email, "Manager", { reports_to_email }), company_id });
function team() {
  return [
    at("1", "boss@acme.coverage.example.com", "1", ""),
    at("2", "a@acme.coverage.example.com", "1", "boss@acme.coverage.example.com"),
    at("3", "b@acme.coverage.example.com", "1", "elsewhere@other.coverage.example.com"), // manager at another company
    at("4", "c@acme.coverage.example.com", "1", "nobody@acme.coverage.example.com"), // manager not a contact
    at("5", "e@acme.coverage.example.com", "1", "f@acme.coverage.example.com"), // 2-person loop
    at("6", "f@acme.coverage.example.com", "1", "E@acme.coverage.example.com"),
    at("7", "g@acme.coverage.example.com", "1", "h@acme.coverage.example.com"), // 3-person loop
    at("8", "h@acme.coverage.example.com", "1", "i@acme.coverage.example.com"),
    at("9", "i@acme.coverage.example.com", "1", "g@acme.coverage.example.com"),
    at("10", "self@acme.coverage.example.com", "1", "self@acme.coverage.example.com"), // reports to themselves
    at("11", "elsewhere@other.coverage.example.com", "2", ""),
  ];
}

test("reporting lines: a manager is kept only when a contact at the same company; else cleared", () => {
  const all = team();
  const byEmail = Object.fromEntries(all.map((c) => [c.properties.email.toLowerCase(), c]));
  const clean = (id) => cleanReportsTo(all.find((c) => c.id === id), byEmail);
  assert.equal(clean("2"), "boss@acme.coverage.example.com");
  assert.equal(clean("3"), "", "a manager at another company");
  assert.equal(clean("4"), "", "a manager who is not a contact");
  assert.equal(clean("6"), "e@acme.coverage.example.com", "case does not matter");
  assert.equal(clean("10"), "", "nobody reports to themselves");
  assert.equal(clean("1"), "");
});

test("org chart: unknown managers counted, each loop broken once and counted, the chart is finite", () => {
  const all = team();
  const chart = orgChart(all.filter((c) => c.company_id === "1"), all);
  assert.equal(chart.manager_unknown, 2, "the other-company manager and the non-contact");
  assert.equal(chart.loops_broken, 3, "the 2-loop, the 3-loop and the self-report");
  const up = Object.fromEntries(chart.edges.map((e) => [e.from, e.to]));
  assert.equal(up["a@acme.coverage.example.com"], "boss@acme.coverage.example.com");
  assert.equal(chart.edges.length, 1 + 1 + 2, "a->boss, one edge left of the 2-loop, two of the 3-loop");
  for (const c of all.filter((x) => x.company_id === "1")) {
    let e = c.properties.email.toLowerCase();
    let steps = 0;
    while (up[e] && steps <= all.length) (e = up[e]), (steps += 1);
    assert.ok(steps <= all.length, `walk from ${c.id} ends`);
  }
  assert.ok(chart.roots.includes("boss@acme.coverage.example.com") && chart.roots.includes("self@acme.coverage.example.com"));
  assert.equal(chart.roots.length, 10 - chart.edges.length);
  assert.deepEqual(orgChart([], []), { roots: [], edges: [], manager_unknown: 0, loops_broken: 0 });
});
