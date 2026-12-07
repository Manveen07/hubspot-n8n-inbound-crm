// Live check for account coverage (feature 11). For now it holds only the offline SQL recount of the funnel report's
// coverage section; the network subcommands (plan, seed, request, check) come with the workflows (build plan, Task 10).
// Nothing runs at require time: the unit tests require this file for `recountCoverage`.
const fs = require("node:fs");
const path = require("node:path");
const { COVERAGE, SEATS } = require("./coverage.js");

const DAY = 864e5;

function ms(v) {
  const s = v === null || v === undefined ? "" : String(v).trim();
  if (!s) return null;
  const t = /^\d+$/.test(s) ? Number(s) : Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

// ---- the SQL recount of the report's coverage section, from the rows a report read (coverageStored) ----
function recountCoverage(stored) {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE params(now INT, verified_ms INT, window_ms INT); CREATE TABLE companies(id TEXT, demo INT, target INT, requested TEXT);
    CREATE TABLE company_contacts(company_id TEXT, contact_id TEXT);
    CREATE TABLE contacts(id TEXT, demo INT, seats TEXT, job_change TEXT, former_seat TEXT, email_status TEXT, checked_at INT, created_at INT, role_source TEXT);
    CREATE TABLE seat_names(seat TEXT); CREATE TABLE status_names(st TEXT);`);
  const ins = (sql, rows) => { const st = db.prepare(sql); for (const r of rows) st.run(...r); };
  const low = (v) => String(v ?? "").trim().toLowerCase();
  ins("INSERT INTO params VALUES (?, ?, ?)", [[stored.now, COVERAGE.verifiedDays * DAY, COVERAGE.reportDays * DAY]]);
  ins("INSERT INTO companies VALUES (?, ?, ?, ?)", stored.companies.map((c) => [String(c.id), c.demo ? 1 : 0, c.target ? 1 : 0, c.demo ? low(c.coverage_requested) : ""]));
  ins("INSERT INTO company_contacts VALUES (?, ?)", Object.entries(stored.company_contacts || {}).flatMap(([k, vs]) => vs.map((v) => [String(k), String(v)])));
  ins("INSERT INTO contacts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", stored.contacts.map((c) => (c.demo
    ? [String(c.id), 1, low(c.committee_seat), low(c.job_change), low(c.former_seat), low(c.email_status), ms(c.email_checked_at), ms(c.createdate), low(c.buying_role_source)]
    : [String(c.id), 0, "", "", "", "", null, null, ""])));
  ins("INSERT INTO seat_names VALUES (?)", SEATS.map((s) => [s.id]));
  ins("INSERT INTO status_names VALUES (?)", COVERAGE.statusOrder.map((s) => [s]));
  const rows = db.prepare(fs.readFileSync(path.join(__dirname, "coverage_recount.sql"), "utf8")).all();
  const v = Object.fromEntries(rows.map((r) => [r.k, Number(r.v)]));
  return {
    target_accounts: v.target_accounts,
    seats: Object.fromEntries(COVERAGE.statusOrder.map((s) => [s, v[`seat:${s}`]])),
    fully_covered: v.fully_covered,
    added_by_enrichment: v.added_by_enrichment,
    left_people: v.left_people,
    rechecked: v.rechecked,
    skipped_non_demo: v.skipped_non_demo,
  };
}

module.exports = { recountCoverage };
