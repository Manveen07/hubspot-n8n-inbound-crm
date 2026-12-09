// Run: node --test
// The offline coverage tool (coverage_offline.js): another seller's CRM exports in, coverage and a plan out, nothing written.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { SEATS } = require("./coverage.js");
const { runOffline, mapRows, statusOf, COLUMNS } = require("./coverage_offline.js");
const { demoRuns, statusesOf, DEMO_NOW } = require("./coverage_live.js");

const NOW = Date.UTC(2026, 11, 9, 4, 0, 0);
const EX = path.join(__dirname, "examples", "coverage");
const read = (f) => fs.readFileSync(path.join(EX, f), "utf8");
const csvRows = (text) => require("./coverage_provider.js").cvParseCsv(text);

// a made-up other seller: seats from title words only, accounts on reserved .test domains
const OTHER_SEATS = [
  { id: "it_owner", label: "IT owner", role: "DECISION_MAKER", rule: "the most senior IT title, director or above",
    match: [{ title_any: ["\\b(cio|cto)\\b", "information technology", "\\bit\\b"], title_none: ["assistant"], min_seniority: "director" }] },
  { id: "budget_owner", label: "Budget owner", role: "BUDGET_HOLDER", rule: "a finance title at VP or above",
    match: [{ title_any: ["financ", "\\bcfo\\b"], min_seniority: "vp" }] },
  { id: "legal_owner", label: "Legal owner", role: "LEGAL_AND_COMPLIANCE", rule: "a counsel title",
    match: [{ title_any: ["counsel"] }] },
];
const COMPANIES = [
  "Record ID,Company name,Company Domain Name,Number of Employees,Company owner",
  "1,Alpha Works,alpha.test,400,Dana Reyes",
  "2,Beta Labs,www.beta.test,80,Lee Park",
  "3,Gamma Co,gamma.test,50,Dana Reyes",
  "4,Demo Inc,demo.coverage.example.com,10,",
].join("\n");
const CONTACTS = [
  "Record ID,First Name,Last Name,Email,Job Title,Associated Company ID",
  "11,Ana,Silva,ana@alpha.test,CIO,1",
  "12,Ben,Okoro,ben@alpha.test,IT Manager,1",
  "13,Cy,Doe,cy@mailbox-planted.test,VP Finance,1",
  "21,Dee,Lam,dee@beta.test,Head of IT,",
  "31,Eve,Ng,eve@gamma.test,CFO,3",
].join("\n");
const PEOPLE = [
  "Full Name,Title,Email,Domain,Email Status,Manager Email",
  "Ana Silva,CIO,ana@alpha.test,alpha.test,deliverable,",
  "Fay Wu,VP Finance,fay@alpha.test,alpha.test,valid,ana@alpha.test",
  "Gus Hart,Finance Director,gus@alpha.test,alpha.test,valid,",
  "Hal Ito,Chief Financial Officer,hal@beta.test,beta.test,catch-all,",
  "Ivy Roe,VP Finance,ivy@mailbox-planted.test,beta.test,valid,",
  "Dee Lam,Head of IT,dee@beta.test,gamma.test,valid,",
].join("\n");
const ALLOW = "# the seller's target accounts\nalpha.test\nbeta.test\n";
const other = (extra = {}) => runOffline({ seats: OTHER_SEATS, companiesCsv: COMPANIES, contactsCsv: CONTACTS, peopleCsv: PEOPLE, allowText: ALLOW, now: NOW, ...extra });

test("demo fixture: the offline tool on examples/coverage plans what the nightly job's run 1 plans (same rules, same seats)", () => {
  const r = runOffline({ seats: require("./seats.json"), companiesCsv: read("companies.csv"), contactsCsv: read("contacts.csv"), peopleCsv: read("people.csv"), now: DEMO_NOW });
  const p1 = demoRuns().p1;
  assert.equal(r.lines[0], "scope: demo guard (only example.com companies and contacts are read into writes)");
  assert.deepEqual(statusesOf(r.plan), statusesOf(p1), "every account's seats after the plan = run 1's");
  assert.deepEqual(r.plan.creates.map((c) => c.email).sort(), p1.creates.map((c) => c.email).sort());
  assert.deepEqual(r.plan.skipped, { non_demo_companies: 0, non_demo_contacts: 0, non_demo_people: 0 });
  assert.deepEqual(Object.keys(r.files).filter((f) => f.startsWith("pages/")), ["pages/enterprise_ae.html", "pages/midmarket_ae.html", "pages/smb_ae.html", "pages/unowned.html"]);
  assert.deepEqual(SEATS.map((s) => s.id), ["economic_buyer", "operational_owner", "compliance_owner"]);
});

test("another seller: title-word seats, an allowlist, a people list; coverage, creates and updates as planned, nothing out of scope", () => {
  const r = other();
  assert.equal(r.lines[0], "scope: allowlist, 2 domains (only those companies, and contacts with an email at one of them, are read into writes; the demo guard is off)");
  assert.equal(r.lines[1], "clock: 2026-12-09T04:00:00.000Z");
  assert.equal(r.lines[2], "seats: 3 (it_owner, budget_owner, legal_owner)");
  assert.equal(r.lines[3], "read: 4 companies, 5 contacts (0 linked to no company in the file), 6 people");
  assert.equal(r.lines[4], "target accounts in scope: 2; skipped as out of scope: 2 companies, 1 contacts, 1 people");
  const cov = csvRows(r.files["coverage.csv"]);
  const row = (d, s) => cov.find((x) => x.domain === d && x.seat === s);
  assert.equal(cov.length, 6, "2 accounts x 3 seats");
  assert.deepEqual(Object.keys(cov[0]), ["owner", "account", "domain", "seat", "status", "holders", "why", "status_after_plan", "would_add"]);
  assert.deepEqual(row("alpha.test", "it_owner"), {
    owner: "Dana Reyes", account: "Alpha Works", domain: "alpha.test", seat: "it_owner", status: "unverified", holders: "Ana Silva <ana@alpha.test>",
    why: "Ana Silva: title matches /\\b(cio|cto)\\b/, exec (title words), email unknown", status_after_plan: "filled", would_add: "",
  });
  assert.deepEqual([row("alpha.test", "budget_owner").status, row("alpha.test", "budget_owner").status_after_plan, row("alpha.test", "budget_owner").would_add], ["gap", "filled", "fay@alpha.test"]);
  assert.equal(row("alpha.test", "legal_owner").why, "no contact fits: a counsel title");
  assert.deepEqual([row("beta.test", "it_owner").status, row("beta.test", "it_owner").holders, row("beta.test", "it_owner").status_after_plan], ["unverified", "Dee Lam <dee@beta.test>", "left"], "linked by email domain; the people list has Dee elsewhere");
  assert.deepEqual([row("beta.test", "budget_owner").status_after_plan, row("beta.test", "budget_owner").would_add], ["unverified", "hal@beta.test"], "catch-all: added unverified");
  const creates = csvRows(r.files["plan-creates.csv"]);
  assert.deepEqual(creates.map((c) => [c.email, c.committee_seat, c.hs_buying_role, c.email_status, c.targeting, c.reports_to_email]), [
    ["fay@alpha.test", "budget_owner", "BUDGET_HOLDER", "valid", "abm;sequence;signals", "ana@alpha.test"],
    ["hal@beta.test", "budget_owner", "BUDGET_HOLDER", "catch_all", "signals", ""],
  ]);
  const ups = csvRows(r.files["plan-updates.csv"]);
  const up = (email, prop) => ups.find((u) => u.email_or_domain === email && u.property === prop);
  assert.deepEqual([up("ana@alpha.test", "email_status").before, up("ana@alpha.test", "email_status").after], ["", "valid"]);
  assert.equal(up("ana@alpha.test", "committee_seat").after, "it_owner");
  assert.equal(up("dee@beta.test", "job_change").after, "left");
  assert.equal(up("dee@beta.test", "former_seat").after, "it_owner");
  assert.equal(up("ben@alpha.test", "email_status"), undefined, "Ben holds no seat: never rechecked");
  const all = JSON.stringify(r.files);
  for (const x of ["mailbox-planted", "gamma.test", "eve@", "demo.coverage"]) assert.equal(all.includes(x), false, `${x}: out of scope, in no output`);
  assert.deepEqual(Object.keys(r.files), ["coverage.csv", "plan-creates.csv", "plan-updates.csv", "pages/dana-reyes.html", "pages/lee-park.html"]);
  assert.match(r.files["pages/dana-reyes.html"], /<title>Account Coverage: Dana Reyes<\/title>/);
  assert.match(r.files["pages/dana-reyes.html"], /nothing was written to any CRM/);
  assert.equal(r.files["pages/dana-reyes.html"].includes("x-demo-key"), false, "no webhook section offline");
  assert.equal(r.files["pages/dana-reyes.html"].includes("Made-up"), false);
  assert.deepEqual(SEATS.map((s) => s.id), ["economic_buyer", "operational_owner", "compliance_owner"], "the demo seats are back after the run");
});

test("the same exports with no allowlist: the demo guard holds and only the example.com company is read", () => {
  const r = other({ allowText: null });
  assert.equal(r.lines[0], "scope: demo guard (only example.com companies and contacts are read into writes)");
  assert.equal(r.lines[4], "target accounts in scope: 1; skipped as not demo data: 3 companies, 0 contacts, 0 people");
  assert.deepEqual(csvRows(r.files["coverage.csv"]).map((x) => x.domain), ["demo.coverage.example.com", "demo.coverage.example.com", "demo.coverage.example.com"]);
  assert.equal(csvRows(r.files["plan-creates.csv"]).length, 0);
});

test("no people list: coverage now and the seat and targeting writes the export supports; nothing filled, nothing rechecked", () => {
  const r = other({ peopleCsv: null });
  assert.equal(r.lines[6], "no --people list: no gap can be filled, nobody is checked for a job change, no email is rechecked");
  assert.equal(csvRows(r.files["plan-creates.csv"]).length, 0);
  const ups = csvRows(r.files["plan-updates.csv"]);
  assert.deepEqual([...new Set(ups.map((u) => u.property))].sort(), ["committee_seat", "committee_seat_source", "targeting (after its event posts)"]);
  assert.match(r.lines[7], /0 emails rechecked \(2 not on the people list\)/);
});

test("a target column limits the accounts; a missing column, a bad allowlist and a bad seats file stop the run with a clear error", () => {
  const withTarget = COMPANIES.replace("Company owner", "Company owner,Target Account").replace("Dana Reyes\n", "Dana Reyes,Yes\n").replace("Lee Park", "Lee Park,").replace(/Dana Reyes$/m, "Dana Reyes,").replace(/,10,$/m, ",10,,");
  assert.equal(other({ companiesCsv: withTarget }).plan.counts.target_accounts, 1, "only Alpha is marked");
  assert.throws(() => other({ companiesCsv: "Record ID,Company name\n1,Alpha" }), /companies csv: missing column domain \(one of: Company Domain Name, Domain, Website URL, domain\)/);
  assert.throws(() => other({ contactsCsv: "Record ID,Name\n1,x" }), /contacts csv: missing column email/);
  assert.throws(() => other({ allowText: "alpha.test\nhttps://beta.test\n" }), /allowlist: line 2/);
  assert.throws(() => other({ seats: [{ id: "x", label: "X", role: "DECISION_MAKER", rule: "x", match: [{ title_any: ["(bad"] }] }] }), /seats file: seat x, match 1: title_any "\(bad" is not a valid regex/);
  assert.deepEqual(SEATS.map((s) => s.id), ["economic_buyer", "operational_owner", "compliance_owner"]);
});

test("columns: HubSpot's default export headers are accepted (one map), email statuses from enrichment tools are mapped", () => {
  assert.deepEqual(COLUMNS.companies.domain.headers[0], "Company Domain Name");
  assert.deepEqual([COLUMNS.contacts.email.headers[0], COLUMNS.contacts.jobtitle.headers[0], COLUMNS.contacts.hs_buying_role.headers[0], COLUMNS.contacts.company_id.headers[0]], ["Email", "Job Title", "Buying Role", "Associated Company ID"]);
  assert.deepEqual(mapRows("\uFEFFRECORD id,company domain name\n7,www.x.test\n", "companies").rows, [{ id: "7", domain: "www.x.test" }], "headers match whatever their case, a BOM is dropped");
  assert.deepEqual(["Valid", "deliverable", "Catch-all", "accept_all", "Invalid", "risky", ""].map(statusOf), ["valid", "valid", "catch_all", "catch_all", "invalid", "unknown", "unknown"]);
});

test("CLI: writes the files to --out and prints the scope first; bad arguments exit 2 with the usage; calls nothing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cov-offline-"));
  const f = (n, t) => (fs.writeFileSync(path.join(dir, n), t), path.join(dir, n));
  const args = ["--seats", f("seats.json", JSON.stringify(OTHER_SEATS)), "--companies", f("co.csv", COMPANIES), "--contacts", f("ct.csv", CONTACTS),
    "--people", f("pp.csv", PEOPLE), "--allow", f("allow.txt", ALLOW), "--now", "2026-12-09T04:00:00Z", "--out", path.join(dir, "out")];
  const run = spawnSync(process.execPath, [path.join(__dirname, "coverage_offline.js"), ...args], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout.split("\n")[0], /^scope: allowlist, 2 domains/);
  assert.equal(run.stdout.trimEnd().split("\n").at(-1), `wrote 5 files to ${path.join(dir, "out")}`);
  assert.deepEqual(fs.readdirSync(path.join(dir, "out")).sort(), ["coverage.csv", "pages", "plan-creates.csv", "plan-updates.csv"]);
  const bad = spawnSync(process.execPath, [path.join(__dirname, "coverage_offline.js"), "--seats", "x.json"], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--companies is required\nusage: node coverage_offline.js --seats/);
  const src = fs.readFileSync(path.join(__dirname, "coverage_offline.js"), "utf8");
  assert.equal(/fetch\(|env\.js|https?:\/\/|"node:(http|https|net|child_process)"/.test(src), false, "no network, no .env");
  const ignore = fs.readFileSync(path.join(__dirname, ".gitignore"), "utf8");
  assert.match(ignore, /^coverage-out\/$/m, "the default output folder is never committed");
});

test("PORTING.md: its example seats file is valid, and it names every column the tool needs", () => {
  const { validateSeats } = require("./coverage.js");
  const doc = fs.readFileSync(path.join(__dirname, "PORTING.md"), "utf8");
  const json = /```json\r?\n([\s\S]*?)```/.exec(doc)[1]; // \r?: a Windows checkout has CRLF line ends
  assert.deepEqual(validateSeats(JSON.parse(json)), []);
  for (const [kind, cols] of Object.entries(COLUMNS)) for (const [name, c] of Object.entries(cols)) if (c.required) assert.ok(c.headers.some((h) => doc.includes(`\`${h}\``)), `${kind}.${name}`);
  assert.match(doc, /node coverage_offline\.js --seats <seats\.json> --companies <companies\.csv> --contacts <contacts\.csv>/);
  assert.match(doc, /`--trust-association`/, "the flag is documented");
});

// ---- --trust-association: the CRM's company link keeps a contact emailed from a second domain ----
// Cy (13) is associated with Alpha but emails from mailbox-planted.test, which is on no allowlist. Kai (14) has no association
// and emails from the same off-list domain. Lou (15) is associated with Gamma, which is not allowed.
const TRUST_CONTACTS = CONTACTS + "\n14,Kai,Moss,kai@mailbox-planted.test,CFO,\n15,Lou,Fox,lou@mailbox-planted.test,CFO,3";
const trusted = (extra = {}) => other({ contactsCsv: TRUST_CONTACTS, trustAssociation: true, ...extra });

test("--trust-association off (the default): nothing changes; an associated contact on an off-list email is still skipped", () => {
  const r = other();
  assert.deepEqual(other({ trustAssociation: false }), r, "false = the flag left out");
  assert.equal(r.lines.some((l) => /association/i.test(l)), false, "the default summary does not mention the association");
  assert.equal(r.plan.counts.kept_by_association, 0);
  const d = other({ contactsCsv: TRUST_CONTACTS });
  assert.equal(d.lines[4], "target accounts in scope: 2; skipped as out of scope: 2 companies, 1 contacts, 1 people", "Cy skipped, as before");
  assert.equal(JSON.stringify(d.files).includes("mailbox-planted"), false);
});

test("--trust-association: an associated contact on an off-list email counts for its allowed company; the summary says how many", () => {
  const r = trusted();
  assert.match(r.lines[0], /^scope: allowlist, 2 domains .*; --trust-association: a contact the CRM associates with an allowed company is read whatever its email$/);
  assert.equal(r.lines[3], "read: 4 companies, 7 contacts (1 linked to no company in the file), 6 people", "Kai: no association, no company on his email's domain");
  assert.equal(r.lines[4], "target accounts in scope: 2; skipped as out of scope: 2 companies, 0 contacts, 1 people");
  assert.equal(r.lines[5], "kept by the CRM association: 1 contacts emailed outside the allowlist, counted for the allowed company they are associated with");
  assert.equal(r.plan.counts.kept_by_association, 1);
  const cov = csvRows(r.files["coverage.csv"]);
  const row = (d, s) => cov.find((x) => x.domain === d && x.seat === s);
  assert.deepEqual([row("alpha.test", "budget_owner").status, row("alpha.test", "budget_owner").holders], ["unverified", "Cy Doe <cy@mailbox-planted.test>"], "was a gap");
  assert.equal(row("alpha.test", "budget_owner").would_add, "", "the seat is held, so nobody is added for it");
  const all = JSON.stringify(r.files);
  for (const x of ["kai@", "lou@", "ivy@"]) assert.equal(all.includes(x), false, `${x}: not associated with an allowed company, in no output`);
  assert.equal(csvRows(r.files["plan-creates.csv"]).some((c) => !/@(alpha|beta)\.test$/.test(c.email)), false, "the flag never creates anyone on an off-list email");
});

test("--trust-association: no association, or one to a company not allowed, keeps nobody; the flag needs --allow", () => {
  const { planCoverage } = require("./coverage.js");
  const co = (id, domain) => ({ id, properties: { domain, abm_target: "true" } });
  const ct = (id, email) => ({ id, properties: { email, jobtitle: "CFO" } });
  const nobody = { findPeople: () => [], verifyEmail: () => null, currentCompany: () => null };
  const world = { companies: [co("1", "alpha.test")], contacts: [ct("13", "cy@mailbox-planted.test")], companyContacts: { 1: ["13"] }, provider: nobody, now: NOW, allow: ["alpha.test"] };
  for (const associated of [null, {}, { 13: ["2"] }]) {
    const p = planCoverage({ ...world, associated });
    assert.deepEqual([p.counts.kept_by_association, p.skipped.non_demo_contacts, Object.keys(p.accounts[0].people).length], [0, 1, 0], JSON.stringify(associated));
  }
  assert.equal(planCoverage({ ...world, associated: { 13: ["1"] } }).counts.kept_by_association, 1);
  const noEmail = trusted({ contactsCsv: CONTACTS.replace("cy@mailbox-planted.test", ""), peopleCsv: null });
  const held = csvRows(noEmail.files["coverage.csv"]).find((x) => x.domain === "alpha.test" && x.seat === "budget_owner");
  assert.deepEqual([noEmail.plan.counts.kept_by_association, held.status, held.holders], [1, "unverified", "Cy Doe <>"], "no email at all: kept by the link, never filled");
  assert.throws(() => planCoverage({ ...world, allow: null, associated: { 13: ["1"] } }), /needs an allowlist/);
  assert.throws(() => trusted({ allowText: null }), /--trust-association needs --allow/);
});

test("--trust-association with a people list: home on their own email's domain is not a job change; another company still is", () => {
  const stays = trusted({ peopleCsv: PEOPLE + "\nCy Doe,VP Finance,cy@mailbox-planted.test,,valid," });
  const cov = csvRows(stays.files["coverage.csv"]);
  const budget = cov.find((x) => x.domain === "alpha.test" && x.seat === "budget_owner");
  assert.deepEqual([budget.status, budget.status_after_plan], ["unverified", "filled"], "rechecked valid, not marked left");
  const ups = csvRows(stays.files["plan-updates.csv"]);
  assert.equal(ups.some((u) => u.email_or_domain === "cy@mailbox-planted.test" && u.property === "job_change"), false);
  const moved = trusted({ peopleCsv: PEOPLE + "\nCy Doe,VP Finance,cy@mailbox-planted.test,gamma.test,valid," });
  const up = csvRows(moved.files["plan-updates.csv"]).find((u) => u.email_or_domain === "cy@mailbox-planted.test" && u.property === "job_change");
  assert.equal(up?.after, "left", "the people list has them at another company");
});

test("CLI: --trust-association takes no value and prints the kept count; without --allow it exits 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cov-trust-"));
  const f = (n, t) => (fs.writeFileSync(path.join(dir, n), t), path.join(dir, n));
  const base = ["--seats", f("seats.json", JSON.stringify(OTHER_SEATS)), "--companies", f("co.csv", COMPANIES), "--contacts", f("ct.csv", TRUST_CONTACTS), "--now", "2026-12-09T04:00:00Z", "--out", path.join(dir, "out")];
  const run = spawnSync(process.execPath, [path.join(__dirname, "coverage_offline.js"), ...base, "--allow", f("allow.txt", ALLOW), "--trust-association"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^kept by the CRM association: 1 contacts emailed outside the allowlist/m);
  const bad = spawnSync(process.execPath, [path.join(__dirname, "coverage_offline.js"), "--trust-association", ...base], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--trust-association needs --allow/);
});
