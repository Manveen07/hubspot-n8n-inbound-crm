// Account coverage (feature 11): pure functions, no I/O.
// deploy.py pastes hygiene.js's rules, committee.js's, `const COVERAGE_SEATS = <seats.json>;`, this file, the provider and one glue
// file into one Code node. Private helpers here are prefixed cv: they share that node with hygiene.js and committee.js.
// Design: docs/specs/2026-12-05-account-coverage-design.md. Seats: seats.json.

/* global titleRole, parseRoles, isDemoDomain, isDemoEmail, functionOf, seniorityOf, HYGIENE, COMMITTEE, COVERAGE_SEATS */
// feature 10's title rule and demo guard. In n8n hygiene.js and committee.js sit above this file in the same Code node, so
// titleRole is defined and the requires below never run; in Node (the tests) they load the files.
const CVC = typeof titleRole === "function"
  ? { titleRole, parseRoles, isDemoDomain, isDemoEmail, functionOf, seniorityOf, HYGIENE, COMMITTEE }
  : { ...require("./hygiene.js"), ...require("./committee.js") };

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
  reportDays: 7, // the weekly report counts emails rechecked in this many days
  // scope: null = the demo guard (only example.com data is read into writes), as every deployed workflow runs. A list of
  // target account domains (parseAllowlist) replaces it: only those companies, and contacts emailed at one of them.
  allow: null,
};
const CV_DAY = 864e5;

// ---- the seats file (seats.json): validated on load; another seller swaps in their own with useSeats ----
// A seat: { id, label, role (the hs_buying_role a created holder gets), rule (plain words), match: [clause, ...] }; the first
// clause that fits gives the seat. A clause needs `role` or `title_any`, and every key it has must hold:
//   role           the contact's buying role (stored hs_buying_role, else feature 10's title rule) includes it
//   functions      functionOf(title) is one of these (hygiene.js functions)
//   smallCompany   true: the company has fewer than COVERAGE.smallCompany staff
//   title_any      the job title matches one of these regex sources (case-insensitive)
//   title_none     the job title matches none of these
//   min_seniority  seniorityOf(title) is at least this: ic < manager < director < vp < exec
const CV_SEAT_KEYS = ["id", "label", "role", "rule", "match"];
const CV_CLAUSE_KEYS = ["role", "functions", "smallCompany", "title_any", "title_none", "min_seniority"];
const CV_RANKS = ["ic", "manager", "director", "vp", "exec"]; // student and unknown rank below ic
const CV_RE = {};

function cvRe(src) {
  return CV_RE[src] || (CV_RE[src] = new RegExp(src, "i"));
}

function cvRank(sen) {
  return CV_RANKS.indexOf(sen);
}

/** @returns {string[]} what is wrong with a seats file (empty when it is valid) */
function validateSeats(list) {
  if (!Array.isArray(list) || !list.length) return ["the seats file must be a non-empty JSON list of seats"];
  const errors = [];
  const ids = new Set();
  const roles = CVC.COMMITTEE.roles;
  const fns = CVC.HYGIENE.functions;
  list.forEach((seat, i) => {
    if (!seat || typeof seat !== "object" || Array.isArray(seat)) return errors.push(`seat ${i + 1}: must be an object`);
    const id = cvStr(seat.id);
    const at = `seat ${/^[a-z][a-z0-9_]*$/.test(id) ? id : JSON.stringify(seat.id ?? i + 1)}`;
    const err = (m) => errors.push(`${at}: ${m}`);
    for (const k of Object.keys(seat)) if (!CV_SEAT_KEYS.includes(k)) err(`unknown key "${k}" (allowed: ${CV_SEAT_KEYS.join(", ")})`);
    if (!/^[a-z][a-z0-9_]*$/.test(id)) err("id must be lowercase letters, digits and _, starting with a letter");
    else if (ids.has(id)) err("id used twice");
    ids.add(id);
    if (!cvStr(seat.label)) err("label is required");
    if (!cvStr(seat.rule)) err("rule (the seat's rule in plain words) is required");
    if (!roles.includes(seat.role)) err(`role "${seat.role ?? ""}" is not a HubSpot buying role (${roles.join(", ")})`);
    if (!Array.isArray(seat.match) || !seat.match.length) return err("no rule (match needs at least one entry)");
    seat.match.forEach((c, j) => {
      const cerr = (m) => errors.push(`${at}, match ${j + 1}: ${m}`);
      if (!c || typeof c !== "object" || Array.isArray(c)) return cerr("must be an object");
      for (const k of Object.keys(c)) if (!CV_CLAUSE_KEYS.includes(k)) cerr(`unknown key "${k}" (allowed: ${CV_CLAUSE_KEYS.join(", ")})`);
      if (!("role" in c) && !("title_any" in c)) cerr("no rule (give role or title_any)");
      if ("role" in c && !roles.includes(c.role)) cerr(`role "${c.role}" is not a HubSpot buying role`);
      if ("functions" in c) {
        if (!Array.isArray(c.functions) || !c.functions.length) cerr(`functions must be a non-empty list of ${fns.join(", ")}`);
        else for (const f of c.functions) if (!fns.includes(f)) cerr(`functions: "${f}" is not one of ${fns.join(", ")}`);
      }
      if ("smallCompany" in c && typeof c.smallCompany !== "boolean") cerr("smallCompany must be true or false");
      for (const k of ["title_any", "title_none"]) {
        if (!(k in c)) continue;
        if (!Array.isArray(c[k]) || !c[k].length || c[k].some((x) => typeof x !== "string" || !x)) {
          cerr(`${k} must be a non-empty list of regex strings`);
          continue;
        }
        for (const src of c[k]) {
          try {
            new RegExp(src, "i");
          } catch {
            cerr(`${k} ${JSON.stringify(src)} is not a valid regex`);
          }
        }
      }
      if ("min_seniority" in c && !CV_RANKS.includes(c.min_seniority)) cerr(`min_seniority must be one of ${CV_RANKS.join(", ")}`);
    });
  });
  return errors;
}

function cvCheckedSeats(list) {
  const errors = validateSeats(list);
  if (errors.length) throw new Error(`seats file: ${errors.join("; ")}`);
  return list.map((s) => ({ ...s, match: s.match.map((c) => ({ ...c })) }));
}

const SEATS = cvCheckedSeats(typeof COVERAGE_SEATS !== "undefined" ? COVERAGE_SEATS : require("./seats.json"));

/** another seller's seats: validated (a bad file throws and changes nothing), then they replace SEATS in place */
function useSeats(list) {
  const next = cvCheckedSeats(list);
  SEATS.splice(0, SEATS.length, ...next);
  return SEATS;
}

// ---- scope: the demo guard, or an allowlist of target account domains (never both, and the plan says which) ----
function cvDomain(d) {
  return cvStr(d).toLowerCase().replace(/^www\./, "");
}

/** an allowlist file's text: one domain per line, `#` starts a comment */
function parseAllowlist(text) {
  const domains = new Set();
  const errors = [];
  cvStr(text).split(/\r?\n/).forEach((line, i) => {
    const raw = line.split("#")[0].trim();
    if (!raw) return;
    const d = cvDomain(raw);
    if (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) domains.add(d);
    else errors.push(`line ${i + 1}: ${JSON.stringify(raw)} is not a bare domain (one per line, like acme.com)`);
  });
  if (!domains.size && !errors.length) errors.push("the allowlist has no domains");
  return { domains: [...domains].sort(), errors };
}

// allow: null = the demo guard; a list of domains = only those. An empty list is an error, never "nothing in scope" by accident.
function cvScope(allow = COVERAGE.allow) {
  if (allow === null || allow === undefined) return { mode: "demo", domains: 0, domain: CVC.isDemoDomain, email: CVC.isDemoEmail };
  const set = new Set((Array.isArray(allow) ? allow : []).map(cvDomain).filter(Boolean));
  if (!set.size) throw new Error("scope: an empty allowlist; pass null for the demo guard or at least one domain");
  const at = (e) => cvStr(e).toLowerCase().split("@");
  return { mode: "allowlist", domains: set.size, domain: (d) => set.has(cvDomain(d)), email: (e) => at(e).length === 2 && !!at(e)[0] && set.has(at(e)[1]) };
}

/** the line every plan prints first: which scope it ran in */
function scopeLine(scope) {
  return scope.mode === "allowlist"
    ? `scope: allowlist, ${scope.domains} domain${scope.domains === 1 ? "" : "s"} (only those companies, and contacts with an email at one of them, are read into writes; the demo guard is off)`
    : "scope: demo guard (only example.com companies and contacts are read into writes)";
}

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

// x: { roles, fn, staff, title, sen }. Returns the title_any source that matched ("" when the clause has none), or null.
function cvClauseFits(clause, x) {
  if (clause.role && !x.roles.includes(clause.role)) return null;
  if (clause.functions && !clause.functions.includes(x.fn)) return null;
  if (clause.smallCompany && !(x.staff < COVERAGE.smallCompany)) return null; // an unknown staff count is not small
  if (clause.min_seniority && cvRank(x.sen) < cvRank(clause.min_seniority)) return null;
  if (clause.title_none && clause.title_none.some((src) => cvRe(src).test(x.title))) return null;
  if (!clause.title_any) return "";
  const hit = clause.title_any.find((src) => cvRe(src).test(x.title));
  return hit === undefined ? null : hit;
}

/** @returns {{ seats: string[], why: string }} the seats this contact holds at this company */
function seatsOf(contact, company) {
  if (cvProp(contact, "committee_seat_source") === "rep") return { seats: cvList(cvProp(contact, "committee_seat")), why: "set by a rep" };
  const { roles, from } = cvRoles(contact);
  const title = cvProp(contact, "jobtitle");
  const raw = cvProp(company, "numberofemployees");
  const x = { roles, fn: CVC.functionOf(title), staff: raw === "" ? NaN : Number(raw), title, sen: CVC.seniorityOf(title) };
  const seats = [];
  const why = [];
  for (const seat of SEATS) {
    let words = null;
    const hit = seat.match.find((c) => (words = cvClauseFits(c, x)) !== null);
    if (!hit) continue;
    seats.push(seat.id);
    const extra = [
      hit.functions ? `function ${x.fn}` : "",
      hit.smallCompany ? `${x.staff} staff` : "",
      words ? `title matches /${words}/` : "",
      hit.min_seniority ? x.sen : "",
    ].filter(Boolean).join(", ");
    why.push(`${seat.id}: ${[hit.role, extra].filter(Boolean).join(", ")} (${hit.role ? from : "title words"})`);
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

/**
 * contacts: the company's contacts. Contacts out of scope (non-demo, or emailed outside the allowlist) are not read, except
 * the ids in `kept`: contacts the plan kept because the CRM associates them with this company (planCoverage's `associated`).
 */
function accountCoverage(company, contacts, now = Date.now(), allow = COVERAGE.allow, kept = null) {
  const requested = cvList(cvProp(company, "coverage_requested"));
  const sc = cvScope(allow);
  const demo = contacts.filter((c) => (kept && kept.has(String(c.id))) || sc.email(cvEmail(c)));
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

// ---- the nightly plan ----
const CV_WRITES = ["committee_seat", "committee_seat_source", "email_status", "email_checked_at", "reports_to_email", "job_change", "former_seat"];
const CV_MULTI = ["committee_seat", "former_seat", "targeting"];

function cvSame(k, a, b) {
  return CV_MULTI.includes(k) ? cvList(a).join(";") === cvList(b).join(";") : cvStr(a).toLowerCase() === cvStr(b).toLowerCase();
}

function cvQueue(company) {
  const q = cvProp(company, "account_queue");
  return COVERAGE.aeQueues.includes(q) ? q : COVERAGE.fallbackQueue;
}

function cvName(c) {
  return [cvProp(c, "firstname"), cvProp(c, "lastname")].filter(Boolean).join(" ") || cvEmail(c) || `contact ${c.id}`;
}

function cvNum(a, b) {
  return Number(a) - Number(b) || String(a).localeCompare(String(b));
}

/** the properties of a contact the job creates (targeting comes after its event, so it is not here) */
function newContactProps(person, seats, now = Date.now()) {
  const iso = new Date(now).toISOString();
  const t = CVC.titleRole(person.jobtitle);
  const roles = [...new Set([t.role, ...seats.map((id) => SEATS.find((s) => s.id === id)?.role)].filter(Boolean))].sort();
  const status = COVERAGE.emailStatuses.includes(person.email_status) ? person.email_status : "unknown";
  return {
    email: cvStr(person.email).toLowerCase(),
    firstname: cvStr(person.firstname),
    lastname: cvStr(person.lastname),
    jobtitle: cvStr(person.jobtitle),
    committee_seat: [...seats].sort().join(";"),
    committee_seat_source: "enrichment",
    hs_buying_role: roles.join(";"),
    buying_role_source: "enrichment",
    buying_role_reason: `${COVERAGE.jobPrefix}${roles.join(";")}. Found by the people provider ${iso} for ${[...seats].sort().join(", ")}${t.role ? `; ${t.role}: ${t.why}` : ""}.`,
    email_status: status,
    email_checked_at: iso,
    reports_to_email: cvStr(person.reports_to_email).toLowerCase(),
  };
}

// reads: companies (with abm_target, domain, numberofemployees, account_queue, coverage_requested), contacts (every contact the run
// read: emails of contacts anywhere block a create), companyContacts (company id -> contact ids), provider ({ findPeople,
// verifyEmail, currentCompany }), captured (the targeting events the capture workflow holds: { contact_id, seat }),
// contactCompanies (contact id -> company ids, read for the contacts found by email that no target account lists; a contact
// missing from it was not read, so it is never linked).
// Order: repair links, job change, email recheck, fill (requested seats first), reporting lines, seats, targeting.
// allow: the scope (COVERAGE.allow: null = the demo guard, or a list of target account domains).
// associated: null (the default: the email rule alone decides), or contact id -> the company ids the CRM associates it with.
// With it, a contact emailed outside the allowlist is still read for an in-scope company it is associated with (a second
// email domain). Allowlist scope only; the nightly job never passes it. Such a contact counts as at home on its own email's
// domain too, so a people list that has them there does not mark them left.
function planCoverage({ companies = [], contacts = [], companyContacts = {}, contactCompanies = {}, provider, captured = [], now = Date.now(), dry_run = false, allow = COVERAGE.allow, associated = null }) {
  const sc = cvScope(allow);
  if (associated && sc.mode !== "allowlist") throw new Error("scope: trusting the CRM association needs an allowlist; the demo guard reads demo emails only");
  const isLinked = (contactId, companyId) => !!associated && (associated[contactId] || []).map(String).includes(String(companyId));
  const kept = new Set(); // read only because the CRM associates them with the account
  const iso = new Date(now).toISOString();
  const skipped = { non_demo_companies: 0, non_demo_contacts: new Set(), non_demo_people: new Set() };
  const byId = Object.fromEntries(contacts.map((c) => [String(c.id), c]));
  const known = new Set(contacts.map(cvEmail).filter(Boolean));
  const done = new Set(captured.map((e) => `${e.contact_id}|${e.seat}`));
  const seen = new Set();

  // in scope: a target account on a demo domain, and its demo contacts. Work copies; `before` is what HubSpot holds.
  const accts = [];
  for (const co of [...companies].sort((a, b) => cvNum(a.id, b.id))) {
    if (cvProp(co, COVERAGE.targetField).toLowerCase() !== "true") continue;
    const domain = cvProp(co, "domain").toLowerCase().replace(/^www\./, "");
    if (!sc.domain(domain)) {
      skipped.non_demo_companies += 1; // out of scope: nothing about it is read further or written
      continue;
    }
    const people = [];
    for (const id of [...new Set((companyContacts[String(co.id)] || []).map(String))].sort(cvNum)) {
      const c = byId[id];
      if (!c || seen.has(id)) continue;
      const byAssociation = !sc.email(cvEmail(c)) && isLinked(id, co.id);
      if (!sc.email(cvEmail(c)) && !byAssociation) {
        skipped.non_demo_contacts.add(id);
        continue;
      }
      seen.add(id);
      if (byAssociation) kept.add(id);
      people.push({ id, company_id: String(co.id), isNew: false, byAssociation, before: c.properties || {}, properties: { ...(c.properties || {}) } });
    }
    accts.push({ company: { ...co, properties: { ...(co.properties || {}) } }, domain, people, found: null });
  }
  for (const id of kept) skipped.non_demo_contacts.delete(id); // skipped at one company, kept at another it is associated with
  const found = (a) => a.found || (a.found = provider.findPeople(a.domain, now) || []);

  // 0. repair: a contact the job created whose company link then failed exists unlinked, and the duplicate guard would block it
  // for good. A demo contact the provider lists at this account, on the account's own domain, read with no company at all, is
  // linked to it now (the company exists, so this is company first) and counts for its seat like any other contact.
  const listed = new Set(Object.values(companyContacts).flat().map(String));
  const byMail = Object.fromEntries(contacts.map((c) => [cvEmail(c), c]));
  const links = [];
  for (const a of accts)
    for (const person of found(a)) {
      const email = cvStr(person.email).toLowerCase();
      const c = byMail[email];
      if (!c || !sc.email(email) || email.split("@")[1] !== a.domain) continue;
      const id = String(c.id);
      const cos = contactCompanies[id];
      if (seen.has(id) || listed.has(id) || !Array.isArray(cos) || cos.length) continue;
      seen.add(id);
      a.people.push({ id, company_id: String(a.company.id), isNew: false, before: c.properties || {}, properties: { ...(c.properties || {}) } });
      links.push({ company_id: String(a.company.id), contact_id: id });
    }
  const seatsNow = (a, w) => (cvLeft(w) ? [] : seatsOf(w, a.company).seats);
  const state = (a, seatId) => {
    const holders = a.people.filter((w) => seatsNow(a, w).includes(seatId));
    const left = a.people.some((w) => cvLeft(w) && cvList(cvProp(w, "former_seat")).includes(seatId));
    const requested = cvList(cvProp(a.company, "coverage_requested")).includes(seatId);
    return { status: seatStatus(holders, { requested, left, now }), requested };
  };

  // 1. job change: every seat holder is asked about; one who works elsewhere now is marked left and stays where they are
  let left_people = 0;
  for (const a of accts)
    for (const w of a.people) {
      const seats = seatsNow(a, w);
      if (!seats.length) continue;
      const cur = provider.currentCompany(cvEmail(w), now);
      const home = w.byAssociation ? [a.domain, cvEmail(w).split("@")[1]] : [a.domain];
      if (!cur || home.includes(cvStr(cur.domain).toLowerCase())) continue;
      Object.assign(w.properties, { job_change: "left", former_seat: seats.join(";") });
      if (cvProp(w, "committee_seat_source") !== "rep") Object.assign(w.properties, { committee_seat: "", committee_seat_source: "" });
      left_people += 1;
    }

  // 2. email recheck: holders checked more than verifiedDays ago (or never), oldest first, at most maxRechecks
  const due = [];
  for (const a of accts)
    for (const w of a.people) {
      if (!seatsNow(a, w).length) continue;
      const t = cvTime(cvProp(w, "email_checked_at"));
      if (Number.isFinite(t) && now - t <= COVERAGE.verifiedDays * CV_DAY) continue;
      due.push({ w, t: Number.isFinite(t) ? t : -Infinity });
    }
  due.sort((x, y) => (x.t === y.t ? cvNum(x.w.id, y.w.id) : x.t - y.t));
  const recheck = due.slice(0, COVERAGE.maxRechecks);
  let no_verdict = 0;
  for (const { w } of recheck) {
    const v = provider.verifyEmail(cvEmail(w), now);
    if (!v) {
      no_verdict += 1; // the provider does not know this email (a people list that never saw it): nothing is written
      continue;
    }
    const s = cvStr(v.status);
    Object.assign(w.properties, { email_status: COVERAGE.emailStatuses.includes(s) ? s : "unknown", email_checked_at: iso });
  }

  // 3. fill: requested seats first, then left seats and gaps. A requested seat held only by an unverified person takes a valid
  // person only. First valid person wins; else the best other one (catch-all, then unknown) as unverified; invalid never.
  const creates = [];
  let creates_cut = 0;
  const queue = [];
  for (const pass of [true, false]) for (const a of accts) for (const seat of SEATS) if (state(a, seat.id).requested === pass) queue.push({ a, seat });
  for (const { a, seat } of queue) {
    const st = state(a, seat.id);
    const need = ["requested", "left", "gap"].includes(st.status) ? "any" : st.status === "unverified" && st.requested ? "valid" : null;
    if (!need) continue;
    let pick = null;
    const others = { catch_all: null, unknown: null };
    for (const person of found(a)) {
      const email = cvStr(person.email).toLowerCase();
      if (!seatsOf({ properties: { jobtitle: person.jobtitle } }, a.company).seats.includes(seat.id)) continue;
      if (!sc.email(email)) {
        skipped.non_demo_people.add(email);
        continue;
      }
      if (known.has(email)) continue; // already a contact somewhere: never a second one
      const status = cvStr(provider.verifyEmail(email, now)?.status);
      if (status === "valid") {
        pick = { ...person, email_status: status };
        break;
      }
      if (status in others && !others[status]) others[status] = { ...person, email_status: status };
      else if (!(status in others) && status !== "invalid" && !others.unknown) others.unknown = { ...person, email_status: "unknown" };
    }
    if (!pick && need === "any") pick = others.catch_all || others.unknown;
    if (!pick) continue;
    if (creates.length >= COVERAGE.maxCreates) {
      creates_cut += 1;
      continue;
    }
    const seats = seatsOf({ properties: { jobtitle: pick.jobtitle } }, a.company).seats;
    const w = { id: `new:${cvStr(pick.email).toLowerCase()}`, company_id: String(a.company.id), isNew: true, before: {}, properties: newContactProps(pick, seats, now) };
    a.people.push(w);
    known.add(cvEmail(w));
    creates.push({ a, w });
  }

  // 4. reporting lines: the provider's manager when it names one, else the stored one; kept only at the same company
  const everyone = accts.flatMap((a) => a.people);
  const byEmail = Object.fromEntries(everyone.map((w) => [cvEmail(w), w]));
  let manager_unknown = 0;
  for (const a of accts)
    for (const w of a.people) {
      if (cvLeft(w)) continue;
      const rec = found(a).find((p) => cvStr(p.email).toLowerCase() === cvEmail(w));
      const raw = cvStr(rec?.reports_to_email).toLowerCase() || cvProp(w, "reports_to_email").toLowerCase();
      const m = cleanReportsTo({ ...w, properties: { ...w.properties, reports_to_email: raw } }, byEmail);
      if (raw && !m) manager_unknown += 1;
      w.properties.reports_to_email = m;
    }

  // 5. seats: the rule's seats on every in-scope contact the job may write (never a rep's, never someone who left)
  for (const a of accts)
    for (const w of a.people) {
      if (cvLeft(w) || cvProp(w, "committee_seat_source") === "rep") continue;
      const seats = seatsOf(w, a.company).seats;
      const source = !seats.length ? "" : cvProp(w, "committee_seat_source") === "enrichment" ? "enrichment" : "title_rule";
      Object.assign(w.properties, { committee_seat: seats.join(";"), committee_seat_source: source });
    }

  // 6. targeting: verified holders get every target, unverified ones signals only; one event per contact and seat not yet captured.
  // A removal (someone left, or an email no longer verified) goes out with the contact update and never waits for the event post:
  // a sequence must not keep an address it should drop. Only an add waits for its event (`targeting`, written after the post).
  const plannedTargeting = (a, w) => {
    const seats = seatsNow(a, w);
    const want = !seats.length ? [] : isVerified(w, now) ? COVERAGE.targets : ["signals"];
    const had = cvList(w.before.targeting);
    const keep = had.filter((t) => want.includes(t));
    const adds = want.filter((t) => !had.includes(t));
    const events = !adds.length ? [] : seats.filter((s) => !done.has(`${w.id}|${s}`))
      .map((s) => ({ contact_id: w.isNew ? null : w.id, email: cvEmail(w), company_id: w.company_id, seat: s, targeting: want.join(";"), at: iso }));
    return {
      remove: keep.length < had.length ? keep.join(";") : null,
      targeting: adds.length ? { targeting: want.join(";"), targeting_event_at: iso } : null,
      events,
    };
  };

  const updates = [];
  const outCreates = [];
  for (const a of accts)
    for (const w of a.people) {
      const t = plannedTargeting(a, w);
      if (w.isNew) continue;
      const properties = {};
      for (const k of CV_WRITES) if (!cvSame(k, w.properties[k], w.before[k])) properties[k] = cvStr(w.properties[k]);
      if (t.remove !== null) properties.targeting = t.remove;
      if (Object.keys(properties).length || t.targeting) updates.push({ id: w.id, email: cvEmail(w), properties, targeting: t.targeting, events: t.events });
    }
  for (const { a, w } of creates) {
    const t = plannedTargeting(a, w);
    outCreates.push({ email: cvEmail(w), company_id: w.company_id, properties: w.properties, targeting: t.targeting, events: t.events });
  }

  // a request is cleared once its seat is filled
  const company_updates = [];
  for (const a of accts) {
    const req = cvList(cvProp(a.company, "coverage_requested"));
    const rest = req.filter((id) => state(a, id).status !== "filled");
    if (rest.length !== req.length) {
      a.company.properties.coverage_requested = rest.join(";");
      company_updates.push({ id: String(a.company.id), properties: { coverage_requested: rest.join(";") } });
    }
  }

  // what each account looks like once these writes are made
  const accounts = accts.map((a) => {
    const current = a.people.filter((w) => !cvLeft(w));
    return {
      id: String(a.company.id),
      domain: a.domain,
      name: cvProp(a.company, "name") || a.domain,
      queue: cvQueue(a.company),
      seats: accountCoverage(a.company, a.people, now, allow, kept).seats,
      chart: orgChart(current, everyone),
      people: Object.fromEntries(a.people.map((w) => [w.id, { name: cvName(w), email: cvEmail(w), title: cvProp(w, "jobtitle"), email_state: emailState(w, now), left: cvLeft(w) }])),
    };
  });
  const events = [...outCreates.flatMap((c) => c.events), ...updates.flatMap((u) => u.events)];
  const seatCounts = Object.fromEntries(COVERAGE.statusOrder.map((s) => [s, 0]));
  for (const a of accounts) for (const s of Object.values(a.seats)) seatCounts[s.status] += 1;
  const counts = {
    target_accounts: accounts.length,
    seats: seatCounts,
    fully_covered: accounts.filter((a) => Object.values(a.seats).every((s) => s.status === "filled")).length,
    creates: outCreates.length,
    creates_cut,
    relinked: links.length,
    kept_by_association: kept.size,
    left_people,
    rechecked: recheck.length - no_verdict,
    no_verdict,
    rechecks_cut: due.length - recheck.length,
    manager_unknown,
    updates: updates.length,
    company_updates: company_updates.length,
    events: events.length,
  };
  counts.changes = counts.creates + counts.relinked + counts.updates + counts.company_updates;
  return {
    accounts,
    creates: outCreates,
    links,
    updates,
    company_updates,
    events,
    skipped: { non_demo_companies: skipped.non_demo_companies, non_demo_contacts: skipped.non_demo_contacts.size, non_demo_people: skipped.non_demo_people.size },
    scope: { mode: sc.mode, domains: sc.domains },
    counts,
    dry_run: dry_run === true,
  };
}

function coverageSummary(p, iso) {
  const c = p.counts;
  const s = c.seats;
  const out = p.scope?.mode === "allowlist" ? "out-of-scope" : "non-demo";
  return (
    `Account coverage ${iso}: ${c.target_accounts} target accounts; seats ${s.filled} filled, ${s.unverified} unverified, ${s.requested} requested, ` +
    `${s.left} left, ${s.gap} gap (${c.fully_covered} fully covered); ${c.creates} contacts added (${c.creates_cut} over the cap), ` +
    `${c.relinked} unlinked contacts linked to their company, ` +
    `${c.left_people} marked left, ${c.rechecked} emails rechecked (${c.rechecks_cut} left for the next run), ${c.updates} contacts updated, ` +
    `${c.events} targeting events; skipped ${p.skipped.non_demo_companies} ${out} companies, ${p.skipped.non_demo_contacts} ${out} contacts, ` +
    `${p.skipped.non_demo_people} ${out} people.`
  );
}

// the test path: {} runs now, { dry_run: true } plans and writes nothing, { now } moves the clock (so "90 days later" can be tested).
// { mark_targets: [domains] } is the demo seed's own mode: it only marks those demo companies as target accounts (no job run).
const CV_MAX_MARKS = 20;
function coverageSettings(body = {}, now = Date.now()) {
  const b = body && typeof body === "object" ? body : {};
  const t = typeof b.now === "number" ? b.now : Date.parse(cvStr(b.now));
  const at = Number.isFinite(t) ? t : now;
  const out = { mode: "coverage", write: b.dry_run !== true, now: at, now_iso: new Date(at).toISOString() };
  if (!("mark_targets" in b)) return out;
  const asked = (Array.isArray(b.mark_targets) ? b.mark_targets : []).map((d) => cvStr(d).toLowerCase().replace(/^www\./, "")).filter(Boolean);
  const demo = [...new Set(asked.filter((d) => CVC.isDemoDomain(d)))].sort();
  return { ...out, mode: "mark_targets", mark_targets: demo.slice(0, CV_MAX_MARKS), refused: asked.length - asked.filter((d) => CVC.isDemoDomain(d)).length, cut: Math.max(0, demo.length - CV_MAX_MARKS) };
}

// companies: what a search by those domains found. Only demo companies on an asked domain are marked; a mark that is there stays.
function planTargetMarks(domains = [], companies = []) {
  const want = new Set(domains);
  const dom = (c) => cvProp(c, "domain").toLowerCase().replace(/^www\./, "");
  const hits = companies.filter((c) => want.has(dom(c)) && CVC.isDemoDomain(dom(c))).sort((x, y) => cvNum(x.id, y.id));
  const updates = hits.filter((c) => cvProp(c, COVERAGE.targetField).toLowerCase() !== "true").map((c) => ({ id: String(c.id), properties: { [COVERAGE.targetField]: "true" } }));
  const found = new Set(hits.map(dom));
  return { updates, already: hits.length - updates.length, missing: domains.filter((d) => !found.has(d)), companies: hits.map((c) => ({ id: String(c.id), domain: dom(c) })) };
}

// ---- the rep decision webhook: which kind of change a body asks for (one per call) ----
/** @returns {"decision"|"buying_role"|"seat"|"fill_request"|{ error: string }} */
function decisionKind(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "decision";
  const kinds = [];
  if (["decision", "handoff_id", "outcome"].some((k) => k in body)) kinds.push("decision"); // a decision or a hand-off outcome
  if ("buying_role" in body) kinds.push("buying_role");
  if ("action" in body) kinds.push("fill_request"); // its seat is part of the request
  else if ("seat" in body) kinds.push("seat");
  if (kinds.length > 1) return { error: `one change per call: this body carries ${kinds.join(" and ")}` };
  return kinds[0] || "decision";
}

const CV_SEAT_IDS = () => SEATS.map((s) => s.id);

// ---- an AE asks for a seat to be filled: { company_domain | company_id, seat, action: "fill_request" } ----
function validateFillRequest(body = {}) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  if (cvStr(b.action) !== "fill_request") errors.push('action must be "fill_request"');
  const company_domain = cvStr(b.company_domain).toLowerCase().replace(/^www\./, "");
  const company_id = /^\d+$/.test(cvStr(b.company_id)) ? cvStr(b.company_id) : "";
  if (!company_domain && !company_id) errors.push("company_domain or company_id required");
  const list = Array.isArray(b.seat) ? cvList(b.seat) : [cvStr(b.seat).toLowerCase()].filter(Boolean);
  if (list.length !== 1 || !CV_SEAT_IDS().includes(list[0])) errors.push(`seat must be one of ${CV_SEAT_IDS().join(", ")}`);
  return { ok: errors.length === 0, errors, company_domain, company_id, seat: list.length === 1 ? list[0] : "", dry_run: b.dry_run === true };
}

// company: the GET read (null = 404); contacts: its contacts, to see whether the seat is already filled
function planFillRequest(v, company, contacts = [], now = Date.now()) {
  const no = (status, message) => ({ status, changed: false, write: false, properties: {}, message });
  if (!company) return no(404, "no company with that domain or id");
  if (!CVC.isDemoDomain(cvProp(company, "domain"))) return no(409, "not a demo record: nothing written");
  if (cvProp(company, COVERAGE.targetField).toLowerCase() !== "true") return no(409, "not a target account: nothing written");
  const requested = cvList(cvProp(company, "coverage_requested"));
  const base = { status: 200, company_id: String(company.id), seat: v.seat };
  if (requested.includes(v.seat)) return { ...base, changed: false, write: false, properties: {}, message: "already requested: nothing written" };
  if (accountCoverage(company, contacts, now).seats[v.seat]?.status === "filled") return { ...base, changed: false, write: false, properties: {}, message: "already filled: nothing written" };
  const properties = { coverage_requested: [...requested, v.seat].sort().join(";") };
  return { ...base, changed: true, write: !v.dry_run, properties, message: v.dry_run ? "dry run: would write" : "requested: the next coverage run fills it first" };
}

// ---- a rep sets a contact's seats: { email | contact_id, seat: <id or list> | "auto" } ----
function validateSeatOverride(body = {}) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const email = cvStr(b.email).toLowerCase();
  const contact_id = /^\d+$/.test(cvStr(b.contact_id)) ? cvStr(b.contact_id) : "";
  if (!email && !contact_id) errors.push("email or contact_id required");
  const list = cvList(b.seat);
  const allowed = `seat must be one or more of ${CV_SEAT_IDS().join(", ")}, or auto`;
  let seats = [];
  let auto = false;
  if (!list.length) errors.push(allowed);
  else if (list.includes("auto")) {
    if (list.length > 1) errors.push("auto cannot be mixed with seats");
    else auto = true;
  } else if (list.some((x) => !CV_SEAT_IDS().includes(x))) errors.push(allowed);
  else seats = list;
  return { ok: errors.length === 0, errors, email, contact_id, seats, auto, dry_run: b.dry_run === true };
}

// contact: the GET read (null = 404). Never shows or writes a non-demo record.
function planSeatOverride(v, contact, now = Date.now()) {
  if (!contact) return { status: 404, changed: false, write: false, properties: {}, message: "no contact with that email or id" };
  if (!CVC.isDemoEmail(cvEmail(contact))) return { status: 409, changed: false, write: false, properties: {}, message: "not a demo record: nothing written" };
  const before = { committee_seat: cvList(cvProp(contact, "committee_seat")).join(";"), committee_seat_source: cvProp(contact, "committee_seat_source") };
  let properties = null;
  // auto: a rep's seats go back to the job, whose next run writes its rule's seats; a seat the job set has nothing to hand back
  if (v.auto) properties = before.committee_seat_source === "rep" ? { committee_seat: "", committee_seat_source: "" } : null;
  else if (before.committee_seat_source !== "rep" || before.committee_seat !== v.seats.join(";")) properties = { committee_seat: v.seats.join(";"), committee_seat_source: "rep" };
  const changed = properties !== null;
  return {
    status: 200,
    changed,
    write: changed && !v.dry_run,
    contact_id: String(contact.id),
    email: cvEmail(contact),
    before,
    properties: properties || {},
    message: changed ? (v.dry_run ? "dry run: would write" : v.auto ? `seat handed back to the coverage job ${new Date(now).toISOString()}` : "seat set") : "already set: nothing written",
  };
}

// ---- the weekly report's section: what is stored, counted. Reads only; it reads the stored committee_seat, never a guess ----
function coverageReport({ companies = [], contacts = [], companyContacts = {}, now = Date.now() }) {
  const byId = Object.fromEntries(contacts.map((c) => [String(c.id), c]));
  let skipped_non_demo = 0;
  const seats = Object.fromEntries(COVERAGE.statusOrder.map((s) => [s, 0]));
  let target_accounts = 0;
  let fully_covered = 0;
  const people = {};
  for (const co of companies) {
    if (cvProp(co, COVERAGE.targetField).toLowerCase() !== "true") continue;
    if (!CVC.isDemoDomain(cvProp(co, "domain"))) {
      skipped_non_demo += 1;
      continue;
    }
    target_accounts += 1;
    const linked = [...new Set((companyContacts[String(co.id)] || []).map(String))].map((id) => byId[id]).filter((c) => c && CVC.isDemoEmail(cvEmail(c)));
    for (const c of linked) people[String(c.id)] = c;
    const requested = cvList(cvProp(co, "coverage_requested"));
    let all = true;
    for (const seat of SEATS) {
      const holders = linked.filter((c) => !cvLeft(c) && cvList(cvProp(c, "committee_seat")).includes(seat.id));
      const left = linked.some((c) => cvLeft(c) && cvList(cvProp(c, "former_seat")).includes(seat.id));
      const st = seatStatus(holders, { requested: requested.includes(seat.id), left, now });
      seats[st] += 1;
      if (st !== "filled") all = false;
    }
    if (all) fully_covered += 1;
  }
  const ppl = Object.values(people);
  const from = now - COVERAGE.reportDays * CV_DAY;
  const rechecked = ppl.filter((c) => {
    const t = cvTime(cvProp(c, "email_checked_at"));
    const made = cvTime(cvProp(c, "createdate"));
    return t >= from && t <= now && !(made >= from); // a contact's first check, when it was added, is not a recheck
  }).length;
  return {
    target_accounts,
    seats,
    fully_covered,
    added_by_enrichment: ppl.filter((c) => cvProp(c, "buying_role_source") === "enrichment").length,
    left_people: ppl.filter(cvLeft).length,
    rechecked,
    skipped_non_demo,
  };
}

function coverageReportLine(r) {
  const s = r.seats;
  return `Account coverage: ${r.target_accounts} target accounts, ${r.fully_covered} fully covered; seats ${s.filled} filled, ${s.unverified} unverified, ` +
    `${s.requested} requested, ${s.left} left, ${s.gap} gap; ${r.added_by_enrichment} added by enrichment, ${r.left_people} left, ${r.rechecked} rechecked.`;
}

function coverageMarkdown(r) {
  const s = r.seats;
  return [
    "## Account coverage (target accounts)",
    "",
    "| Target accounts | Fully covered | Filled | Unverified | Requested | Left | Gap |",
    "|---|---|---|---|---|---|---|",
    `| ${r.target_accounts} | ${r.fully_covered} | ${s.filled} | ${s.unverified} | ${s.requested} | ${s.left} | ${s.gap} |`,
    "",
    `Contacts added by enrichment: ${r.added_by_enrichment}. People who left: ${r.left_people}. Emails rechecked in the last ${COVERAGE.reportDays} days: ${r.rechecked}.`,
    r.skipped_non_demo ? `Left out: ${r.skipped_non_demo} target account${r.skipped_non_demo === 1 ? "" : "s"} on a non-demo domain.` : "",
  ].filter((l, i, a) => !(l === "" && i === a.length - 1)).join("\n");
}

// the rows a report read, as the SQL recount takes them: a non-demo record keeps only its id and flags
function coverageStored({ companies = [], contacts = [], companyContacts = {}, now = Date.now() }) {
  return {
    now,
    companies: companies.map((c) => {
      const demo = CVC.isDemoDomain(cvProp(c, "domain"));
      return { id: String(c.id), demo, target: cvProp(c, COVERAGE.targetField).toLowerCase() === "true", coverage_requested: demo ? cvProp(c, "coverage_requested") : "" };
    }),
    company_contacts: Object.fromEntries(Object.entries(companyContacts).map(([k, v]) => [String(k), v.map(String)])),
    contacts: contacts.map((c) => {
      if (!CVC.isDemoEmail(cvEmail(c))) return { id: String(c.id), demo: false };
      const keep = ["committee_seat", "job_change", "former_seat", "email_status", "email_checked_at", "createdate", "buying_role_source"];
      return { id: String(c.id), demo: true, ...Object.fromEntries(keep.map((k) => [k, cvProp(c, k)])) };
    }),
  };
}

// ---- the targeting capture (the 11th workflow): what the outbound tool's webhook would hold. Pure: the glue keeps `held` ----
// body: { events: [{ contact_id, seat, email, company_id, targeting, at }] } stores each new contact id + seat once and counts a
// repeat (at least once in, counted once); { list: true } returns what is held. A non-demo email is refused and never echoed.
const CV_CAPTURE_MAX = 500;
function captureEvents(held = [], body = {}, now = Date.now()) {
  const list = (held || []).map((e) => ({ ...e }));
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  if (b.list === true && !("events" in b)) return { status: 200, body: { status: 200, held: list.length, events: list }, held: list };
  if (!Array.isArray(b.events) || b.events.length > CV_CAPTURE_MAX) {
    return { status: 400, body: { status: 400, error: `send { events: [...] } (at most ${CV_CAPTURE_MAX}) or { list: true }` }, held: list };
  }
  const at = new Map(list.map((e) => [`${e.contact_id}|${e.seat}`, e]));
  let stored = 0;
  let duplicates = 0;
  const rejected_rows = [];
  b.events.forEach((e, index) => {
    const email = cvStr(e?.email).toLowerCase();
    if (!CVC.isDemoEmail(email)) return rejected_rows.push({ index, reason: "not a demo email" });
    const contact_id = /^\d+$/.test(cvStr(e?.contact_id)) ? cvStr(e.contact_id) : "";
    const seat = cvStr(e?.seat).toLowerCase();
    const targeting = cvList(e?.targeting);
    if (!contact_id || !CV_SEAT_IDS().includes(seat) || !targeting.length || targeting.some((t) => !COVERAGE.targets.includes(t))) {
      return rejected_rows.push({ index, reason: "needs a contact_id, a seat id and targeting values" });
    }
    const key = `${contact_id}|${seat}`;
    if (at.has(key)) {
      duplicates += 1;
      at.get(key).repeats = (at.get(key).repeats || 0) + 1;
      return;
    }
    const row = { contact_id, seat, email, company_id: cvStr(e.company_id), targeting: targeting.join(";"), at: cvStr(e.at), received_at: new Date(now).toISOString() };
    at.set(key, row);
    list.push(row);
    stored += 1;
  });
  return { status: 200, body: { status: 200, stored, duplicates, rejected: rejected_rows.length, rejected_rows, held: list.length }, held: list };
}

if (typeof module !== "undefined")
  module.exports = {
    COVERAGE, SEATS, validateSeats, useSeats, parseAllowlist, scopeLine, seatsOf, isVerified, emailState, seatStatus, accountCoverage, cleanReportsTo, orgChart,
    newContactProps, planCoverage, coverageSummary, coverageSettings, planTargetMarks, coverageReportLine,
    decisionKind, validateFillRequest, planFillRequest, validateSeatOverride, planSeatOverride,
    coverageReport, coverageMarkdown, coverageStored, captureEvents,
  };
