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

// ---- the nightly plan (Task 4) on a small world: 4 target accounts, 1 owned non-target, 1 real company, a fixture provider ----
const { planCoverage, newContactProps, coverageSummary, coverageSettings } = require("./coverage.js");
const { coverageProvider, cvParseCsv } = require("./coverage_provider.js");

const D = (s) => `${s}.coverage.example.com`;
const FIXTURE = [
  "person,domain,email,firstname,lastname,jobtitle,email_status,reports_to_email,from,until",
  `p1,${D("alder")},fern@${D("alder")},Fern,Okafor,Founder,valid,board@${D("alder")},,`,
  `p2,${D("alder")},sol@${D("alder")},Sol,Varga,VP of Sales,valid,fern@${D("alder")},,`,
  `p3,${D("alder")},gale@${D("alder")},Gale,Ibsen,General Counsel,invalid,fern@${D("alder")},,`,
  `p4,${D("alder")},hale@${D("alder")},Hale,Moreau,Deputy General Counsel,catch_all,fern@${D("alder")},,`,
  `p5,${D("alder")},lux@${D("alder")},Lux,Tanaka,Head of Legal,valid,fern@${D("alder")},,`,
  `p6,${D("birch")},rook@${D("birch")},Rook,Adeyemi,VP of Sales,valid,,,`,
  `p7,${D("birch")},wren@${D("birch")},Wren,Castillo,Vice President Sales,catch_all,,,`,
  `p8,${D("birch")},ivy@${D("birch")},Ivy,Nakamura,General Counsel,valid,cfo@${D("birch")},,`,
  `p13,${D("birch")},cfo@${D("birch")},Bo,Lind,Chief Financial Officer,valid,,,`,
  `p9,${D("cedar")},mara@${D("cedar")},Mara,Lindqvist,Chief Revenue Officer,valid,,,2027-01-06T00:00:00Z`,
  `p9,${D("dogwood")},mara@${D("dogwood")},Mara,Lindqvist,Chief Revenue Officer,valid,,2027-01-06T00:00:00Z,`,
  `p10,${D("cedar")},otto@${D("cedar")},Otto,Reyes,VP Revenue Operations,valid,,,`,
  `p14,${D("cedar")},cfo@${D("cedar")},Cy,Park,Chief Financial Officer,valid,gc@${D("cedar")},,`,
  `p15,${D("cedar")},gc@${D("cedar")},Gil,Roth,General Counsel,valid,cfo@${D("cedar")},,`,
  `p11,${D("dogwood")},quin@realmail-planted.com,Quin,Abara,VP Finance,valid,,,`,
  `p12,${D("dogwood")},nell@${D("dogwood")},Nell,Sorensen,Chief Financial Officer,valid,,2026-12-17T00:00:00Z,`,
  `p16,${D("dogwood")},gc@${D("dogwood")},Dee,Holm,"General Counsel, Privacy",valid,,,`,
].join("\n");
const provider = coverageProvider(FIXTURE);
const LATER = NOW + 91 * DAY;

function coverageWorld() {
  const company = (id, slug, staff, extra = {}) => ({ id, properties: { domain: slug.includes(".") ? slug : D(slug), name: slug, numberofemployees: String(staff), abm_target: "true", ...extra } });
  const fresh = { email_status: "valid", email_checked_at: ago(20) }; // checked, but not inside the report's 7 days
  return {
    companies: [
      company("21", "alder", 60, { account_queue: "enterprise_ae" }),
      company("22", "birch", 500, { account_queue: "smb_ae", coverage_requested: "compliance_owner" }),
      company("23", "cedar", 300),
      company("24", "dogwood", 150, { account_queue: "midmarket_ae" }),
      company("25", "elm", 80, { abm_target: "false", account_queue: "smb_ae" }),
      company("26", "realco-planted.com", 900, { account_queue: "enterprise_ae" }),
    ],
    contacts: [
      ct("2101", `fern@${D("alder")}`, "Founder", { ...fresh, reports_to_email: `board@${D("alder")}` }),
      ct("2102", `sol@${D("alder")}`, "VP of Sales", { email_status: "valid", email_checked_at: ago(100) }),
      ct("2103", "someone@realmail-planted.com", "VP Finance", fresh),
      ct("2104", `pip@${D("alder")}`, "Sales Manager"),
      ct("2201", `cfo@${D("birch")}`, "Chief Financial Officer", { ...fresh, reports_to_email: `fern@${D("alder")}` }),
      ct("2301", `mara@${D("cedar")}`, "Chief Revenue Officer", fresh),
      ct("2302", `cfo@${D("cedar")}`, "Chief Financial Officer", { ...fresh, reports_to_email: `gc@${D("cedar")}` }),
      ct("2303", `gc@${D("cedar")}`, "General Counsel", { ...fresh, reports_to_email: `cfo@${D("cedar")}` }),
      ct("2401", `gc@${D("dogwood")}`, "General Counsel, Privacy", fresh),
      ct("2501", `rook@${D("birch")}`, "VP of Sales", fresh), // already a contact (at elm): never created again
      ct("2601", "buyer@realco-planted.com", "Chief Financial Officer", fresh),
    ],
    companyContacts: { 21: ["2101", "2102", "2103", "2104"], 22: ["2201"], 23: ["2301", "2302", "2303"], 24: ["2401"], 25: ["2501"], 26: ["2601"] },
    captured: [],
  };
}
// what HubSpot and the capture hold after a run's writes
let nextId = 9000;
function applyCoverage(w, p) {
  for (const c of p.creates) {
    const id = String(nextId++);
    w.contacts.push({ id, properties: { ...c.properties, ...(c.targeting || {}), createdate: c.properties.email_checked_at } });
    w.companyContacts[c.company_id].push(id);
    for (const e of c.events) w.captured.push({ contact_id: id, seat: e.seat });
  }
  const upd = Object.fromEntries(p.updates.map((u) => [u.id, u]));
  w.contacts = w.contacts.map((x) => (upd[x.id] ? { ...x, properties: { ...x.properties, ...upd[x.id].properties, ...(upd[x.id].targeting || {}) } } : x));
  for (const u of p.updates) for (const e of u.events) w.captured.push({ contact_id: u.id, seat: e.seat });
  for (const l of p.links || []) w.companyContacts[l.company_id].push(l.contact_id);
  const cu = Object.fromEntries(p.company_updates.map((u) => [u.id, u.properties]));
  w.companies = w.companies.map((x) => (cu[x.id] ? { ...x, properties: { ...x.properties, ...cu[x.id] } } : x));
  return w;
}
const plan = (w, now = NOW, extra = {}) => planCoverage({ ...w, provider, now, ...extra });
const statuses = (p) => Object.fromEntries(p.accounts.map((a) => [a.domain.split(".")[0], Object.values(a.seats).map((s) => s.status).join(",")]));

test("provider fixture: people at a domain on a date, the verifier, and where a person works now", () => {
  assert.deepEqual(cvParseCsv('a,b\n1,"x, y"\n\n2,"say ""hi"""\r\n'), [{ a: "1", b: "x, y" }, { a: "2", b: 'say "hi"' }]);
  assert.deepEqual(provider.findPeople(D("dogwood"), NOW).map((p) => p.email), ["quin@realmail-planted.com", `gc@${D("dogwood")}`], "the new hire and the mover are not there yet");
  assert.deepEqual(provider.findPeople(D("dogwood"), LATER).map((p) => p.email), [`mara@${D("dogwood")}`, "quin@realmail-planted.com", `nell@${D("dogwood")}`, `gc@${D("dogwood")}`]);
  assert.deepEqual(provider.verifyEmail(`HALE@${D("alder")}`, NOW), { status: "catch_all", checked_at: new Date(NOW).toISOString() });
  assert.equal(provider.verifyEmail("nobody@x.example.com", NOW).status, "unknown");
  assert.deepEqual(provider.currentCompany(`mara@${D("cedar")}`, NOW), { domain: D("cedar"), email: `mara@${D("cedar")}` });
  assert.deepEqual(provider.currentCompany(`mara@${D("cedar")}`, LATER), { domain: D("dogwood"), email: `mara@${D("dogwood")}` });
  assert.equal(provider.currentCompany("nobody@x.example.com", NOW), null, "unknown to the provider: no verdict");
});

test("run 1: requested seats fill first, first valid person wins, else the best other one as unverified, no duplicate contact", () => {
  const p = plan(coverageWorld());
  assert.deepEqual(p.creates.map((c) => [c.email, c.company_id]), [[`ivy@${D("birch")}`, "22"], [`lux@${D("alder")}`, "21"], [`wren@${D("birch")}`, "22"]]);
  const lux = p.creates[1];
  assert.deepEqual([lux.properties.committee_seat, lux.properties.email_status, lux.properties.hs_buying_role, lux.properties.buying_role_source], ["compliance_owner", "valid", "LEGAL_AND_COMPLIANCE", "enrichment"]);
  assert.equal(p.creates[2].properties.email_status, "catch_all", "no valid VP of Sales at birch: the catch-all one, as unverified");
  assert.ok(!p.creates.some((c) => c.email.startsWith("rook@")), "rook is already a contact (at another company)");
  assert.ok(!p.creates.some((c) => /^(gale|hale)@/.test(c.email)), "the invalid and catch-all counsels lose to the valid one");
  assert.deepEqual(statuses(p), { alder: "filled,filled,filled", birch: "filled,unverified,filled", cedar: "filled,filled,filled", dogwood: "gap,gap,filled" });
  assert.deepEqual(p.company_updates, [{ id: "22", properties: { coverage_requested: "" } }], "birch's request is filled, so it is cleared");
  assert.deepEqual(p.counts.seats, { filled: 9, unverified: 1, requested: 0, left: 0, gap: 2 });
  assert.deepEqual([p.counts.target_accounts, p.counts.fully_covered, p.counts.creates, p.counts.rechecked, p.counts.left_people], [4, 2, 3, 1, 0]);
  assert.deepEqual(p.accounts.map((a) => a.queue), ["enterprise_ae", "smb_ae", "sdr", "midmarket_ae"], "an unowned target account shows under sdr");
});

test("run 1: the company is linked company first (an existing company, never a new one), then the contact", () => {
  const p = plan(coverageWorld());
  for (const c of p.creates) {
    assert.ok(["21", "22", "23", "24"].includes(c.company_id), "an existing target company");
    assert.equal("company" in c.properties, false, "no company name on the contact: HubSpot links, never creates");
  }
  assert.deepEqual(Object.keys(p).sort(), ["accounts", "company_updates", "counts", "creates", "dry_run", "events", "links", "scope", "skipped", "updates"], "no company creates, moves or deletes");
  assert.deepEqual(p.links, [], "nothing to repair on a first run");
});

test("a created contact: seat, the title rule's role plus the seat's role, enrichment source, email status, cleaned manager", () => {
  const props = newContactProps({ email: "Fen@Small.coverage.example.com", firstname: "Fen", lastname: "Ru", jobtitle: "Founder", email_status: "valid", reports_to_email: "" }, ["economic_buyer"], NOW);
  assert.deepEqual(props, {
    email: "fen@small.coverage.example.com", firstname: "Fen", lastname: "Ru", jobtitle: "Founder",
    committee_seat: "economic_buyer", committee_seat_source: "enrichment",
    hs_buying_role: "BUDGET_HOLDER;DECISION_MAKER", buying_role_source: "enrichment",
    buying_role_reason: `Set by the coverage job: BUDGET_HOLDER;DECISION_MAKER. Found by the people provider ${new Date(NOW).toISOString()} for economic_buyer; DECISION_MAKER: title "Founder" (exec, founder): runs the company.`,
    email_status: "valid", email_checked_at: new Date(NOW).toISOString(), reports_to_email: "",
  });
  const p = plan(coverageWorld());
  assert.equal(p.creates[0].properties.reports_to_email, `cfo@${D("birch")}`, "ivy's manager is a contact at birch: kept");
  assert.equal(p.creates[1].properties.reports_to_email, `fern@${D("alder")}`);
});

test("targeting: verified holders get abm, sequence and signals; unverified get signals only, never sequence; one event per first add", () => {
  const p = plan(coverageWorld());
  const all = [...p.creates.map((c) => [c.email, c.targeting]), ...p.updates.filter((u) => u.targeting).map((u) => [u.email, u.targeting])];
  const t = Object.fromEntries(all.map(([e, x]) => [e.split("@")[0] + "@" + e.split("@")[1].split(".")[0], x.targeting]));
  assert.equal(t["wren@birch"], "signals");
  assert.equal(t["lux@alder"], "abm;sequence;signals");
  assert.equal(t["sol@alder"], "abm;sequence;signals", "sol's stale email was rechecked first, so sol is verified");
  assert.ok(all.every(([, x]) => x.targeting === "signals" || x.targeting === "abm;sequence;signals"));
  assert.ok(all.every(([, x]) => x.targeting_event_at === new Date(NOW).toISOString()));
  assert.ok(!all.some(([e]) => e.startsWith("pip@")), "no seat, no targeting");
  assert.equal(p.events.length, 10, "10 seat holders, one seat each");
  assert.equal(p.events.filter((e) => e.contact_id === null).length, 3, "a created contact's events carry its email; the glue fills the id after the create");
  // already captured (the post went through, the targeting write did not): no second event, targeting still written
  const w = coverageWorld();
  w.captured = [{ contact_id: "2101", seat: "economic_buyer" }];
  const q = plan(w);
  assert.equal(q.events.length, 9);
  assert.equal(q.updates.find((u) => u.id === "2101").targeting.targeting, "abm;sequence;signals");
});

test("a second plan on the first plan's output writes nothing", () => {
  const w = applyCoverage(coverageWorld(), plan(coverageWorld()));
  const p2 = plan(w);
  assert.deepEqual([p2.creates, p2.updates, p2.company_updates, p2.events], [[], [], [], []]);
  assert.equal(p2.counts.changes, 0);
  assert.deepEqual(statuses(p2), { alder: "filled,filled,filled", birch: "filled,unverified,filled", cedar: "filled,filled,filled", dogwood: "gap,gap,filled" });
});

test("91 days later: rechecks, the mover is marked left and refilled, the mover is added at their new target account, the new hire fills a gap", () => {
  let w = applyCoverage(coverageWorld(), plan(coverageWorld()));
  w = applyCoverage(w, plan(w));
  const p = plan(w, LATER);
  const mara = p.updates.find((u) => u.id === "2301");
  assert.deepEqual(mara.properties, { committee_seat: "", committee_seat_source: "", former_seat: "operational_owner", job_change: "left", targeting: "" },
    "seat and targeting cleared with the contact update, which does not wait for the event post");
  assert.equal(mara.targeting, null, "nothing for the post-gated targeting write");
  assert.deepEqual(mara.events, []);
  assert.deepEqual(p.creates.map((c) => [c.email, c.company_id, c.properties.committee_seat]), [
    [`otto@${D("cedar")}`, "23", "operational_owner"], // the left seat refilled on the same run
    [`nell@${D("dogwood")}`, "24", "economic_buyer"], // the new hire
    [`mara@${D("dogwood")}`, "24", "operational_owner"], // the mover, at their new target account, with the new email
  ]);
  assert.equal(p.counts.left_people, 1);
  assert.equal(p.counts.rechecked, 9, "every holder but the one who left: all checked more than 90 days ago");
  assert.deepEqual(statuses(p), { alder: "filled,filled,filled", birch: "filled,unverified,filled", cedar: "filled,filled,filled", dogwood: "filled,filled,filled" });
  const cedar = p.accounts.find((a) => a.id === "23");
  assert.deepEqual(cedar.seats.operational_owner.left, ["2301"]);
  // the mover stays at the old company: never moved or deleted, and the next run leaves them alone
  const w2 = applyCoverage(w, p);
  assert.ok(w2.companyContacts[23].includes("2301"));
  const p4 = plan(w2, LATER);
  assert.deepEqual([p4.creates.length, p4.updates.length, p4.company_updates.length, p4.events.length], [0, 0, 0, 0]);
});

test("a rep's seat is never written: a rep-set holder who leaves is marked left, the seat field stays", () => {
  const w = coverageWorld();
  w.contacts = w.contacts.map((x) => (x.id === "2301" ? { ...x, properties: { ...x.properties, committee_seat: "operational_owner", committee_seat_source: "rep" } } : x));
  const p1 = plan(w);
  assert.equal(p1.updates.find((u) => u.id === "2301")?.properties.committee_seat, undefined);
  const p = plan(applyCoverage(w, p1), LATER);
  const mara = p.updates.find((u) => u.id === "2301");
  assert.deepEqual(mara.properties, { former_seat: "operational_owner", job_change: "left", targeting: "" });
  assert.deepEqual(p.accounts.find((a) => a.id === "23").seats.operational_owner.left, ["2301"]);
});

test("targeting removals go with the contact update (no wait for the event post); only adds wait for it", () => {
  // a verified holder whose recheck now says catch_all: sequence and abm come off at once, signals stays, no event
  const w = applyCoverage(coverageWorld(), plan(coverageWorld()));
  const fx = coverageProvider(FIXTURE.replace(`p13,${D("birch")},cfo@${D("birch")},Bo,Lind,Chief Financial Officer,valid`, `p13,${D("birch")},cfo@${D("birch")},Bo,Lind,Chief Financial Officer,catch_all`));
  const p = planCoverage({ ...w, provider: fx, now: LATER });
  const bo = p.updates.find((u) => u.id === "2201");
  assert.deepEqual([bo.properties.email_status, bo.properties.targeting, bo.targeting, bo.events], ["catch_all", "signals", null, []]);
  // a removal and an add on one contact: the removal now, the add after the post
  const x = coverageWorld();
  x.contacts = x.contacts.map((c) => (c.id === "2101" ? { ...c, properties: { ...c.properties, targeting: "abm;signals" } } : c));
  x.contacts = x.contacts.map((c) => (c.id === "2102" ? { ...c, properties: { ...c.properties, email_status: "catch_all", targeting: "abm;sequence" } } : c));
  const q = plan(x);
  const fern = q.updates.find((u) => u.id === "2101");
  assert.equal("targeting" in fern.properties, false, "fern only gains: nothing to remove");
  assert.deepEqual(fern.targeting, { targeting: "abm;sequence;signals", targeting_event_at: new Date(NOW).toISOString() });
  // sol: stale, so rechecked (fixture: valid) and verified again; a removal-free gain. Mixed case: drop sol's recheck by a catch-all provider
  const cx = coverageProvider(FIXTURE.replace(`sol@${D("alder")},Sol,Varga,VP of Sales,valid`, `sol@${D("alder")},Sol,Varga,VP of Sales,catch_all`));
  const r = planCoverage({ ...x, provider: cx, now: NOW });
  const sol = r.updates.find((u) => u.id === "2102");
  assert.deepEqual([sol.properties.targeting, sol.targeting.targeting], ["", "signals"], "abm and sequence off now; signals once the post is in");
  // applied (post in), the next plan writes nothing
  const again = planCoverage({ ...applyCoverage(x, r), provider: cx, now: NOW });
  assert.equal(again.updates.find((u) => u.id === "2102"), undefined);
});

test("reporting lines in the plan: managers cleared when unknown or at another company, loops kept in HubSpot and broken in the chart", () => {
  const p = plan(coverageWorld());
  const rt = (id) => p.updates.find((u) => u.id === id)?.properties.reports_to_email;
  assert.equal(rt("2101"), "", "fern's board is not a contact");
  assert.equal(rt("2201"), "", "birch's CFO named a manager at alder");
  assert.equal(rt("2102"), `fern@${D("alder")}`, "the provider names sol's manager");
  assert.equal(rt("2302"), undefined, "a loop is not written");
  assert.equal(p.counts.manager_unknown, 2);
  assert.equal(p.accounts.find((a) => a.id === "23").chart.loops_broken, 1);
  assert.deepEqual(p.accounts.find((a) => a.id === "21").chart.edges.map((e) => e.from), [`lux@${D("alder")}`, `sol@${D("alder")}`]);
});

test("demo guard: a real company, a real contact at a demo company and a real person from the provider are never read into a write", () => {
  const p = plan(coverageWorld());
  assert.equal(JSON.stringify(p).includes("planted"), false);
  assert.deepEqual(p.skipped, { non_demo_companies: 1, non_demo_contacts: 1, non_demo_people: 1 });
  assert.ok(!p.updates.some((u) => ["2103", "2601", "2501"].includes(u.id)), "2501 is at a company that is not a target account");
  assert.match(coverageSummary(p, new Date(NOW).toISOString()), /skipped 1 non-demo companies, 1 non-demo contacts, 1 non-demo people/);
});

test("caps: at most 20 creates per run (the rest counted), at most 50 rechecks, oldest first", () => {
  const companies = [];
  const people = [];
  for (let i = 0; i < 8; i++) {
    const d = D(`cap${i}`);
    companies.push({ id: String(100 + i), properties: { domain: d, numberofemployees: "500", abm_target: "true" } });
    for (const [t, n] of [["Chief Financial Officer", "f"], ["VP of Sales", "s"], ["General Counsel", "g"]]) people.push({ email: `${n}@${d}`, firstname: n, lastname: String(i), jobtitle: t, email_status: "valid", reports_to_email: "" });
  }
  const fake = {
    findPeople: (domain) => people.filter((x) => x.email.endsWith("@" + domain)),
    verifyEmail: (email, now) => ({ status: "valid", checked_at: new Date(now).toISOString() }),
    currentCompany: () => null,
  };
  const p = planCoverage({ companies, contacts: [], companyContacts: {}, provider: fake, now: NOW });
  assert.deepEqual([p.creates.length, p.counts.creates_cut], [20, 4]);
  // 60 finance VPs, checked 91..150 days ago (and one never): 50 rechecked, the oldest first
  const contacts = Array.from({ length: 60 }, (_, i) => ct(String(i + 1), `v${i}@${D("big")}`, "VP Finance", { email_status: "valid", email_checked_at: i === 59 ? "" : ago(91 + i) }));
  const q = planCoverage({
    companies: [{ id: "1", properties: { domain: D("big"), numberofemployees: "900", abm_target: "true" } }],
    contacts, companyContacts: { 1: contacts.map((c) => c.id) }, provider: fake, now: NOW,
  });
  const rechecked = q.updates.filter((u) => u.properties.email_checked_at).map((u) => u.id);
  assert.deepEqual([q.counts.rechecked, q.counts.rechecks_cut], [50, 10]);
  assert.ok(rechecked.includes("60"), "never checked counts as oldest");
  assert.ok(!rechecked.includes("1") && !rechecked.includes("10") && rechecked.includes("11"), "the 10 newest wait for the next run");
});

test("settings and summary: {} runs now and writes, dry_run plans only, now moves the clock", () => {
  assert.deepEqual(coverageSettings({}, NOW), { mode: "coverage", write: true, now: NOW, now_iso: new Date(NOW).toISOString() });
  assert.equal(coverageSettings({ dry_run: true }, NOW).write, false);
  assert.equal(coverageSettings({ now: LATER }, NOW).now, LATER);
  assert.equal(coverageSettings({ now: new Date(LATER).toISOString() }, NOW).now, LATER);
  const p = plan(coverageWorld(), NOW, { dry_run: true });
  assert.equal(p.dry_run, true);
  assert.equal(
    coverageSummary(p, new Date(NOW).toISOString()),
    "Account coverage 2026-12-07T04:00:00.000Z: 4 target accounts; seats 9 filled, 1 unverified, 0 requested, 0 left, 2 gap (2 fully covered); " +
      "3 contacts added (0 over the cap), 0 unlinked contacts linked to their company, 0 marked left, 1 emails rechecked (0 left for the next run), 7 contacts updated, 10 targeting events; " +
      "skipped 1 non-demo companies, 1 non-demo contacts, 1 non-demo people.",
  );
});

test("a requested seat held only by an unverified person takes a valid person only, and the request stays until it is filled", () => {
  let w = applyCoverage(coverageWorld(), plan(coverageWorld()));
  w.companies = w.companies.map((x) => (x.id === "22" ? { ...x, properties: { ...x.properties, coverage_requested: "operational_owner" } } : x));
  const p = plan(w);
  assert.deepEqual([p.creates.length, p.company_updates.length], [0, 0], "no valid VP of Sales at birch: no second unverified one");
  assert.equal(p.accounts.find((a) => a.id === "22").seats.operational_owner.status, "unverified", "unverified ranks above requested");
  const extra = coverageProvider(FIXTURE + `\np20,${D("birch")},tam@${D("birch")},Tam,Osei,Chief Revenue Officer,valid,,,`);
  const q = planCoverage({ ...w, provider: extra, now: NOW });
  assert.deepEqual(q.creates.map((c) => c.email), [`tam@${D("birch")}`]);
  assert.deepEqual(q.company_updates, [{ id: "22", properties: { coverage_requested: "" } }]);
});

// ---- the rep decision webhook's two new branches (Task 5) ----
const { validateFillRequest, planFillRequest, validateSeatOverride, planSeatOverride, decisionKind } = require("./coverage.js");

test("one change per call: every body has exactly one kind; feature 10's bodies classify as before", () => {
  assert.equal(decisionKind({ email: "a@x.example.com", decision: "accept" }), "decision");
  assert.equal(decisionKind({ email: "a@x.example.com", decision: "reject", reason: "no_budget" }), "decision");
  assert.equal(decisionKind({ email: "a@x.example.com", handoff_id: "h1", outcome: "worked" }), "decision", "a hand-off outcome takes the decision path, as before");
  assert.equal(decisionKind({}), "decision", "an empty body: the decision path answers 400 as before");
  assert.equal(decisionKind(null), "decision");
  assert.equal(decisionKind({ email: "a@x.example.com", buying_role: "CHAMPION" }), "buying_role");
  assert.equal(decisionKind({ email: "a@x.example.com", seat: "economic_buyer" }), "seat");
  assert.equal(decisionKind({ company_domain: D("alder"), seat: "economic_buyer", action: "fill_request" }), "fill_request");
  assert.equal(decisionKind({ company_domain: D("alder"), seat: "economic_buyer", action: "fill" }), "fill_request", "a wrong action is the fill branch's 400");
  for (const b of [
    { email: "a@x.example.com", decision: "accept", buying_role: "CHAMPION" },
    { email: "a@x.example.com", buying_role: "CHAMPION", seat: "economic_buyer" },
    { email: "a@x.example.com", outcome: "worked", handoff_id: "h1", seat: "auto" },
    { company_domain: D("alder"), seat: "economic_buyer", action: "fill_request", buying_role: "CHAMPION" },
  ]) assert.match(decisionKind(b).error, /^one change per call: this body carries .+ and .+/, JSON.stringify(b));
});

test("fill request: 400 unknown seat or no company, 404, 409 not demo or not a target account, 200 unchanged when already requested or filled", () => {
  const seats = "seat must be one of economic_buyer, operational_owner, compliance_owner";
  assert.deepEqual(validateFillRequest({ action: "fill_request" }).errors, ["company_domain or company_id required", seats]);
  assert.deepEqual(validateFillRequest({ action: "fill_request", company_id: "22", seat: "kingmaker" }).errors, [seats]);
  assert.deepEqual(validateFillRequest({ action: "fill_request", company_id: "22", seat: ["economic_buyer", "compliance_owner"] }).errors, [seats]);
  assert.deepEqual(validateFillRequest({ action: "fill", company_id: "22", seat: "economic_buyer" }).errors, ['action must be "fill_request"']);
  const v = validateFillRequest({ action: "fill_request", company_domain: ` WWW.${D("Dogwood")} `, seat: "Economic_Buyer" });
  assert.deepEqual([v.ok, v.company_domain, v.company_id, v.seat], [true, D("dogwood"), "", "economic_buyer"]);
  const w = coverageWorld();
  const company = (id) => w.companies.find((c) => c.id === id);
  const people = (id) => w.companyContacts[id].map((x) => w.contacts.find((c) => c.id === x));
  assert.equal(planFillRequest(v, null, [], NOW).status, 404);
  const real = planFillRequest(v, company("26"), people("26"), NOW);
  assert.deepEqual([real.status, real.write], [409, false]);
  assert.equal(JSON.stringify(real).includes("planted"), false, "nothing of the real record is shown");
  assert.deepEqual([planFillRequest(v, company("25"), people("25"), NOW).status, planFillRequest(v, company("25"), people("25"), NOW).message], [409, "not a target account: nothing written"]);
  const first = planFillRequest(v, company("24"), people("24"), NOW);
  assert.deepEqual([first.status, first.changed, first.write, first.company_id, first.properties], [200, true, true, "24", { coverage_requested: "economic_buyer" }]);
  assert.equal(planFillRequest({ ...v, dry_run: true }, company("24"), people("24"), NOW).write, false);
  const again = planFillRequest(v, { ...company("24"), properties: { ...company("24").properties, ...first.properties } }, people("24"), NOW);
  assert.deepEqual([again.status, again.changed, again.write, again.message], [200, false, false, "already requested: nothing written"]);
  const comp = planFillRequest({ ...v, seat: "compliance_owner" }, company("24"), people("24"), NOW);
  assert.deepEqual([comp.status, comp.changed, comp.message], [200, false, "already filled: nothing written"]);
  const two = planFillRequest({ ...v, seat: "operational_owner" }, { ...company("24"), properties: { ...company("24").properties, coverage_requested: "economic_buyer" } }, people("24"), NOW);
  assert.deepEqual(two.properties, { coverage_requested: "economic_buyer;operational_owner" });
});

test("seat override: 400 for a bad body, 404, 409, source rep, a resend changes nothing, auto hands the seat back to the job's rule", () => {
  const all = "seat must be one or more of economic_buyer, operational_owner, compliance_owner, or auto";
  assert.deepEqual(validateSeatOverride({}).errors, ["email or contact_id required", all]);
  assert.deepEqual(validateSeatOverride({ email: "a@x.example.com", seat: "kingmaker" }).errors, [all]);
  assert.deepEqual(validateSeatOverride({ email: "a@x.example.com", seat: [] }).errors, [all]);
  assert.deepEqual(validateSeatOverride({ email: "a@x.example.com", seat: ["auto", "economic_buyer"] }).errors, ["auto cannot be mixed with seats"]);
  const v = validateSeatOverride({ email: " A@X.example.com ", seat: ["Compliance_Owner", "economic_buyer"] });
  assert.deepEqual([v.ok, v.email, v.seats, v.auto], [true, "a@x.example.com", ["compliance_owner", "economic_buyer"], false]);
  assert.equal(validateSeatOverride({ contact_id: "12", seat: "economic_buyer;operational_owner" }).seats.length, 2);
  assert.equal(planSeatOverride(v, null, NOW).status, 404);
  const real = planSeatOverride(v, ct("9", "x@realco-planted.com", "CFO", { committee_seat: "economic_buyer" }), NOW);
  assert.deepEqual([real.status, real.write, JSON.stringify(real).includes("economic")], [409, false, false]);
  const contact = ct("5", "a@x.example.com", "VP of Sales", { committee_seat: "operational_owner", committee_seat_source: "title_rule" });
  const first = planSeatOverride(v, contact, NOW);
  assert.deepEqual([first.status, first.changed, first.write, first.properties], [200, true, true, { committee_seat: "compliance_owner;economic_buyer", committee_seat_source: "rep" }]);
  const set = { ...contact, properties: { ...contact.properties, ...first.properties } };
  assert.deepEqual(seatsOf(set, co(500)).seats, ["compliance_owner", "economic_buyer"], "the job now reads the rep's seats");
  assert.equal(planSeatOverride(v, set, NOW + 1000).changed, false);
  assert.equal(planSeatOverride({ ...v, dry_run: true }, contact, NOW).write, false);
  const auto = validateSeatOverride({ email: "a@x.example.com", seat: "AUTO" });
  const back = planSeatOverride(auto, set, NOW);
  assert.deepEqual([back.changed, back.properties], [true, { committee_seat: "", committee_seat_source: "" }]);
  const after = { ...set, properties: { ...set.properties, ...back.properties } };
  assert.deepEqual(seatsOf(after, co(500)).seats, ["operational_owner"], "after auto the job's rule decides again");
  assert.equal(planSeatOverride(auto, contact, NOW).changed, false, "auto on a seat the job set: nothing to hand back");
});

// ---- the weekly report's coverage section and its SQL recount (Task 7) ----
const { coverageReport, coverageMarkdown, coverageStored } = require("./coverage.js");
const { recountCoverage } = require("./coverage_live.js");

test("report section: counts what is stored, by hand, before any run, after run 1 and 91 days later", () => {
  const w0 = coverageWorld();
  const before = coverageReport({ ...w0, now: NOW });
  assert.deepEqual(before, {
    target_accounts: 4, seats: { filled: 0, unverified: 0, requested: 1, left: 0, gap: 11 }, fully_covered: 0,
    added_by_enrichment: 0, left_people: 0, rechecked: 0, skipped_non_demo: 1,
  }, "no seat is stored yet: the report guesses none from titles");
  const w1 = applyCoverage(coverageWorld(), plan(coverageWorld()));
  assert.deepEqual(coverageReport({ ...w1, now: NOW }), {
    target_accounts: 4, seats: { filled: 9, unverified: 1, requested: 0, left: 0, gap: 2 }, fully_covered: 2,
    added_by_enrichment: 3, left_people: 0, rechecked: 1, skipped_non_demo: 1,
  }, "rechecked: sol; the 3 added contacts' first check is not a recheck");
  const w3 = applyCoverage(w1, plan(w1, LATER));
  const r = coverageReport({ ...w3, now: LATER });
  assert.deepEqual(r, {
    target_accounts: 4, seats: { filled: 11, unverified: 1, requested: 0, left: 0, gap: 0 }, fully_covered: 3,
    added_by_enrichment: 6, left_people: 1, rechecked: 9, skipped_non_demo: 1,
  });
  assert.deepEqual(coverageReport({ ...w3, now: LATER }), r, "a second report reads the same");
  const md = coverageMarkdown(r);
  assert.match(md, /^## Account coverage \(target accounts\)/);
  assert.match(md, /\| 4 \| 3 \| 11 \| 1 \| 0 \| 0 \| 0 \|/);
  assert.match(md, /Contacts added by enrichment: 6\. People who left: 1\. Emails rechecked in the last 7 days: 9\./);
  assert.match(md, /Left out: 1 target account on a non-demo domain\./);
});

test("the stored read-back holds nothing of a real record, and the SQL recount (coverage_recount.sql) = coverageReport", () => {
  const w1 = applyCoverage(coverageWorld(), plan(coverageWorld()));
  const w3 = applyCoverage(w1, plan(w1, LATER));
  for (const [w, now] of [[coverageWorld(), NOW], [w1, NOW], [w3, LATER]]) {
    const stored = coverageStored({ ...w, now });
    assert.equal(JSON.stringify(stored).includes("planted"), false);
    assert.deepEqual(recountCoverage(stored), coverageReport({ ...w, now }));
  }
  const empty = { now: NOW, companies: [], company_contacts: {}, contacts: [] };
  assert.deepEqual(recountCoverage(empty), { target_accounts: 0, seats: { filled: 0, unverified: 0, requested: 0, left: 0, gap: 0 }, fully_covered: 0, added_by_enrichment: 0, left_people: 0, rechecked: 0, skipped_non_demo: 0 });
});

// ---- Task 8: fields, setup, reset, the seeded leads and the people fixture ----
const fs = require("node:fs");
const path = require("node:path");
const { readCsv, replay } = require("./replay.js");
const { COMMITTEE } = require("./committee.js");
const wfJson = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
const coverageLeads = readCsv(path.join(__dirname, "coverage-leads.csv"));
const committeeLeads = readCsv(path.join(__dirname, "committee-leads.csv"));
const fixtureText = fs.readFileSync(path.join(__dirname, "people-fixture.csv"), "utf8").replace(/\r/g, "");
const fixtureRows = cvParseCsv(fixtureText);
// the fixture's `later` date: the mover moves and the new hire starts on it. A live run 1 must come before it (or pass `now`),
// and run 1 + 91 days after it.
const FIXTURE_LATER = Date.parse("2027-03-01T00:00:00Z");
const NEW_DOMAINS = ["ostlerby.coverage.example.com", "grisholt.coverage.example.com"];
const COVERAGE_DOMAINS = [...new Set(committeeLeads.map((r) => r.domain)), ...NEW_DOMAINS];

test("setup creates every coverage field with the rule file's values; buying_role_source gains enrichment", () => {
  const js = wfJson("setup-workflow.json").nodes.find((n) => n.name === "Property definitions").parameters.jsCode;
  const defs = JSON.parse(js.slice("return ".length, js.lastIndexOf(".map(")));
  const d = (o, n) => defs.find((x) => x.objectType === o && x.def.name === n)?.def;
  const values = (o, n) => d(o, n).options.map((x) => x.value);
  const seatIds = SEATS.map((s) => s.id);
  const multi = (o, n) => assert.deepEqual([d(o, n).type, d(o, n).fieldType], ["enumeration", "checkbox"], `${n} is a multi-select`);
  multi("contacts", "committee_seat");
  assert.deepEqual(values("contacts", "committee_seat"), seatIds);
  assert.deepEqual(values("contacts", "committee_seat_source"), COVERAGE.seatSources);
  assert.equal(d("contacts", "committee_seat_source").fieldType, "select");
  assert.deepEqual(values("contacts", "email_status"), COVERAGE.emailStatuses);
  assert.deepEqual(values("contacts", "job_change"), ["left"]);
  multi("contacts", "former_seat");
  assert.deepEqual(values("contacts", "former_seat"), seatIds);
  multi("contacts", "targeting");
  assert.deepEqual(values("contacts", "targeting"), COVERAGE.targets);
  for (const n of ["email_checked_at", "targeting_event_at"]) assert.deepEqual([d("contacts", n).type, d("contacts", n).fieldType], ["datetime", "date"], n);
  assert.deepEqual([d("contacts", "reports_to_email").type, d("contacts", "reports_to_email").fieldType], ["string", "text"]);
  assert.deepEqual([d("companies", COVERAGE.targetField).type, d("companies", COVERAGE.targetField).fieldType], ["bool", "booleancheckbox"]);
  multi("companies", "coverage_requested");
  assert.deepEqual(values("companies", "coverage_requested"), seatIds);
  assert.deepEqual(values("contacts", "buying_role_source"), COMMITTEE.sources);
  assert.ok(COMMITTEE.sources.includes("enrichment"));
  assert.equal(d("companies", "hs_is_target_account"), undefined, "HubSpot's own field: read, never created");
});

test("setup's portal check reads hs_is_target_account (a GET, nothing written) and reports what it found", () => {
  const w = wfJson("setup-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const read = by["Read target account field"];
  assert.equal(read.parameters.method, "GET");
  assert.match(read.parameters.url, /\/crm\/v3\/properties\/companies\/hs_is_target_account$/);
  assert.deepEqual(read.parameters.options?.response?.response, { neverError: true, fullResponse: true }, "a 404 (no such field) is an answer, not an error");
  const src = (n) => Object.entries(w.connections).filter(([, c]) => c.main.flat().some((x) => x.node === n)).map(([k]) => k);
  assert.deepEqual(src("Read target account field"), ["Read task-deal labels"]);
  assert.deepEqual(src("Portal check"), ["Read target account field"]);
  const out = new Function("$", by["Portal check"].parameters.jsCode)((n) => ({
    first: () => ({ json: n === "Read target account field" ? { statusCode: 404, body: { message: "not found" } } : { statusCode: 200, body: {} } }),
  }))[0].json;
  assert.deepEqual(out.target_account, { status: 404, exists: false, name: null, type: null, fieldType: null, hubspotDefined: null, readOnlyValue: null });
});

test("fields.md lists every coverage field and the new buying_role_source value", () => {
  const doc = fs.readFileSync(path.join(__dirname, "fields.md"), "utf8");
  for (const n of ["committee_seat", "committee_seat_source", "email_status", "email_checked_at", "reports_to_email", "job_change", "former_seat", "targeting", "targeting_event_at", "abm_target", "coverage_requested", "hs_is_target_account"]) {
    assert.ok(doc.includes("| `" + n + "` |"), n);
  }
  assert.match(doc.split("\n").find((l) => l.startsWith("| `buying_role_source` |")), /`enrichment`/);
  assert.match(doc, /\*\*coverage\*\*/);
});

test("the reset knows every coverage lead and every fixture person who can be created, with their domains", () => {
  const recs = wfJson("reset-workflow.json").nodes.find((n) => n.name === "Demo records").parameters.jsCode;
  for (const r of coverageLeads) assert.ok(recs.includes(`"${r.email}"`) && recs.includes(`"${r.domain}"`), r.id);
  for (const r of fixtureRows) assert.ok(recs.includes(`"${r.email}"`) && recs.includes(`"${r.domain}"`), r.email);
});

test("coverage-leads.csv: made-up people at the 2 new companies, routed offline to the expected queues; one company owned, one not", () => {
  assert.equal(coverageLeads.length, 5);
  for (const r of coverageLeads) {
    assert.match(r.email, /^[a-z]+@[a-z]+\.coverage\.example\.com$/, r.id);
    assert.ok(NEW_DOMAINS.includes(r.domain), r.id);
    assert.equal(r.email.split("@")[1], r.domain, r.id);
  }
  const st = { contacts: {}, companies: {} };
  const out = replay(coverageLeads.map(({ expect_queue, expect_seats, ...l }) => l), st);
  for (const o of out) assert.equal(o.queue, coverageLeads.find((r) => r.id === o.id).expect_queue, o.id);
  assert.deepEqual(Object.keys(st.companies).sort(), [...NEW_DOMAINS].sort());
  assert.equal(st.companies["ostlerby.coverage.example.com"].properties.account_queue, "enterprise_ae");
  assert.equal(st.companies["grisholt.coverage.example.com"].properties.account_queue ?? null, null, "unowned: the AE page shows it under sdr");
  // the seats each one holds by the title rule at their company's size
  for (const r of coverageLeads) {
    const s = seatsOf({ properties: { jobtitle: r.job_title } }, { properties: { numberofemployees: r.employees } }).seats;
    assert.equal(s.join(";"), r.expect_seats, r.id);
  }
});

test("people-fixture.csv: every case the spec lists, counted", () => {
  const cols = "person,domain,email,firstname,lastname,jobtitle,email_status,reports_to_email,from,until";
  assert.equal(fixtureText.split("\n")[0], cols);
  for (const r of fixtureRows) {
    assert.ok(COVERAGE_DOMAINS.includes(r.domain), `${r.email}: one of the 6 coverage companies`);
    assert.equal(r.email.split("@")[1], r.domain, r.email);
    assert.ok(COVERAGE.emailStatuses.includes(r.email_status), r.email);
  }
  for (const d of COVERAGE_DOMAINS) assert.ok(fixtureRows.some((r) => r.domain === d), `${d} has people`);
  const n = (s) => fixtureRows.filter((r) => r.email_status === s).length;
  assert.ok(n("valid") >= 10);
  assert.deepEqual([n("catch_all"), n("invalid"), n("unknown")], [1, 1, 1]);
  // one mover: one person, two rows at two coverage companies, the old row ends when the new one starts (the `later` date)
  const byPerson = {};
  for (const r of fixtureRows) (byPerson[r.person] ||= []).push(r);
  const movers = Object.values(byPerson).filter((rs) => rs.length > 1);
  assert.equal(movers.length, 1);
  const [old, now] = movers[0];
  assert.notEqual(old.domain, now.domain);
  assert.notEqual(old.email, now.email, "a new email at the new company, so no duplicate");
  assert.deepEqual([old.from, Date.parse(old.until), Date.parse(now.from), now.until], ["", FIXTURE_LATER, FIXTURE_LATER, ""]);
  // one new hire: visible only from the `later` date
  const hires = Object.values(byPerson).filter((rs) => rs.length === 1 && rs[0].from);
  assert.equal(hires.length, 1);
  assert.equal(Date.parse(hires[0][0].from), FIXTURE_LATER);
  assert.ok(FIXTURE_LATER > NOW && FIXTURE_LATER <= LATER, "after run 1, before run 1 + 91 days");
  // manager links: one loop (two people naming each other) and one manager who is nobody the CRM or the provider knows
  const up = Object.fromEntries(fixtureRows.filter((r) => r.reports_to_email).map((r) => [r.email, r.reports_to_email]));
  const loops = Object.entries(up).filter(([a, b]) => up[b] === a && a < b);
  assert.equal(loops.length, 1);
  const known = new Set([...fixtureRows.map((r) => r.email), ...committeeLeads.map((r) => r.email), ...coverageLeads.map((r) => r.email)]);
  assert.equal(Object.values(up).filter((m) => !known.has(m)).length, 1);
  assert.ok(Object.keys(up).length >= 8, "most people name a manager");
});

test("words_check: both new CSVs are clean", () => {
  const { scan, loadWords } = require("./words_check.js");
  const words = loadWords(process.env.CRM_BANNED_WORDS || "/mnt/c/Users/Manveen/.config/hubspot-crm/banned-words.txt");
  if (words === null) return; // no list on this machine: the repo-wide check says so
  assert.deepEqual(scan([path.join(__dirname, "coverage-leads.csv"), path.join(__dirname, "people-fixture.csv")], words).length, 0);
});

// the seeded world as the live demo will hold it: feature 10's leads with the roles its job stored (and its two rep overrides),
// the coverage leads, the 6 companies marked target accounts
function seededWorld() {
  const st = { contacts: {}, companies: {} };
  const leads = [...committeeLeads, ...coverageLeads];
  replay(leads.map(({ expect_queue, expect_roles, expect_source, expect_seats, ...l }) => l), st);
  const reps = { C02: "BLOCKER", C06: "DECISION_MAKER" };
  const companies = COVERAGE_DOMAINS.map((d, i) => ({
    id: String(31 + i),
    properties: { domain: d, name: leads.find((l) => l.domain === d).company, numberofemployees: st.companies[d].properties.numberofemployees, account_queue: st.companies[d].properties.account_queue || "", abm_target: "true" },
  }));
  const contacts = leads.map((l, i) => ({
    id: String(3100 + i),
    properties: {
      email: l.email, firstname: l.first_name, lastname: l.last_name, jobtitle: l.job_title, createdate: new Date(NOW - 30 * DAY).toISOString(),
      ...(l.expect_roles ? { hs_buying_role: reps[l.id] || l.expect_roles, buying_role_source: reps[l.id] ? "rep" : l.expect_source } : {}),
    },
  }));
  const companyContacts = Object.fromEntries(companies.map((c) => [c.id, contacts.filter((x) => x.properties.email.endsWith("@" + c.properties.domain)).map((x) => x.id)]));
  return { companies, contacts, companyContacts, captured: [] };
}

test("the fixture world: run 1, run 2 writes nothing, two requests, run 3 fills one, 91 days later run 4; every seat status appears", () => {
  const fx = coverageProvider(fixtureText);
  const run = (w, now) => planCoverage({ ...w, provider: fx, now });
  const st = (p) => Object.fromEntries(p.accounts.map((a) => [a.domain.split(".")[0], Object.values(a.seats).map((s) => s.status).join(",")]));
  const seen = new Set();
  const p1 = run(seededWorld(), NOW);
  assert.deepEqual(st(p1), {
    quarlton: "filled,filled,filled", brindlecove: "filled,filled,filled", marrowfield: "filled,unverified,gap",
    tessgrove: "filled,filled,filled", ostlerby: "filled,unverified,filled", grisholt: "gap,filled,gap",
  }, "seats in seats.json order: economic buyer, operational owner, compliance owner");
  assert.deepEqual(p1.creates.map((c) => c.email.split("@")[0]).sort(), ["bram", "caspian", "dorrit", "edda", "fennick", "ilse", "juno", "ottilie", "petra", "wilhelmina"]);
  assert.ok(!p1.creates.some((c) => c.email.startsWith("hollis@")), "the invalid email is never created");
  assert.equal(p1.creates.find((c) => c.email.startsWith("juno@")).properties.email_status, "unknown", "no valid one: added as unverified");
  assert.deepEqual([p1.counts.manager_unknown, p1.accounts.find((a) => a.domain.startsWith("quarlton")).chart.loops_broken], [1, 1]);
  assert.deepEqual(p1.skipped, { non_demo_companies: 0, non_demo_contacts: 0, non_demo_people: 0 });
  Object.values(p1.counts.seats).forEach((v, i) => v && seen.add(COVERAGE.statusOrder[i]));
  let w = applyCoverage(seededWorld(), p1);
  const p2 = run(w, NOW + 3600e3);
  assert.equal(p2.counts.changes + p2.events.length, 0, "run 2 writes nothing");
  // an AE asks for ostlerby's operational owner (held by the catch-all person) and grisholt's economic buyer (a gap)
  const ask = (domain, seat) => {
    const co = w.companies.find((c) => c.properties.domain === domain);
    const people = w.companyContacts[co.id].map((id) => w.contacts.find((c) => c.id === id));
    const r = planFillRequest(validateFillRequest({ action: "fill_request", company_domain: domain, seat }), co, people, NOW);
    assert.deepEqual([r.status, r.changed], [200, true], `${domain} ${seat}`);
    co.properties = { ...co.properties, ...r.properties };
  };
  ask("ostlerby.coverage.example.com", "operational_owner");
  ask("grisholt.coverage.example.com", "economic_buyer");
  const p3 = run(w, NOW + 7200e3);
  assert.deepEqual(p3.creates.map((c) => c.email), ["rosalind@ostlerby.coverage.example.com"], "the requested seat takes a valid person");
  assert.deepEqual(st(p3).ostlerby, "filled,filled,filled");
  assert.deepEqual(st(p3).grisholt, "requested,filled,gap", "nobody valid yet: the request stands");
  Object.values(p3.counts.seats).forEach((v, i) => v && seen.add(COVERAGE.statusOrder[i]));
  w = applyCoverage(w, p3);
  const p4 = run(w, LATER);
  assert.deepEqual(p4.creates.map((c) => c.email).sort(), ["amos@grisholt.coverage.example.com", "edda@grisholt.coverage.example.com"], "the new hire and the mover at their new company");
  assert.equal(p4.counts.left_people, 1);
  assert.deepEqual(st(p4).ostlerby, "filled,filled,left", "nobody else for the mover's seat");
  assert.deepEqual(st(p4).grisholt, "filled,filled,filled");
  assert.ok(p4.counts.rechecked >= 15 && p4.counts.rechecks_cut === 0, "every holder checked 91 days ago");
  assert.deepEqual(p4.company_updates.map((u) => u.properties), [{ coverage_requested: "" }]);
  Object.values(p4.counts.seats).forEach((v, i) => v && seen.add(COVERAGE.statusOrder[i]));
  assert.deepEqual([...seen].sort(), [...COVERAGE.statusOrder].sort(), "filled, unverified, requested, left and gap each appear");
  const p5 = run(applyCoverage(w, p4), LATER + 3600e3);
  assert.equal(p5.counts.changes + p5.events.length, 0, "and the run after writes nothing");
});

test("setup's option update adds enrichment to buying_role_source on a portal where the field already exists", () => {
  const js = wfJson("setup-workflow.json").nodes.find((n) => n.name === "Option updates").parameters.jsCode;
  const ups = JSON.parse(js.slice("return ".length, js.lastIndexOf(".map(")));
  assert.deepEqual(ups.find((u) => u.name === "buying_role_source")?.options.map((o) => o.value), COMMITTEE.sources);
});

// ---- Task 9: the 10th workflow (account coverage) and the 11th (targeting capture) ----
const { captureEvents } = require("./coverage.js");
const pureOf = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
// what deploy.py pastes into a coverage Code node: hygiene.js's and committee.js's rules, the seats, coverage.js, the provider
// and its fixture (when asked), then the glue files
function coverageCode(glues = [], provider = true) {
  const parts = [pureOf("hygiene.js"), pureOf("committee.js"), `const COVERAGE_SEATS = ${JSON.stringify(require("./seats.json"))};`, pureOf("coverage.js")];
  if (provider) parts.push(pureOf("coverage_provider.js"), `const COVERAGE_FIXTURE = ${JSON.stringify(fixtureText)};`);
  return [...parts, ...glues.map((g) => fs.readFileSync(path.join(__dirname, g), "utf8").replace(/\r\n/g, "\n"))].join("\n");
}
const CAPTURE_URL = "__N8N_BASE_URL__/webhook/inbound-targeting-capture";
const HASH = "ab".repeat(32); // stands in for the key's SHA-256, which push() pastes in place of the placeholder
const nextIn = (w) => (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
const reachIn = (w, from) => {
  const seen = new Set();
  const go = (n) => { if (seen.has(n)) return; seen.add(n); for (const out of w.connections[n]?.main || []) for (const c of out) go(c.node); };
  go(from);
  return seen;
};
const isHttp = (n) => n.type === "n8n-nodes-base.httpRequest";
// a write: any HubSpot create / update / associate, and a post of events to the capture (a list read is not)
const isCoverageWrite = (n) => isHttp(n) && (/batch\/(create|update|associate)/.test(n.parameters.url) || (n.parameters.url === CAPTURE_URL && !/list: true/.test(n.parameters.jsonBody)));

test("capture rule: stores each event once by contact id and seat, counts repeats, rejects non-demo emails, lists what it holds", () => {
  const ev = (contact_id, seat, email = `a${contact_id}@x.coverage.example.com`, targeting = "abm;sequence;signals") => ({ contact_id, seat, email, company_id: "31", targeting, at: new Date(NOW).toISOString() });
  const r1 = captureEvents([], { events: [ev("5", "economic_buyer"), ev("6", "compliance_owner", undefined, "signals"), ev("7", "economic_buyer", "buyer@realco-planted.com")] }, NOW);
  assert.deepEqual([r1.status, r1.body.stored, r1.body.duplicates, r1.body.rejected, r1.held.length], [200, 2, 0, 1, 2]);
  assert.equal(JSON.stringify(r1).includes("planted"), false, "nothing of a non-demo record is kept or echoed");
  const r2 = captureEvents(r1.held, { events: [ev("5", "economic_buyer"), ev("5", "operational_owner")] }, NOW + 1000);
  assert.deepEqual([r2.body.stored, r2.body.duplicates, r2.held.length], [1, 1, 3], "the repeat is counted once");
  assert.equal(r2.held.find((e) => e.contact_id === "5" && e.seat === "economic_buyer").repeats, 1);
  const list = captureEvents(r2.held, { list: true }, NOW);
  assert.deepEqual([list.status, list.body.events.length, list.held.length], [200, 3, 3]);
  assert.deepEqual(captureEvents(r2.held, { events: [{ contact_id: "x", seat: "kingmaker", email: "a@x.coverage.example.com", targeting: "abm" }] }, NOW).body.rejected, 1);
  for (const bad of [{}, { events: "no" }, { events: Array.from({ length: 501 }, () => ev("1", "economic_buyer")) }, null]) assert.equal(captureEvents([], bad, NOW).status, 400, JSON.stringify(bad)?.slice(0, 40));
});

test("the capture workflow: webhook only, its key check, the rule file's code, nothing but the store", () => {
  const w = wfJson("capture-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  assert.equal(w.name, "Inbound CRM: targeting capture");
  assert.deepEqual(w.nodes.map((n) => n.name), ["Targeting event", "Capture", "Respond"]);
  assert.deepEqual([by["Targeting event"].parameters.path, by["Targeting event"].parameters.responseMode], ["inbound-targeting-capture", "responseNode"]);
  assert.ok(!w.nodes.some((n) => n.type === "n8n-nodes-base.scheduleTrigger" || isHttp(n)), "no schedule, no outbound call");
  assert.equal(by.Capture.parameters.jsCode, coverageCode(["capture_glue.js"], false));
  const run = (code, req, data) => new Function("$", "$getWorkflowStaticData", code)((n) => ({ first: () => ({ json: req }) }), () => data)[0].json;
  const code = by.Capture.parameters.jsCode;
  const data = {};
  const body = { events: [{ contact_id: "5", seat: "economic_buyer", email: "a@x.coverage.example.com", company_id: "31", targeting: "signals", at: "t" }] };
  assert.equal(run(code, { headers: { "x-capture-key": "__KEY_SHA256__" }, body }, data).status, 401, "an export never deployed lets nothing in");
  const live = code.replaceAll("__KEY_SHA256__", HASH);
  assert.equal(run(live, { headers: {}, body }, data).status, 401);
  assert.equal(run(live, { headers: { "x-capture-key": "cd".repeat(32) }, body }, data).status, 401);
  assert.deepEqual(data, {}, "a refused call stores nothing");
  const ok = run(live, { headers: { "x-capture-key": HASH }, body }, data);
  assert.deepEqual([ok.status, ok.body.stored, data.events.length], [200, 1, 1]);
  const again = run(live, { headers: { "x-capture-key": HASH }, body }, data);
  assert.deepEqual([again.body.stored, again.body.duplicates, data.events.length], [0, 1, 1]);
  assert.match(by.Respond.parameters.options.responseCode, /\$json\.status/);
});

test("the coverage workflow: this folder's code, 04:00 schedule plus a test webhook, HubSpot and the capture only, writes behind write gates", () => {
  const w = wfJson("coverage-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const next = nextIn(w);
  assert.equal(w.name, "Inbound CRM: account coverage");
  assert.equal(by.Plan.parameters.jsCode, coverageCode(["coverage_reads_glue.js", "coverage_glue.js"]), "run python3 deploy.py --export");
  for (const n of ["Run settings", "Target ids", "Contact reads"]) assert.ok(by[n].parameters.jsCode.startsWith(coverageCode()), n);
  assert.deepEqual(by["Every night"].parameters.rule.interval[0], { field: "days", daysInterval: 1, triggerAtHour: 4 });
  assert.deepEqual([by["Test run"].parameters.path, by["Test run"].parameters.responseMode], ["inbound-coverage-test", "lastNode"]);
  for (const n of w.nodes.filter(isHttp)) {
    if (n.credentials) assert.match(n.parameters.url, /^=?(\{\{ ')?https:\/\/api\.hubapi\.com\//, n.name);
    else {
      assert.equal(n.parameters.url, CAPTURE_URL, n.name);
      assert.deepEqual(n.parameters.headerParameters.parameters, [{ name: "x-capture-key", value: "__KEY_SHA256__" }]);
    }
  }
  const writers = w.nodes.filter(isCoverageWrite).map((n) => n.name).sort();
  assert.deepEqual(writers, ["Associate companies", "Create contacts", "Mark targets", "Post events", "Update companies", "Update contacts", "Write targeting"]);
  const gates = { "Updates?": "Update batches", "Creates?": "Create contacts", "Links?": "Associate companies", "Post events?": "Post events", "Targeting?": "Targeting batches", "Company updates?": "Company batches" };
  for (const [gate, first] of Object.entries(gates)) {
    assert.deepEqual(next(gate), [first], gate);
    assert.match(JSON.stringify(by[gate].parameters), /\$\(\\"Plan\\"\)\.first\(\)\.json\.write &&/, gate);
  }
  // every write sits behind one of those gates' true side
  const gated = new Set(Object.values(gates).flatMap((f) => [...reachIn(w, f)]));
  for (const n of writers.filter((x) => x !== "Mark targets")) assert.ok(gated.has(n), n);
  // the seed's mark mode is its own path, behind its own write gate, and never reaches the job
  assert.deepEqual([next("Run settings"), next("Mark targets?", 0), next("Mark targets?", 1), next("Marks?", 0)], [["Mark targets?"], ["Find companies to mark"], ["Read captured"], ["Mark targets"]]);
  assert.match(JSON.stringify(by["Marks?"].parameters), /\$\(\\"Plan marks\\"\)\.first\(\)\.json\.write &&/);
  assert.ok(!reachIn(w, "Find companies to mark").has("Plan"));
  // nothing before Plan writes
  const beforePlan = [...reachIn(w, "Read captured")].filter((n) => !reachIn(w, "Plan").has(n));
  assert.equal(beforePlan.some((n) => isCoverageWrite(by[n])), false);
  assert.ok(beforePlan.includes("Read captured") && beforePlan.includes("Read contacts"));
  // the order: creates and their company links, contact updates, the event post, then targeting, then the company requests.
  // An IF right before an HTTP node must hand it one item (n8n runs an HTTP node once per item)
  assert.deepEqual(next("Plan"), ["Creates?"]);
  assert.deepEqual(next("Events"), ["Post events?"]);
  assert.deepEqual(next("Create contacts"), ["Link created"]);
  assert.deepEqual(next("Link created"), ["Company links"]);
  assert.deepEqual(next("Company links"), ["Links?"]);
  assert.ok(reachIn(w, "Associate companies").has("Post events"));
  assert.ok(reachIn(w, "Post events").has("Write targeting"));
  assert.ok(!reachIn(w, "Write targeting").has("Post events"));
  assert.ok(reachIn(w, "Write targeting").has("Update companies"));
  assert.match(by["Associate companies"].parameters.url, /associations\/companies\/contacts\/batch\/associate\/default$/, "company first, then the contact");
  assert.match(by["Contact reads"].parameters.jsCode, /idProperty: 'email'/, "every email the provider returns is looked up, wherever that contact sits");
});

// ---- the coverage workflow run node by node on the fixture world, as n8n would run it ----
function fakeDollar(outputs) {
  return (name) => ({
    isExecuted: name in outputs,
    first: () => { if (!(name in outputs)) throw new Error(`node ${name} did not run`); return { json: [].concat(outputs[name])[0] }; },
    all: () => [].concat(outputs[name] || []).map((json) => ({ json })),
  });
}
const evalExpr = (expr, outputs, $json) => new Function("$", "$json", `return (${expr.replace(/^=\{\{/, "").replace(/\}\}$/, "")});`)(fakeDollar(outputs), $json);
// HubSpot and the capture, as fakes over a world; `sent` keeps every write call's body
function fakeServices(w, opts = {}) {
  const sent = [];
  let nextId = 7000;
  const byEmail = (e) => w.contacts.find((c) => c.properties.email.toLowerCase() === e);
  return {
    sent,
    "Read captured": () => ({ statusCode: 200, body: { status: 200, events: w.captured } }),
    "Find target accounts": () => ({ statusCode: 200, body: { total: w.companies.length, results: w.companies.filter((c) => c.properties.abm_target === "true") } }),
    "Contacts of targets": (items) => {
      const ids = items[0].__in.map(String);
      return { statusCode: 200, body: { results: ids.filter((id) => (w.companyContacts[id] || []).length).map((id) => ({ from: { id }, to: w.companyContacts[id].map((t) => ({ toObjectId: Number(t) })) })) } };
    },
    "Read contacts": (items) => items.map((b) => {
      const found = b.idProperty === "email" ? b.inputs.map((i) => byEmail(i.id)).filter(Boolean) : b.inputs.map((i) => w.contacts.find((c) => c.id === i.id)).filter(Boolean);
      return { statusCode: found.length === b.inputs.length ? 200 : 207, body: { results: found } };
    }),
    "Companies of found": (items) => items.map((b) => {
      const of = (id) => Object.entries(w.companyContacts).filter(([, cs]) => cs.map(String).includes(String(id))).map(([co]) => co);
      return { statusCode: 200, body: { results: b.inputs.filter((i) => of(i.id).length).map((i) => ({ from: { id: i.id }, to: of(i.id).map((co) => ({ toObjectId: Number(co) })) })) } };
    }),
    "Update contacts": (items) => items.map((it) => (sent.push(["Update contacts", it.inputs]), { status: "COMPLETE", results: it.inputs })),
    "Create contacts": (items) => items.map((it) => {
      sent.push(["Create contacts", it.inputs]);
      return { status: "COMPLETE", results: it.inputs.map((x) => ({ id: String(nextId++), properties: { email: x.properties.email } })) };
    }),
    "Associate companies": (items) => (sent.push(["Associate companies", items[0].inputs]), { status: "COMPLETE" }),
    "Post events": (items) => (sent.push(["Post events", items[0].events]), opts.postFails ? { statusCode: 500, body: {} } : { statusCode: 200, body: { status: 200, stored: items[0].events.length } }),
    "Write targeting": (items) => items.map((it) => (sent.push(["Write targeting", it.inputs]), { status: "COMPLETE" })),
    "Update companies": (items) => items.map((it) => (sent.push(["Update companies", it.inputs]), { status: "COMPLETE" })),
  };
}
// the items an HTTP node gets: the previous node's output (each item's json), and what its jsonBody expression evaluates to
function runWorkflow(w, settingsBody, world, opts = {}) {
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const svc = fakeServices(world, opts);
  const outputs = { "Test run": { body: settingsBody } };
  const order = [];
  let prev = "Test run";
  let queue = nextIn(w)("Test run");
  while (queue.length) {
    const name = queue.shift();
    const n = by[name];
    order.push(name);
    let branch = 0;
    if (n.type === "n8n-nodes-base.code") {
      outputs[name] = new Function("$", n.parameters.jsCode.replaceAll("Date.now()", String(opts.clock ?? NOW)))(fakeDollar(outputs)).map((i) => i.json);
    } else if (n.type === "n8n-nodes-base.if") {
      branch = evalExpr(n.parameters.conditions.conditions[0].leftValue, outputs, [].concat(outputs[prev])[0]) ? 0 : 1;
    } else if (isHttp(n)) {
      const inItems = [].concat(outputs[prev]);
      const items = inItems.map((json) => (n.parameters.jsonBody ? JSON.parse(evalExpr(n.parameters.jsonBody, outputs, json)) : json));
      if (name === "Contacts of targets") items[0].__in = items[0].inputs.map((i) => i.id);
      if (!svc[name]) throw new Error(`no fake for ${name}`);
      outputs[name] = svc[name](items);
    }
    prev = name;
    queue = nextIn(w)(name, branch);
  }
  return { order, outputs, sent: svc.sent, summary: [].concat(outputs.Summary)[0] };
}

test("run 1 on the fixture world, node by node: creates, then company links, then one event post, then targeting; ids filled in", () => {
  const w = wfJson("coverage-workflow.json");
  const world = seededWorld();
  const r = runWorkflow(w, {}, world);
  const direct = planCoverage({ ...world, provider: coverageProvider(fixtureText), now: NOW });
  const plan = r.outputs.Plan[0];
  assert.deepEqual([plan.counts, plan.write], [direct.counts, true], "the Plan node plans exactly what planCoverage does");
  const step = (k) => r.sent.findIndex(([n]) => n === k);
  assert.ok(step("Create contacts") < step("Associate companies") && step("Associate companies") < step("Post events") && step("Post events") < step("Write targeting"));
  assert.ok(step("Update contacts") > -1 && step("Update contacts") < step("Post events"));
  assert.equal(r.sent.filter(([n]) => n === "Create contacts").length, 1, "one create call");
  const created = r.sent.find(([n]) => n === "Create contacts")[1];
  assert.equal(created.length, direct.creates.length);
  assert.ok(created.every((c) => c.properties.buying_role_source === "enrichment" && !("targeting" in c.properties)), "targeting is not written with the create");
  const links = r.sent.find(([n]) => n === "Associate companies")[1];
  assert.deepEqual(links.map((l) => l.from.id).sort(), direct.creates.map((c) => c.company_id).sort(), "from the existing company to the new contact");
  const events = r.sent.find(([n]) => n === "Post events")[1];
  assert.equal(events.length, direct.events.length);
  assert.ok(events.every((e) => /^\d+$/.test(String(e.contact_id))), "a created contact's events carry its new id");
  const targeting = r.sent.filter(([n]) => n === "Write targeting").flatMap(([, x]) => x);
  assert.equal(targeting.length, direct.creates.filter((c) => c.targeting).length + direct.updates.filter((u) => u.targeting).length);
  assert.ok(targeting.every((t) => /^\d+$/.test(t.id) && "targeting" in t.properties));
  assert.equal(r.summary.wrote.targeting_written, targeting.length);
  assert.ok(r.order.includes("Summary"));
});

test("a dry run reaches no write node; a failed event post writes no targeting", () => {
  const w = wfJson("coverage-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const dry = runWorkflow(w, { dry_run: true }, seededWorld());
  assert.deepEqual(dry.sent, []);
  assert.equal(dry.order.some((n) => isCoverageWrite(by[n])), false);
  assert.equal(dry.summary.write, false);
  assert.ok(dry.summary.counts.creates > 0, "it still says what it would do");
  const failed = runWorkflow(w, {}, seededWorld(), { postFails: true });
  assert.ok(failed.sent.some(([n]) => n === "Post events"));
  assert.equal(failed.sent.some(([n]) => n === "Write targeting"), false);
  assert.equal(failed.summary.wrote.events_posted, false);
  assert.equal(failed.summary.wrote.targeting_written, 0);
});

test("a failed event post still clears a leaver: seat and targeting go with the contact update, before and apart from the post", () => {
  const w = wfJson("coverage-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  // the order in the export: contact updates come before the post, and nothing about them depends on it
  assert.ok(reachIn(w, "Update contacts").has("Post events"));
  assert.ok(!reachIn(w, "Post events").has("Update contacts"));
  for (const n of ["Updates?", "Update batches", "Update contacts"]) assert.equal(JSON.stringify(by[n].parameters).includes("Post events"), false, n);
  assert.match(by["Targeting writes"].parameters.jsCode, /Post events/, "only the targeting adds wait for the post");
  // run 1 and its writes, then 91 days later with the capture down: edda has left ostlerby
  const fx = coverageProvider(fixtureText);
  const world = applyCoverage(seededWorld(), planCoverage({ ...seededWorld(), provider: fx, now: NOW }));
  const edda = world.contacts.find((c) => c.properties.email === "edda@ostlerby.coverage.example.com");
  assert.equal(edda.properties.targeting, "abm;sequence;signals");
  const r = runWorkflow(w, { now: LATER }, world, { postFails: true });
  assert.ok(r.sent.some(([n]) => n === "Post events"), "there were adds to post (the new hire, the mover)");
  assert.equal(r.sent.some(([n]) => n === "Write targeting"), false, "no add without a post");
  const upd = r.sent.filter(([n]) => n === "Update contacts").flatMap(([, x]) => x).find((u) => u.id === edda.id);
  assert.deepEqual(upd.properties, { committee_seat: "", committee_seat_source: "", former_seat: "compliance_owner", job_change: "left", targeting: "" });
  assert.ok(r.sent.findIndex(([n]) => n === "Update contacts") < r.sent.findIndex(([n]) => n === "Post events"));
});

test("the read chain looks up every email the provider returns: a contact that exists anywhere is never created again", () => {
  const w = wfJson("coverage-workflow.json");
  const world = seededWorld();
  // dorrit already exists in the portal, linked to no target account
  world.contacts.push({ id: "3999", properties: { email: "dorrit@quarlton.committee.example.com", firstname: "Dorrit", lastname: "Halloway", jobtitle: "VP Finance" } });
  const r = runWorkflow(w, { dry_run: true }, world);
  const asked = r.outputs["Contact reads"].filter((x) => x.body.idProperty === "email").flatMap((x) => x.body.inputs.map((i) => i.id));
  const fx = coverageProvider(fixtureText);
  for (const d of COVERAGE_DOMAINS) for (const p of fx.findPeople(d, NOW)) assert.ok(asked.includes(p.email), p.email);
  assert.ok(!r.summary.creates.some((c) => c.email.startsWith("dorrit@")));
  assert.equal(r.summary.counts.creates, 9);
  // a real company marked as a target account: its people are never asked for
  world.companies.push({ id: "99", properties: { domain: "realco-planted.com", name: "x", numberofemployees: "900", abm_target: "true" } });
  world.companyContacts["99"] = ["3998"];
  world.contacts.push({ id: "3998", properties: { email: "buyer@realco-planted.com", jobtitle: "Chief Financial Officer" } });
  const q = runWorkflow(w, { dry_run: true }, world);
  assert.ok(!q.outputs["Contacts of targets"].body.results.some((x) => x.from.id === "99"), "not even its links are read");
  assert.equal(q.summary.skipped.non_demo_companies, 1);
  assert.equal(JSON.stringify(q.summary.stored).includes("planted"), false);
});

test("run 2 through the workflow writes nothing; { now } moves the clock", () => {
  const w = wfJson("coverage-workflow.json");
  const world = applyCoverage(seededWorld(), planCoverage({ ...seededWorld(), provider: coverageProvider(fixtureText), now: NOW }));
  const r2 = runWorkflow(w, {}, world, { clock: NOW + 3600e3 });
  assert.deepEqual(r2.sent, []);
  assert.equal(r2.summary.counts.changes, 0);
  const later = runWorkflow(w, { dry_run: true, now: LATER }, world);
  assert.equal(later.summary.now, new Date(LATER).toISOString());
  assert.ok(later.summary.counts.rechecked > 0 && later.summary.counts.left_people === 1);
});

// ---- fix B: a contact whose company link failed after its create is repaired on the next run ----
function brokenLinkWorld() {
  const fx = coverageProvider(fixtureText);
  const w = applyCoverage(seededWorld(), planCoverage({ ...seededWorld(), provider: fx, now: NOW }));
  // the link for petra failed after her create: the workflow stopped there, so she has no company, no targeting and no event
  const petra = w.contacts.find((c) => c.properties.email === "petra@grisholt.coverage.example.com");
  const gris = w.companies.find((c) => c.properties.domain === "grisholt.coverage.example.com");
  w.companyContacts[gris.id] = w.companyContacts[gris.id].filter((id) => id !== petra.id);
  w.contacts = w.contacts.map((c) => (c.id === petra.id ? { ...c, properties: { ...c.properties, targeting: "", targeting_event_at: "" } } : c));
  w.captured = w.captured.filter((e) => e.contact_id !== petra.id);
  return { w, petra, gris, fx };
}

test("fix B: an unlinked demo contact found by email, on the target's domain, is linked to that company and holds its seat", () => {
  const { w, petra, gris, fx } = brokenLinkWorld();
  const run = (extra) => planCoverage({ ...w, ...extra, provider: fx, now: NOW + 3600e3 });
  const seat = (p) => p.accounts.find((a) => a.id === gris.id).seats.operational_owner;
  // its company links were not read (or it has one): left alone, never created again, the seat stays a gap
  for (const contactCompanies of [undefined, { [petra.id]: ["999"] }]) {
    const p = run({ contactCompanies });
    assert.deepEqual([p.links, p.creates.length, seat(p).status], [[], 0, "gap"], JSON.stringify(contactCompanies));
  }
  const p = run({ contactCompanies: { [petra.id]: [] } });
  assert.deepEqual(p.links, [{ company_id: gris.id, contact_id: petra.id }], "company first: from the existing company to the contact");
  assert.equal(p.creates.length, 0, "never a second contact");
  assert.deepEqual([seat(p).status, seat(p).holders], ["filled", [petra.id]]);
  assert.equal(p.counts.relinked, 1);
  const u = p.updates.find((x) => x.id === petra.id);
  assert.equal(u.targeting.targeting, "abm;sequence;signals", "her targeting comes now, after the link");
  assert.deepEqual(u.events.map((e) => [e.contact_id, e.seat]), [[petra.id, "operational_owner"]]);
  // linked, the next run writes nothing
  const w2 = applyCoverage(w, p);
  const again = planCoverage({ ...w2, contactCompanies: {}, provider: fx, now: NOW + 7200e3 });
  assert.equal(again.counts.changes + again.events.length, 0);
});

test("fix B: an unlinked contact on another domain, or a real one, is never linked", () => {
  const { w, petra, gris } = brokenLinkWorld();
  // the provider lists her at grisholt, but her email is on another domain: not linked
  const other = "petra@elsewhere.coverage.example.com";
  w.contacts = w.contacts.map((c) => (c.id === petra.id ? { ...c, properties: { ...c.properties, email: other } } : c));
  const fx = coverageProvider(fixtureText.replace("petra@grisholt.coverage.example.com", other));
  const p = planCoverage({ ...w, contactCompanies: { [petra.id]: [] }, provider: fx, now: NOW });
  assert.deepEqual(p.links, []);
  const real = "petra@realco-planted.com";
  w.contacts = w.contacts.map((c) => (c.id === petra.id ? { ...c, properties: { ...c.properties, email: real } } : c));
  const q = planCoverage({ ...w, contactCompanies: { [petra.id]: [] }, provider: coverageProvider(fixtureText.replace("petra@grisholt.coverage.example.com", real)), now: NOW });
  assert.deepEqual(q.links, []);
  assert.equal(JSON.stringify(q.links).includes(gris.id), false);
});

test("fix B in the workflow: the contact's company links are read, then it is linked before its event and targeting", () => {
  const wf = wfJson("coverage-workflow.json");
  const { w, petra, gris } = brokenLinkWorld();
  const r = runWorkflow(wf, {}, w, { clock: NOW + 3600e3 });
  assert.ok(r.order.indexOf("Companies of found") > r.order.indexOf("Read contacts") && r.order.indexOf("Companies of found") < r.order.indexOf("Plan"));
  const asked = r.outputs["Company reads"].flatMap((x) => x.body.inputs.map((i) => i.id));
  assert.deepEqual(asked, [petra.id], "only contacts read by email that no target account lists");
  assert.equal(r.sent.some(([n]) => n === "Create contacts"), false);
  const links = r.sent.find(([n]) => n === "Associate companies")[1];
  assert.deepEqual(links, [{ from: { id: gris.id }, to: { id: petra.id } }]);
  const at = (k) => r.sent.findIndex(([n]) => n === k);
  assert.ok(at("Associate companies") > -1 && at("Associate companies") < at("Post events") && at("Post events") < at("Write targeting"), "linked first, then her event, then her targeting");
  assert.ok(r.sent.find(([n]) => n === "Write targeting")[1].some((t) => t.id === petra.id));
  assert.deepEqual(r.summary.wrote.contacts_linked, [petra.id]);
  // a failed read of the links stops the plan before anything is written
  const bad = { ...r.outputs, "Companies of found": [{ statusCode: 500, body: {} }] };
  assert.throws(() => new Function("$", wf.nodes.find((n) => n.name === "Plan").parameters.jsCode)(fakeDollar(bad)), /Companies of found: HubSpot answered 500/);
});

// ---- Task 10: the rep decision workflow's seat and fill-request branches ----
const runCode = (code, outputs) => new Function("$", code)(fakeDollar(outputs)).map((i) => i.json);
const isWriteNode = (n) => isHttp(n) && n.parameters.method !== "GET" && !/\/search$|\/batch\/read$/.test(n.parameters.url);

test("decision workflow: one change per call is checked first, then hand-off, buying role, seat, fill request, the inbound path", () => {
  const w = wfJson("decision-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const next = nextIn(w);
  assert.deepEqual(next("Key ok?"), ["One kind"]);
  assert.deepEqual([next("One kind"), next("One change?", 0), next("One change?", 1)], [["One change?"], ["Hand-off outcome?"], ["Respond 400 kind"]]);
  assert.deepEqual([next("Hand-off outcome?", 1), next("Buying role?", 1), next("Seat?", 0), next("Seat?", 1), next("Fill request?", 0), next("Fill request?", 1)],
    [["Buying role?"], ["Seat?"], ["Check seat"], ["Fill request?"], ["Check fill"], ["Check decision"]]);
  assert.ok(by["One kind"].parameters.jsCode.startsWith(coverageCode([], false)));
  const kindOf = (body) => runCode(by["One kind"].parameters.jsCode, { "Rep decision": { body } })[0];
  const two = kindOf({ email: "a@x.example.com", buying_role: "CHAMPION", seat: "economic_buyer" });
  assert.deepEqual([two.kind, two.errors.length], [null, 1]);
  assert.match(two.errors[0], /^one change per call/);
  const branch = (n, kind) => evalExpr(by[n].parameters.conditions.conditions[0].leftValue, { "One kind": { kind } });
  assert.equal(evalExpr(by["One change?"].parameters.conditions.conditions[0].leftValue, {}, two), false);
  assert.deepEqual(["seat", "fill_request", "decision", "buying_role"].map((k) => [branch("Seat?", k), branch("Fill request?", k)]), [[true, false], [false, true], [false, false], [false, false]]);
  assert.equal(kindOf({ email: "a@x.example.com", decision: "accept" }).body.decision, "accept", "the body is passed on for Hand-off outcome?");
  // nothing on a 400, 404, 409 or no-change answer writes
  for (const start of ["Respond 400 kind", "Respond 400 seat", "Respond seat", "Respond 400 fill", "Respond fill"]) for (const n of reachIn(w, start)) assert.equal(isWriteNode(by[n]), false, n);
  for (const [gate, writer] of [["Write seat?", "Update seat contact"], ["Write fill?", "Update fill company"]]) {
    assert.deepEqual(next(gate, 0), [writer]);
    assert.match(JSON.stringify(by[gate].parameters), /\$json\.write/);
  }
  assert.equal(by["Decide seat"].parameters.jsCode, coverageCode(["coverage_seat_glue.js"], false));
  assert.equal(by["Read seat contact"].parameters.method, "GET");
  assert.equal(by["Update fill company"].parameters.method, "PATCH");
  assert.match(by["Update fill company"].parameters.url, /objects\/companies\//);
  // the fill branch reads a company's people only after Fill company says it is a demo target account
  assert.deepEqual([next("Read people?", 0), next("Read people?", 1)], [["Contacts of fill company"], ["Decide fill"]]);
});

test("decision glue: the seat branch answers 404, 409, 200 changed, a resend 200 unchanged, and stops on a failed read", () => {
  const by = Object.fromEntries(wfJson("decision-workflow.json").nodes.map((n) => [n.name, n]));
  const decide = (body, read) => {
    const check = runCode(by["Check seat"].parameters.jsCode, { "Rep decision": { body } })[0];
    return runCode(by["Decide seat"].parameters.jsCode, { "Check seat": check, "Read seat contact": read })[0];
  };
  const body = { email: "kit@ostlerby.coverage.example.com", seat: "operational_owner" };
  assert.equal(runCode(by["Check seat"].parameters.jsCode, { "Rep decision": { body: { email: body.email, seat: "kingmaker" } } })[0].ok, false);
  assert.equal(decide(body, { statusCode: 404, body: {} }).status, 404);
  const real = decide(body, { statusCode: 200, body: { id: 7, properties: { email: "x@realco-planted.com" } } });
  assert.deepEqual([real.status, real.write, JSON.stringify(real).includes("planted")], [409, false, false]);
  const first = decide(body, { statusCode: 200, body: { id: 7, properties: { email: body.email, committee_seat: "", committee_seat_source: "" } } });
  assert.deepEqual([first.status, first.write, first.properties, first.seat], [200, true, { committee_seat: "operational_owner", committee_seat_source: "rep" }, ["operational_owner"]]);
  const again = decide(body, { statusCode: 200, body: { id: 7, properties: { email: body.email, ...first.properties } } });
  assert.deepEqual([again.status, again.changed, again.write], [200, false, false]);
  assert.equal(decide({ ...body, dry_run: true }, { statusCode: 200, body: { id: 7, properties: { email: body.email } } }).write, false);
  assert.throws(() => decide(body, { statusCode: 500, body: {} }), /Read seat contact: HubSpot answered 500/);
});

test("decision glue: the fill branch answers 404, 409 (real or not a target, people never read), 200 changed, already requested, already filled", () => {
  const by = Object.fromEntries(wfJson("decision-workflow.json").nodes.map((n) => [n.name, n]));
  const run = (body, company, people) => {
    const o = { "Rep decision": { body } };
    o["Check fill"] = runCode(by["Check fill"].parameters.jsCode, o)[0];
    o["Find fill company"] = { statusCode: 200, body: { results: company ? [company] : [] } };
    o["Fill company"] = runCode(by["Fill company"].parameters.jsCode, o)[0];
    if (o["Fill company"].read_people) {
      o["Contacts of fill company"] = { statusCode: 200, body: { results: people.length ? [{ from: { id: company.id }, to: people.map((p) => ({ toObjectId: Number(p.id) })) }] : [] } };
      o["Read fill contacts"] = { statusCode: 200, body: { results: people } };
    }
    return { fill: runCode(by["Decide fill"].parameters.jsCode, o)[0], read: o["Fill company"].read_people };
  };
  const body = { company_domain: "grisholt.coverage.example.com", seat: "economic_buyer", action: "fill_request" };
  const gris = { id: "32", properties: { domain: "grisholt.coverage.example.com", abm_target: "true", numberofemployees: "120", coverage_requested: "" } };
  const lowen = { id: "501", properties: { email: "lowen@grisholt.coverage.example.com", jobtitle: "Operations Manager" } };
  assert.equal(runCode(by["Check fill"].parameters.jsCode, { "Rep decision": { body: { ...body, seat: "kingmaker" } } })[0].ok, false);
  assert.equal(run(body, null, []).fill.status, 404);
  const real = run({ ...body, company_domain: "realco-planted.com" }, { id: "9", properties: { domain: "realco-planted.com", abm_target: "true" } }, [lowen]);
  assert.deepEqual([real.fill.status, real.fill.write, real.read], [409, false, false], "a real company's people are never read");
  const notTarget = run(body, { ...gris, properties: { ...gris.properties, abm_target: "false" } }, [lowen]);
  assert.deepEqual([notTarget.fill.status, notTarget.read], [409, false]);
  const first = run(body, gris, [lowen]);
  assert.deepEqual([first.fill.status, first.fill.changed, first.fill.write, first.fill.company_id, first.fill.properties], [200, true, true, "32", { coverage_requested: "economic_buyer" }]);
  const again = run(body, { ...gris, properties: { ...gris.properties, coverage_requested: "economic_buyer" } }, [lowen]);
  assert.deepEqual([again.fill.status, again.fill.changed, again.fill.write], [200, false, false]);
  const cfo = { id: "502", properties: { email: "cfo@grisholt.coverage.example.com", jobtitle: "Chief Financial Officer", email_status: "valid", email_checked_at: new Date().toISOString() } };
  const filled = run(body, gris, [lowen, cfo]);
  assert.deepEqual([filled.fill.status, filled.fill.changed, filled.fill.message], [200, false, "already filled: nothing written"]);
  const dry = run({ ...body, dry_run: true }, gris, [lowen]);
  assert.deepEqual([dry.fill.changed, dry.fill.write], [true, false]);
  const none = run(body, gris, []);
  assert.equal(none.fill.status, 200, "a target account with no contacts: the empty people read is not looked at");
  assert.throws(() => runCode(by["Fill company"].parameters.jsCode, { "Find fill company": { statusCode: 429, body: {} } }), /Find fill company: HubSpot answered 429/);
});

// ---- Task 10: the funnel report's coverage section ----
test("the funnel report's coverage section: after the committee section, this folder's code, reads only", () => {
  const w = wfJson("funnel-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const next = nextIn(w);
  assert.deepEqual(next("Committee section"), ["Find target accounts"]);
  assert.deepEqual([next("Any targets?", 0), next("Any targets?", 1), next("Read coverage contacts")], [["Contacts of targets"], ["Coverage section"], ["Coverage section"]]);
  assert.equal(by["Coverage section"].parameters.jsCode, coverageCode(["coverage_reads_glue.js", "coverage_report_glue.js"], false));
  for (const n of reachIn(w, "Committee section")) assert.equal(isWriteNode(by[n]), false, n);
  assert.equal(by["Read captured"], undefined, "the report reads no capture");
  assert.equal(JSON.stringify(by["Coverage contact reads"].parameters).includes("idProperty"), false, "by id only: no provider lookups");
});

test("glue: the coverage section counts what is stored (= coverageReport), and a failed read costs only this section", () => {
  const by = Object.fromEntries(wfJson("funnel-workflow.json").nodes.map((n) => [n.name, n]));
  const fx = coverageProvider(fixtureText);
  const w = applyCoverage(seededWorld(), planCoverage({ ...seededWorld(), provider: fx, now: NOW }));
  w.companies.push({ id: "99", properties: { domain: "realco-planted.com", name: "x", abm_target: "true" } });
  const o = { "Run settings": { now: NOW }, "Committee section": { markdown: "# Funnel", committee: { x: 1 } } };
  o["Find target accounts"] = { statusCode: 200, body: { total: w.companies.length, results: w.companies } };
  o["Target ids"] = runCode(by["Target ids"].parameters.jsCode, o)[0];
  o["Contacts of targets"] = { statusCode: 200, body: { results: o["Target ids"].ids.map((id) => ({ from: { id }, to: (w.companyContacts[id] || []).map((t) => ({ toObjectId: Number(t) })) })) } };
  const reads = runCode(by["Coverage contact reads"].parameters.jsCode, o);
  o["Coverage contact reads"] = reads;
  o["Read coverage contacts"] = reads.map((r) => ({ statusCode: 200, body: { results: w.contacts.filter((c) => r.body.inputs.some((i) => i.id === c.id)) } }));
  const out = runCode(by["Coverage section"].parameters.jsCode, o)[0];
  const want = coverageReport({ ...w, now: NOW });
  assert.deepEqual({ ...out.coverage, search_total: undefined, truncated: undefined }, { ...want, search_total: undefined, truncated: undefined });
  assert.equal(out.coverage.skipped_non_demo, 1);
  assert.deepEqual(recountCoverage(out.coverage_stored), want, "the rows it read, recounted in SQL");
  assert.equal(JSON.stringify(out).includes("planted"), false);
  assert.equal(out.committee.x, 1, "earlier sections passed on unchanged");
  assert.match(out.markdown, /^# Funnel\n\n## Account coverage/);
  assert.match(out.coverage_summary, /^Account coverage: 6 target accounts/);
  const bad = runCode(by["Coverage section"].parameters.jsCode, { ...o, "Read coverage contacts": [{ statusCode: 502, body: {} }] })[0];
  assert.deepEqual([bad.coverage, bad.coverage_error, bad.markdown], [null, "Read coverage contacts: HubSpot answered 502", "# Funnel"]);
});

// ---- Task 10: the seed's mark mode ----
test("mark mode: { mark_targets } marks only demo companies on the asked domains, behind a write gate, and runs no job", () => {
  assert.deepEqual(coverageSettings({ mark_targets: ["WWW.A.coverage.example.com", "realco-planted.com", "a.coverage.example.com"] }, NOW),
    { mode: "mark_targets", write: true, now: NOW, now_iso: new Date(NOW).toISOString(), mark_targets: ["a.coverage.example.com"], refused: 1, cut: 0 });
  assert.equal(coverageSettings({ mark_targets: [] }, NOW).mode, "mark_targets", "asking to mark never runs the job");
  const w = wfJson("coverage-workflow.json");
  const world = seededWorld();
  world.companies = world.companies.map((c, i) => ({ ...c, properties: { ...c.properties, abm_target: i === 0 ? "true" : "" } }));
  const ask = [...COVERAGE_DOMAINS, "realco-planted.com", "nobody.coverage.example.com"];
  const run = (body) => {
    const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
    const outputs = { "Test run": { body } };
    outputs["Run settings"] = runCode(by["Run settings"].parameters.jsCode, outputs);
    assert.equal(evalExpr(by["Mark targets?"].parameters.conditions.conditions[0].leftValue, outputs, outputs["Run settings"][0]), true);
    const q = JSON.parse(evalExpr(by["Find companies to mark"].parameters.jsonBody, outputs));
    const values = q.filterGroups[0].filters[0].values;
    outputs["Find companies to mark"] = { statusCode: 200, body: { results: world.companies.filter((c) => values.includes(c.properties.domain)) } };
    outputs["Plan marks"] = runCode(by["Plan marks"].parameters.jsCode, outputs);
    return { values, plan: outputs["Plan marks"][0], gate: evalExpr(by["Marks?"].parameters.conditions.conditions[0].leftValue, outputs), outputs, by };
  };
  const r = run({ mark_targets: ask });
  assert.ok(!r.values.includes("realco-planted.com"), "a real domain is never searched for");
  assert.deepEqual([r.plan.updates.length, r.plan.already, r.plan.missing, r.plan.refused, r.gate], [5, 1, ["nobody.coverage.example.com"], 1, true]);
  assert.ok(r.plan.updates.every((u) => u.properties.abm_target === "true"));
  assert.match(JSON.stringify(JSON.parse(evalExpr(r.by["Mark targets"].parameters.jsonBody, r.outputs))), /"abm_target":"true"/);
  assert.equal(run({ mark_targets: ask, dry_run: true }).gate, false, "a dry run marks nothing");
  const sum = runCode(r.by["Marks summary"].parameters.jsCode, { ...r.outputs, "Mark targets": { status: "COMPLETE" } })[0];
  assert.match(sum.summary, /^Mark target accounts: 7 demo domains asked \(1 non-demo refused\), 6 companies found, 5 marked, 1 already marked, 1 not found\.$/);
});

// ---- Task 10: the live script's offline plan and the AE pages ----
const live = require("./coverage_live.js");

test("coverage_live.js models the seeded world the tests use, and its demo story matches the fixture-world test", () => {
  const strip = (w) => ({ ...w, contacts: w.contacts.map((c) => ({ ...c, properties: { ...c.properties, createdate: undefined } })) });
  assert.deepEqual(strip(live.expectedWorld(NOW)), strip(seededWorld()));
  const x = live.demoRuns();
  assert.equal(x.later - x.now, 91 * DAY);
  assert.ok(x.now < live.FIXTURE_LATER && x.later >= live.FIXTURE_LATER, "run 1 before the fixture's later date, run 4 on or after it");
  assert.deepEqual([x.p2.counts.changes, x.p5.counts.changes], [0, 0]);
  assert.deepEqual(x.requests.map((r) => [r.status, r.changed]), [[200, true], [200, true]]);
  assert.deepEqual(live.statusesOf(x.p4)["ostlerby.coverage.example.com"], "filled,filled,left");
});

test("coverage_live.js plan: offline, run 1's expected seat outcomes, run 2 writes nothing, the fixture's date", () => {
  const out = require("node:child_process").execFileSync(process.execPath, [path.join(__dirname, "coverage_live.js"), "plan"], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.match(out, /^offline clock: run 1 at 2026-12-07T04:00:00\.000Z, run 4 at 2027-03-08T04:00:00\.000Z/);
  assert.match(out, /live run 1 must run before that date \(or pass a \{ "now" \} before it\)/);
  assert.match(out, /\nrun 1: 6 target accounts; seats 13 filled, 2 unverified, 0 requested, 0 left, 3 gap \(3 fully covered\); 10 contacts added/);
  assert.match(out, /\n {2}grisholt {5}sdr {12}gap, filled, gap\n/);
  assert.match(out, /\nrun 2 writes nothing: 0 changes, 0 events\n/);
  assert.match(out, /\nevery seat status appears across runs 1, 3 and 4: yes \(filled, unverified, requested, left, gap\)\n/);
  const src = fs.readFileSync(path.join(__dirname, "coverage_live.js"), "utf8");
  const planSrc = src.slice(src.indexOf("function plan()"), src.indexOf("// ---- network ----"));
  assert.equal(/connect\(|env\.js|fetch\(/.test(planSrc), false, "plan reads no .env and calls nothing");
  assert.match(src, /"x-capture-key": captureKey/, "the capture is called with the key's hash");
  assert.match(src, /createHash\("sha256"\)\.update\(key\)/);
});

test("the AE pages: one per queue from the fixture world, every status at least once across them, reads only, clean words", () => {
  const { renderAll } = require("./coverage_page.js");
  const pages = renderAll();
  assert.deepEqual(Object.keys(pages), ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr"]);
  const seen = new Set();
  for (const [q, html] of Object.entries(pages)) {
    assert.match(html, new RegExp(`<title>Account Coverage: ${q}</title>`));
    assert.match(html, /<meta name="viewport"/);
    assert.match(html, /<details><summary>Org chart: /, `${q}: an org chart under each account`);
    for (const m of html.matchAll(/<td><span class="st st-(\w+)">/g)) seen.add(m[1]);
    assert.equal(html.includes("planted"), false);
    // the committed page is this render (node coverage_page.js)
    assert.equal(fs.readFileSync(path.join(__dirname, "coverage-pages", `${q}.html`), "utf8").replace(/\r\n/g, "\n"), html, `${q}: run node coverage_page.js`);
  }
  assert.deepEqual([...seen].sort(), [...COVERAGE.statusOrder].sort(), "filled, unverified, requested, left and gap each appear in a seat cell");
  assert.match(pages.sdr, /Open: Grisholt Foods economic buyer \(requested\), Grisholt Foods compliance owner \(gap\)\./);
  assert.match(pages.enterprise_ae, /Edda Kowalczyk \(left\)/);
  const src = fs.readFileSync(path.join(__dirname, "coverage_page.js"), "utf8");
  assert.equal(/fetch\(|env\.js|https?:\/\//.test(src), false, "the page builder calls nothing");
  const { scan, loadWords } = require("./words_check.js");
  const words = loadWords(process.env.CRM_BANNED_WORDS || "/mnt/c/Users/Manveen/.config/hubspot-crm/banned-words.txt");
  if (words !== null) assert.equal(scan(Object.keys(pages).map((q) => path.join(__dirname, "coverage-pages", `${q}.html`)), words).length, 0);
});

// ---- porting: seats defined by title words (another seller's seats.json) ----
test("seats file: the demo seats.json is valid; unknown keys, a bad regex, a seat with no rule and bad values are clear errors", () => {
  const { validateSeats } = require("./coverage.js");
  assert.deepEqual(validateSeats(require("./seats.json")), []);
  const ok = { id: "x_owner", label: "X owner", role: "DECISION_MAKER", rule: "x", match: [{ title_any: ["\\bx\\b"] }] };
  assert.deepEqual(validateSeats([ok]), []);
  const errs = (seat) => validateSeats([seat]).join(" | ");
  assert.match(errs({ ...ok, colour: "red" }), /seat x_owner: unknown key "colour"/);
  assert.match(errs({ ...ok, match: [{ title_any: ["x"], titles: ["y"] }] }), /seat x_owner, match 1: unknown key "titles"/);
  assert.match(errs({ ...ok, match: [{ title_any: ["(unclosed"] }] }), /seat x_owner, match 1: title_any "\(unclosed" is not a valid regex/);
  assert.match(errs({ ...ok, match: [{ title_any: ["x"], title_none: ["[z"] }] }), /title_none "\[z" is not a valid regex/);
  assert.match(errs({ ...ok, match: [] }), /seat x_owner: no rule \(match needs at least one entry\)/);
  assert.match(errs({ ...ok, match: undefined }), /seat x_owner: no rule/);
  assert.match(errs({ ...ok, match: [{ min_seniority: "director" }] }), /seat x_owner, match 1: no rule \(give role or title_any\)/);
  assert.match(errs({ ...ok, match: [{ title_any: [] }] }), /title_any must be a non-empty list of regex strings/);
  assert.match(errs({ ...ok, match: [{ title_any: "x" }] }), /title_any must be a non-empty list of regex strings/);
  assert.match(errs({ ...ok, match: [{ title_any: ["x"], min_seniority: "boss" }] }), /min_seniority must be one of ic, manager, director, vp, exec/);
  assert.match(errs({ ...ok, match: [{ role: "KINGMAKER" }] }), /match 1: role "KINGMAKER" is not a HubSpot buying role/);
  assert.match(errs({ ...ok, role: "KINGMAKER" }), /seat x_owner: role "KINGMAKER" is not a HubSpot buying role/);
  assert.match(errs({ ...ok, match: [{ role: "DECISION_MAKER", functions: ["astrology"] }] }), /functions: "astrology" is not one of/);
  assert.match(errs({ ...ok, id: "X Owner" }), /seat "X Owner": id must be lowercase letters, digits and _/);
  assert.match(errs({ ...ok, label: "" }), /seat x_owner: label is required/);
  assert.match(validateSeats([ok, ok]).join(" | "), /seat x_owner: id used twice/);
  assert.match(validateSeats({}).join(" | "), /the seats file must be a non-empty JSON list of seats/);
  assert.match(validateSeats([]).join(" | "), /the seats file must be a non-empty JSON list of seats/);
});

const OTHER_SEATS = [
  { id: "it_owner", label: "IT owner", role: "DECISION_MAKER", rule: "the most senior IT title, director or above",
    match: [{ title_any: ["\\b(cio|cto)\\b", "information technology", "\\bit\\b"], title_none: ["assistant", "\\bto the\\b"], min_seniority: "director" }] },
  { id: "budget_owner", label: "Budget owner", role: "BUDGET_HOLDER", rule: "a finance title at VP or above",
    match: [{ title_any: ["financ", "\\bcfo\\b"], min_seniority: "vp" }] },
  { id: "legal_owner", label: "Legal owner", role: "LEGAL_AND_COMPLIANCE", rule: "a legal title with the legal buying role",
    match: [{ role: "LEGAL_AND_COMPLIANCE", title_any: ["counsel"] }] },
];

test("seats by title words: another seller's seats defined only by title_any, title_none and min_seniority", () => {
  const { useSeats } = require("./coverage.js");
  const demo = require("./seats.json");
  try {
    useSeats(OTHER_SEATS);
    assert.deepEqual(SEATS.map((s) => s.id), ["it_owner", "budget_owner", "legal_owner"]);
    assert.deepEqual(seatOf("Chief Information Officer"), [], "no title word matched: information officer is not 'information technology'");
    assert.deepEqual(seatOf("CIO"), ["it_owner"]);
    assert.deepEqual(seatOf("Director of Information Technology"), ["it_owner"], "case-insensitive");
    assert.deepEqual(seatOf("Head of IT"), ["it_owner"], "head is director level");
    assert.deepEqual(seatOf("IT Manager"), [], "manager is below min_seniority director");
    assert.deepEqual(seatOf("Executive Assistant to the CIO"), [], "title_none wins");
    assert.deepEqual(seatOf("VP Finance"), ["budget_owner"]);
    assert.deepEqual(seatOf("Finance Director"), [], "director is below vp");
    assert.deepEqual(seatOf("General Counsel"), ["legal_owner"], "role and title words both required");
    assert.deepEqual(seatOf("Head of Legal"), [], "the role fits but no title word");
    assert.deepEqual(seatOf("Sales Manager", 500, { hs_buying_role: "DECISION_MAKER" }), [], "a stored role alone fills no title-word seat");
    assert.match(seatsOf(ct("1", "a@x.example.com", "CTO"), co(500)).why, /^it_owner: title matches \/\\b\(cio\|cto\)\\b\/, exec \(title words\)$/);
    assert.deepEqual(newContactProps({ email: "a@x.example.com", jobtitle: "CTO", email_status: "valid" }, ["it_owner"], NOW).hs_buying_role, "DECISION_MAKER;INFLUENCER",
      "the seat's role plus feature 10's title rule (builder call 2)");
    assert.throws(() => useSeats([{ id: "bad" }]), /seats file: seat bad: label is required/);
    assert.deepEqual(SEATS.map((s) => s.id), ["it_owner", "budget_owner", "legal_owner"], "a bad file changes nothing");
  } finally {
    useSeats(demo);
  }
  assert.deepEqual(SEATS.map((s) => s.id), ["economic_buyer", "operational_owner", "compliance_owner"]);
  assert.deepEqual(seatOf("VP of Sales"), ["operational_owner"], "the demo seats are back");
});

// ---- porting: an opt-in allowlist of target account domains in place of the demo guard ----
test("allowlist file: one domain per line, comments and blanks dropped, www and case folded; bad lines and an empty list are errors", () => {
  const { parseAllowlist } = require("./coverage.js");
  assert.deepEqual(parseAllowlist("# targets\nAlpha.test\r\n\nwww.beta.test  # note\nalpha.test\n"), { domains: ["alpha.test", "beta.test"], errors: [] });
  assert.deepEqual(parseAllowlist("alpha.test\nhttps://beta.test\nsam@gamma.test\nno-dot\ntwo words.test\n").errors, [
    'line 2: "https://beta.test" is not a bare domain (one per line, like acme.com)',
    'line 3: "sam@gamma.test" is not a bare domain (one per line, like acme.com)',
    'line 4: "no-dot" is not a bare domain (one per line, like acme.com)',
    'line 5: "two words.test" is not a bare domain (one per line, like acme.com)',
  ]);
  assert.deepEqual(parseAllowlist("# nothing\n\n").errors, ["the allowlist has no domains"]);
});

test("scope: the demo guard by default (COVERAGE.allow is null, as deployed); the plan says which mode it ran in", () => {
  const { scopeLine } = require("./coverage.js");
  assert.equal(COVERAGE.allow, null, "the n8n workflows keep the demo guard");
  const p = plan(coverageWorld());
  assert.deepEqual(p.scope, { mode: "demo", domains: 0 });
  assert.equal(scopeLine(p.scope), "scope: demo guard (only example.com companies and contacts are read into writes)");
  assert.equal(scopeLine({ mode: "allowlist", domains: 2 }), "scope: allowlist, 2 domains (only those companies, and contacts with an email at one of them, are read into writes; the demo guard is off)");
});

test("scope: with an allowlist only its domains and contacts emailed at them are read into writes; the rest is skipped and counted", () => {
  const allow = ["realco-planted.com", D("alder")];
  const p = plan(coverageWorld(), NOW, { allow });
  assert.deepEqual(p.scope, { mode: "allowlist", domains: 2 });
  assert.deepEqual(p.accounts.map((a) => a.domain), [D("alder"), "realco-planted.com"]);
  assert.deepEqual(p.skipped, { non_demo_companies: 3, non_demo_contacts: 1, non_demo_people: 0 }, "birch, cedar, dogwood are out; someone@realmail is out");
  assert.ok(!p.updates.some((u) => u.id === "2103"), "a contact emailed outside the allowlist is never written");
  assert.ok(p.updates.some((u) => u.id === "2601"), "a listed non-example.com company's contact is in scope");
  assert.deepEqual(p.accounts[1].seats.economic_buyer.holders, ["2601"]);
  assert.match(coverageSummary(p, "x"), /skipped 3 out-of-scope companies, 1 out-of-scope contacts, 0 out-of-scope people\.$/);
  assert.match(coverageSummary(plan(coverageWorld()), "x"), /skipped 1 non-demo companies/, "demo wording unchanged");
  const people = plan(coverageWorld(), NOW, { allow: [D("dogwood")] });
  assert.equal(people.skipped.non_demo_people, 1, "a provider person emailed outside the list is never created");
  assert.throws(() => plan(coverageWorld(), NOW, { allow: [] }), /an empty allowlist/);
  const w = coverageWorld();
  const real = w.companies.find((c) => c.id === "26");
  assert.deepEqual(accountCoverage(real, [w.contacts.find((c) => c.id === "2601")], NOW).seats.economic_buyer.holders, [], "demo guard by default");
  assert.deepEqual(accountCoverage(real, [w.contacts.find((c) => c.id === "2601")], NOW, ["realco-planted.com"]).seats.economic_buyer.holders, ["2601"]);
});

test("a provider built from rows (a people list): person defaults to the email, domain to the email's; strict means no verdict on an unknown email", () => {
  const rows = [{ email: "Ana@Alpha.test", firstname: "Ana", jobtitle: "CIO", email_status: "valid" }, { email: "bo@beta.test", domain: "beta.test", jobtitle: "CFO" }];
  const px = coverageProvider(rows, { strict: true });
  assert.deepEqual(px.findPeople("alpha.test", NOW).map((p) => [p.email, p.email_status]), [["ana@alpha.test", "valid"]]);
  assert.equal(px.findPeople("beta.test", NOW)[0].email_status, "unknown");
  assert.equal(px.verifyEmail("ana@alpha.test", NOW).status, "valid");
  assert.equal(px.verifyEmail("nobody@alpha.test", NOW), null, "strict: an email the list does not hold has no verdict");
  assert.deepEqual(px.currentCompany("ana@alpha.test", NOW), { domain: "alpha.test", email: "ana@alpha.test" });
  assert.equal(px.currentCompany("nobody@alpha.test", NOW), null);
  assert.equal(coverageProvider(rows).verifyEmail("nobody@alpha.test", NOW).status, "unknown", "not strict: as the fixture answers");
});

test("a recheck the provider has no verdict on writes nothing, and is counted apart from the emails rechecked", () => {
  const w = coverageWorld();
  const quiet = { ...provider, verifyEmail: (e, at) => (e === `sol@${D("alder")}` ? null : provider.verifyEmail(e, at)) };
  const p = planCoverage({ ...w, provider: quiet, now: NOW });
  const q = plan(coverageWorld());
  assert.equal(p.counts.no_verdict, 1);
  assert.equal(p.counts.rechecked, q.counts.rechecked - 1);
  assert.equal(q.counts.no_verdict, 0);
  const sol = p.updates.find((u) => u.id === "2102");
  assert.equal(sol?.properties.email_status, undefined, "no status written");
  assert.equal(sol?.properties.email_checked_at, undefined, "and no checked time: it was not checked");
});
