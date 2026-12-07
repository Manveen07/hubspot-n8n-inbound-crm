// Account coverage (feature 11): pure functions, no I/O.
// deploy.py pastes hygiene.js's rules, committee.js's, `const COVERAGE_SEATS = <seats.json>;`, this file, the provider and one glue
// file into one Code node. Private helpers here are prefixed cv: they share that node with hygiene.js and committee.js.
// Design: docs/specs/2026-12-05-account-coverage-design.md. Seats: seats.json.

/* global titleRole, parseRoles, isDemoDomain, isDemoEmail, functionOf, COVERAGE_SEATS */
// feature 10's title rule and demo guard. In n8n hygiene.js and committee.js sit above this file in the same Code node, so
// titleRole is defined and the requires below never run; in Node (the tests) they load the files.
const CVC = typeof titleRole === "function"
  ? { titleRole, parseRoles, isDemoDomain, isDemoEmail, functionOf }
  : { ...require("./hygiene.js"), ...require("./committee.js") };
const SEATS = typeof COVERAGE_SEATS !== "undefined" ? COVERAGE_SEATS : require("./seats.json");

const COVERAGE = {
  targetField: "abm_target", // the company checkbox that marks a target account (Task 11 may switch it to hs_is_target_account)
  verifiedDays: 90, // a valid email checked longer ago than this is stale
  maxCreates: 20, // contacts the job may create per run
  maxRechecks: 50, // emails rechecked per run, oldest first
  smallCompany: 200, // under this many staff (numberofemployees) a founder is the economic buyer
  statusOrder: ["filled", "unverified", "requested", "left", "gap"],
  emailStatuses: ["valid", "invalid", "catch_all", "unknown"],
  seatSources: ["title_rule", "enrichment", "rep"],
  targets: ["abm", "sequence", "signals"],
  jobPrefix: "Set by the coverage job: ",
  aeQueues: ["enterprise_ae", "midmarket_ae", "smb_ae"],
  fallbackQueue: "sdr", // an unowned target account shows under sdr
};
const CV_DAY = 864e5;

function cvStr(v) {
  return typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v).trim();
}

function cvProp(x, k) {
  return cvStr(x?.properties?.[k]);
}

function cvEmail(x) {
  return cvProp(x, "email").toLowerCase();
}

// "a;b" or ["b", "a"] -> sorted unique lowercase ids
function cvList(v) {
  const parts = Array.isArray(v) ? v : cvStr(v).split(";");
  return [...new Set(parts.map((x) => cvStr(x).toLowerCase()).filter(Boolean))].sort();
}

function cvTime(v) {
  const s = cvStr(v);
  if (!s) return NaN;
  return /^\d+$/.test(s) ? Number(s) : Date.parse(s);
}

// ---- seats ----
// roles for the seat rule: the stored hs_buying_role when there is one (any source), else feature 10's title rule
function cvRoles(contact) {
  const stored = CVC.parseRoles(cvProp(contact, "hs_buying_role"));
  if (stored.length) return { roles: stored, from: "stored role" };
  const t = CVC.titleRole(cvProp(contact, "jobtitle"));
  return { roles: t.role ? [t.role] : [], from: "title rule" };
}

function cvClauseFits(clause, roles, fn, staff) {
  if (!roles.includes(clause.role)) return false;
  if (clause.functions && !clause.functions.includes(fn)) return false;
  if (clause.smallCompany && !(staff < COVERAGE.smallCompany)) return false; // an unknown staff count is not small
  return true;
}

/** @returns {{ seats: string[], why: string }} the seats this contact holds at this company */
function seatsOf(contact, company) {
  if (cvProp(contact, "committee_seat_source") === "rep") return { seats: cvList(cvProp(contact, "committee_seat")), why: "set by a rep" };
  const { roles, from } = cvRoles(contact);
  const fn = CVC.functionOf(cvProp(contact, "jobtitle"));
  const raw = cvProp(company, "numberofemployees");
  const staff = raw === "" ? NaN : Number(raw);
  const seats = [];
  const why = [];
  for (const seat of SEATS) {
    const hit = seat.match.find((c) => cvClauseFits(c, roles, fn, staff));
    if (!hit) continue;
    seats.push(seat.id);
    const extra = [hit.functions ? `function ${fn}` : "", hit.smallCompany ? `${staff} staff` : ""].filter(Boolean).join(", ");
    why.push(`${seat.id}: ${hit.role}${extra ? `, ${extra}` : ""} (${from})`);
  }
  return { seats: seats.sort(), why: why.join("; ") };
}

// ---- email ----
function isVerified(contact, now = Date.now()) {
  return emailState(contact, now) === "verified";
}

/** @returns {"verified"|"stale"|"catch_all"|"invalid"|"unknown"} */
function emailState(contact, now = Date.now()) {
  const s = cvProp(contact, "email_status");
  if (s === "valid") {
    const t = cvTime(cvProp(contact, "email_checked_at"));
    return Number.isFinite(t) && now - t <= COVERAGE.verifiedDays * CV_DAY ? "verified" : "stale";
  }
  return s === "catch_all" || s === "invalid" ? s : "unknown";
}

// ---- seat status ----
// holders: the contacts in the seat now (people who left are not holders)
function seatStatus(holders, { requested = false, left = false, now = Date.now() } = {}) {
  if (holders.some((c) => isVerified(c, now))) return "filled";
  if (holders.length) return "unverified";
  if (requested) return "requested";
  if (left) return "left";
  return "gap";
}

function cvLeft(contact) {
  return cvProp(contact, "job_change") === "left";
}

/** contacts: the company's contacts. Non-demo contacts are not read. */
function accountCoverage(company, contacts, now = Date.now()) {
  const requested = cvList(cvProp(company, "coverage_requested"));
  const demo = contacts.filter((c) => CVC.isDemoEmail(cvEmail(c)));
  const seats = {};
  for (const seat of SEATS) {
    const holders = demo.filter((c) => !cvLeft(c) && seatsOf(c, company).seats.includes(seat.id));
    const left = demo.filter((c) => cvLeft(c) && cvList(cvProp(c, "former_seat")).includes(seat.id));
    seats[seat.id] = {
      status: seatStatus(holders, { requested: requested.includes(seat.id), left: left.length > 0, now }),
      holders: holders.map((c) => String(c.id)),
      left: left.map((c) => String(c.id)),
    };
  }
  return { seats };
}

// ---- reporting lines ----
function cvCompanyId(contact) {
  return cvStr(contact?.company_id ?? contact?.properties?.associatedcompanyid);
}

/** the manager's email when the manager is a contact at the same company (and not the person), else "" */
function cleanReportsTo(contact, byEmail) {
  const m = cvProp(contact, "reports_to_email").toLowerCase();
  if (!m || m === cvEmail(contact)) return "";
  const boss = byEmail[m];
  return boss && cvCompanyId(boss) === cvCompanyId(contact) ? m : "";
}

// contacts: the people to chart; all: every contact the run read (to look managers up). Loops are broken at read time only.
function orgChart(contacts, all = contacts) {
  const byEmail = Object.fromEntries(all.map((c) => [cvEmail(c), c]));
  const up = {};
  let manager_unknown = 0;
  let loops_broken = 0;
  for (const c of contacts) {
    const raw = cvProp(c, "reports_to_email").toLowerCase();
    const m = cleanReportsTo(c, byEmail);
    if (m) up[cvEmail(c)] = m;
    else if (raw && raw === cvEmail(c)) loops_broken += 1; // reports to themselves: a loop of one
    else if (raw) manager_unknown += 1;
  }
  // every person has at most one manager, so each loop is a cycle: drop the edge out of its lowest email
  const state = {};
  for (const start of Object.keys(up).sort()) {
    const path = [];
    let e = start;
    while (e && !state[e]) {
      state[e] = 1;
      path.push(e);
      e = up[e];
    }
    if (e && state[e] === 1) {
      const cycle = path.slice(path.indexOf(e));
      delete up[[...cycle].sort()[0]];
      loops_broken += 1;
    }
    for (const p of path) state[p] = 2;
  }
  const emails = contacts.map(cvEmail);
  const edges = emails.filter((e) => up[e]).sort().map((e) => ({ from: e, to: up[e] }));
  return { roots: emails.filter((e) => !up[e]).sort(), edges, manager_unknown, loops_broken };
}

if (typeof module !== "undefined")
  module.exports = {
    COVERAGE, SEATS, seatsOf, isVerified, emailState, seatStatus, accountCoverage, cleanReportsTo, orgChart,
  };
