// Account coverage on any seller's CRM exports, offline. Reads CSV files, runs the same pure rules the nightly job runs
// (seatsOf, accountCoverage, orgChart, planCoverage) and writes what it found and what a run WOULD write. It calls no API, reads
// no .env and writes nothing but the files in --out. How to point it at a real seller: PORTING.md.
//
//   node coverage_offline.js --seats <seats.json> --companies <companies.csv> --contacts <contacts.csv>
//                            [--people <people.csv>] [--allow <domains.txt> [--trust-association]] [--now <iso>] [--out <dir>]
//
// Without --allow the demo guard holds: only example.com data is read into writes. With --allow only the domains listed
// (one per line) and contacts emailed at them. The first line printed says which. --trust-association (needs --allow) also
// keeps a contact emailed elsewhere when its Associated Company ID names an allowed company (staff on a second email domain).
const fs = require("node:fs");
const path = require("node:path");
const { COVERAGE, SEATS, useSeats, seatsOf, planCoverage, parseAllowlist, scopeLine } = require("./coverage.js");
const { coverageProvider, cvParseCsv } = require("./coverage_provider.js");
const { renderPage } = require("./coverage_page.js");

// Every column the tool reads, and the headers it accepts for each (HubSpot's default export headers first, then the internal
// property name). Headers are compared lowercased with everything but letters and digits dropped. Add a header here, nowhere else.
const COLUMNS = {
  companies: {
    id: { required: true, headers: ["Record ID", "Company ID", "hs_object_id"] },
    domain: { required: true, headers: ["Company Domain Name", "Domain", "Website URL", "domain"] },
    name: { headers: ["Company name", "Name", "name"] },
    numberofemployees: { headers: ["Number of Employees", "numberofemployees"] },
    owner: { headers: ["Company owner", "Owner", "hubspot_owner_id", "account_queue"] },
    target: { headers: ["Target Account", "ABM target", "is_target_account", "hs_is_target_account", "abm_target"] },
    coverage_requested: { headers: ["Coverage requested", "coverage_requested"] },
  },
  contacts: {
    id: { required: true, headers: ["Record ID", "Contact ID", "hs_object_id"] },
    email: { required: true, headers: ["Email", "email"] },
    firstname: { headers: ["First Name", "firstname"] },
    lastname: { headers: ["Last Name", "lastname"] },
    jobtitle: { headers: ["Job Title", "jobtitle"] },
    company_id: { headers: ["Associated Company ID", "Associated Company IDs", "Associated Company ID (Primary)", "Primary Associated Company ID", "associatedcompanyid"] },
    hs_buying_role: { headers: ["Buying Role", "hs_buying_role"] },
    buying_role_source: { headers: ["Buying role source", "buying_role_source"] },
    committee_seat: { headers: ["Committee seat", "committee_seat"] },
    committee_seat_source: { headers: ["Committee seat source", "committee_seat_source"] },
    email_status: { headers: ["Email status", "email_status"] },
    email_checked_at: { headers: ["Email checked at", "email_checked_at"] },
    reports_to_email: { headers: ["Reports to email", "reports_to_email"] },
    job_change: { headers: ["Job change", "job_change"] },
    former_seat: { headers: ["Former seat", "former_seat"] },
    targeting: { headers: ["Targeting", "targeting"] },
  },
  people: {
    email: { required: true, headers: ["Work Email", "Email", "email"] },
    domain: { headers: ["Company Domain", "Company Domain Name", "Domain", "domain"] },
    firstname: { headers: ["First Name", "firstname"] },
    lastname: { headers: ["Last Name", "lastname"] },
    fullname: { headers: ["Full Name", "Name"] },
    jobtitle: { headers: ["Job Title", "Title", "jobtitle"] },
    email_status: { headers: ["Email Status", "email_status"] },
    reports_to_email: { headers: ["Manager Email", "Reports To Email", "reports_to_email"] },
  },
};

const key = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, "");
const str = (v) => (v === null || v === undefined ? "" : String(v).trim());

/** rows of one CSV, mapped to the COLUMNS names. Throws when a required column is missing. */
function mapRows(text, kind) {
  const rows = cvParseCsv(String(text).replace(/^\uFEFF/, ""));
  const cols = COLUMNS[kind];
  const have = rows.length ? Object.keys(rows[0]) : String(text).replace(/^\uFEFF/, "").split(/\r?\n/)[0].split(",").map((h) => h.trim());
  const pick = {};
  const missing = [];
  for (const [name, c] of Object.entries(cols)) {
    const h = c.headers.map(key).map((k) => have.find((x) => key(x) === k)).find(Boolean);
    if (h) pick[name] = h;
    else if (c.required) missing.push(`${name} (one of: ${c.headers.join(", ")})`);
  }
  if (missing.length) throw new Error(`${kind} csv: missing column ${missing.join("; ")}`);
  return { rows: rows.map((r) => Object.fromEntries(Object.entries(pick).map(([n, h]) => [n, str(r[h])]))), columns: pick };
}

// a people list's email status, from the words enrichment tools use
function statusOf(v) {
  const k = key(v);
  if (["valid", "verified", "deliverable", "ok", "safe"].includes(k)) return "valid";
  if (["invalid", "undeliverable", "bounce", "bounced", "bad"].includes(k)) return "invalid";
  if (["catchall", "acceptall"].includes(k)) return "catch_all";
  return "unknown";
}

const domainOf = (v) => str(v).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
const yes = (v) => /^(true|yes|y|1|x)$/i.test(str(v));

/** the world planCoverage reads, from the two HubSpot exports. owners: company id -> the AE page it goes on. */
function loadWorld(companiesCsv, contactsCsv) {
  const co = mapRows(companiesCsv, "companies");
  const ct = mapRows(contactsCsv, "contacts");
  const hasTarget = "target" in co.columns;
  const companies = co.rows.map((r) => ({
    id: r.id,
    properties: {
      domain: domainOf(r.domain),
      name: r.name,
      numberofemployees: r.numberofemployees,
      coverage_requested: r.coverage_requested,
      // a target account: the export's target column when it has one, else every company (the scope then decides)
      [COVERAGE.targetField]: !hasTarget || yes(r.target) ? "true" : "false",
    },
  }));
  const owners = Object.fromEntries(co.rows.map((r) => [r.id, r.owner || "unowned"]));
  const byId = new Set(companies.map((c) => c.id));
  const byDomain = {};
  for (const c of companies) if (c.properties.domain && !byDomain[c.properties.domain]) byDomain[c.properties.domain] = c.id;
  const companyContacts = Object.fromEntries(companies.map((c) => [c.id, []]));
  const associated = {}; // contact id -> the companies its association column names (not the email-domain fallback)
  let unlinked = 0;
  const contacts = ct.rows.map((r) => {
    const { id, company_id, ...props } = r;
    // the export's company link when it names a company in the companies file, else the company on the email's domain
    const linked = str(company_id).split(/[;,]/).map(str).filter((x) => byId.has(x));
    const fallback = byDomain[str(r.email).toLowerCase().split("@")[1]];
    const ids = linked.length ? linked : fallback ? [fallback] : [];
    if (!ids.length) unlinked += 1;
    if (linked.length) associated[id] = linked;
    for (const c of ids) companyContacts[c].push(id);
    return { id, properties: { ...props, email: str(r.email).toLowerCase() } };
  });
  return { companies, contacts, companyContacts, owners, unlinked, associated };
}

function loadPeople(peopleCsv) {
  return mapRows(peopleCsv, "people").rows.map((r) => {
    const [first, ...rest] = str(r.fullname).split(/\s+/);
    return {
      email: r.email,
      domain: domainOf(r.domain),
      firstname: r.firstname || (r.lastname ? "" : first || ""),
      lastname: r.lastname || (r.firstname ? "" : rest.join(" ")),
      jobtitle: r.jobtitle,
      email_status: statusOf(r.email_status),
      reports_to_email: r.reports_to_email,
    };
  });
}

const NOBODY = { findPeople: () => [], verifyEmail: () => null, currentCompany: () => null };

function toCsv(head, rows) {
  const cell = (v) => {
    const s = str(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [head, ...rows.map((r) => head.map((h) => r[h]))].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

const slug = (s) => str(s).toLowerCase().replace(/[^a-z0-9_]+/g, "-").replace(/^-|-$/g, "") || "unowned";

/**
 * The whole run, without touching the disk: { lines (what it prints), files ({ relative path: text }) }.
 * seats: the parsed seats file; allowText: the allowlist file's text or null (the demo guard); now: ms.
 * trustAssociation: keep a contact emailed outside the allowlist when the export associates it with an allowed company.
 */
function runOffline({ seats, companiesCsv, contactsCsv, peopleCsv = null, allowText = null, trustAssociation = false, now = Date.now() }) {
  if (trustAssociation && allowText === null) throw new Error("--trust-association needs --allow: the demo guard reads example.com data only");
  const before = SEATS.map((s) => s);
  useSeats(seats);
  try {
    return runWithSeats({ companiesCsv, contactsCsv, peopleCsv, allowText, trustAssociation, now });
  } finally {
    useSeats(before);
  }
}

function runWithSeats({ companiesCsv, contactsCsv, peopleCsv, allowText, trustAssociation, now }) {
  let allow = null;
  if (allowText !== null) {
    const a = parseAllowlist(allowText);
    if (a.errors.length) throw new Error(`allowlist: ${a.errors.join("; ")}`);
    allow = a.domains;
  }
  const world = loadWorld(companiesCsv, contactsCsv);
  const people = peopleCsv === null ? null : loadPeople(peopleCsv);
  const provider = people ? coverageProvider(people, { strict: true }) : NOBODY;
  // the accounts as the export holds them (a provider that knows nobody changes no status), then the plan
  const associated = trustAssociation ? world.associated : null;
  const base = planCoverage({ ...world, provider: NOBODY, now, allow, associated });
  const p = people ? planCoverage({ ...world, provider, now, allow, associated }) : base;
  const owner = (a) => world.owners[a.id] || "unowned";
  for (const x of [base, p]) for (const a of x.accounts) a.queue = owner(a);

  // coverage.csv: one row per account and seat
  const byId = Object.fromEntries(world.contacts.map((c) => [c.id, c]));
  const coById = Object.fromEntries(world.companies.map((c) => [c.id, c]));
  const after = Object.fromEntries(p.accounts.map((a) => [a.id, a]));
  const rows = [];
  for (const a of base.accounts)
    for (const seat of SEATS) {
      const s = a.seats[seat.id];
      const who = (ids) => ids.map((id) => a.people[id]).filter(Boolean).map((x) => `${x.name} <${x.email}>`).join("; ");
      const holderWhy = s.holders.map((id) => {
        const w = seatsOf(byId[id], coById[a.id]).why.split("; ").find((x) => x.startsWith(`${seat.id}:`)) || "set by a rep";
        return `${a.people[id].name}: ${w.replace(`${seat.id}: `, "")}, email ${a.people[id].email_state.replace("_", "-")}`;
      });
      const why = s.holders.length ? holderWhy.join("; ")
        : s.status === "requested" ? "an AE asked for this seat to be filled (coverage_requested)"
        : s.status === "left" ? `${who(s.left)} left the company; nobody holds it now`
        : `no contact fits: ${seat.rule}`;
      const adds = p.creates.filter((c) => c.company_id === a.id && c.properties.committee_seat.split(";").includes(seat.id)).map((c) => c.email);
      rows.push({
        owner: a.queue, account: a.name, domain: a.domain, seat: seat.id, status: s.status, holders: who(s.holders), why,
        status_after_plan: after[a.id]?.seats[seat.id].status || s.status, would_add: adds.join("; "),
      });
    }

  const creates = p.creates.map((c) => ({
    company_domain: coById[c.company_id]?.properties.domain, company_id: c.company_id, email: c.email,
    firstname: c.properties.firstname, lastname: c.properties.lastname, jobtitle: c.properties.jobtitle,
    committee_seat: c.properties.committee_seat, hs_buying_role: c.properties.hs_buying_role, email_status: c.properties.email_status,
    reports_to_email: c.properties.reports_to_email, targeting: c.targeting?.targeting || "", buying_role_reason: c.properties.buying_role_reason,
  }));

  const updates = [];
  for (const u of p.updates) {
    const was = byId[u.id]?.properties || {};
    for (const [k, v] of Object.entries(u.properties)) updates.push({ record: "contact", id: u.id, email_or_domain: u.email, property: k, before: was[k], after: v });
    if (u.targeting) updates.push({ record: "contact", id: u.id, email_or_domain: u.email, property: "targeting (after its event posts)", before: was.targeting, after: u.targeting.targeting });
  }
  for (const l of p.links) updates.push({ record: "contact", id: l.contact_id, email_or_domain: byId[l.contact_id]?.properties.email, property: "company link", before: "", after: l.company_id });
  for (const u of p.company_updates) updates.push({ record: "company", id: u.id, email_or_domain: coById[u.id]?.properties.domain, property: "coverage_requested", before: coById[u.id]?.properties.coverage_requested, after: u.properties.coverage_requested });

  const files = {
    "coverage.csv": toCsv(["owner", "account", "domain", "seat", "status", "holders", "why", "status_after_plan", "would_add"], rows),
    "plan-creates.csv": toCsv(["company_domain", "company_id", "email", "firstname", "lastname", "jobtitle", "committee_seat", "hs_buying_role", "email_status", "reports_to_email", "targeting", "buying_role_reason"], creates),
    "plan-updates.csv": toCsv(["record", "id", "email_or_domain", "property", "before", "after"], updates),
  };
  const source = "Read from CSV exports by coverage_offline.js; nothing was written to any CRM.";
  const owners = [...new Set(base.accounts.map((a) => a.queue))].sort();
  const snaps = [{ label: "Now", note: "As the export holds the accounts.", accounts: base.accounts }];
  if (people) snaps.push({ label: "After the planned run", note: "If the planned creates and updates were written.", accounts: p.accounts });
  const pages = owners.map((o) => [`pages/${slug(o)}.html`, renderPage(o, snaps, { source, requests: false })]);
  for (const [f, html] of pages) files[f] = html;

  const sum = (x) => {
    const s = x.counts.seats;
    return `${s.filled} filled, ${s.unverified} unverified, ${s.requested} requested, ${s.left} left, ${s.gap} gap (${x.counts.fully_covered} of ${x.counts.target_accounts} accounts fully covered)`;
  };
  const out = p.scope.mode === "allowlist" ? "out of scope" : "not demo data";
  const lines = [
    scopeLine(p.scope) + (trustAssociation ? "; --trust-association: a contact the CRM associates with an allowed company is read whatever its email" : ""),
    `clock: ${new Date(now).toISOString()}`,
    `seats: ${SEATS.length} (${SEATS.map((s) => s.id).join(", ")})`,
    `read: ${world.companies.length} companies, ${world.contacts.length} contacts (${world.unlinked} linked to no company in the file)${people ? `, ${people.length} people` : ", no people list"}`,
    `target accounts in scope: ${base.counts.target_accounts}; skipped as ${out}: ${p.skipped.non_demo_companies} companies, ${p.skipped.non_demo_contacts} contacts, ${p.skipped.non_demo_people} people`,
    ...(trustAssociation ? [`kept by the CRM association: ${p.counts.kept_by_association} contacts emailed outside the allowlist, counted for the allowed company they are associated with`] : []),
    `seats now: ${sum(base)}`,
    people ? `seats after the plan: ${sum(p)}` : "no --people list: no gap can be filled, nobody is checked for a job change, no email is rechecked",
    `plan (nothing written anywhere): ${p.counts.creates} contacts to create (${p.counts.creates_cut} over the cap of ${COVERAGE.maxCreates}), ${p.counts.updates} contacts to update (${updates.filter((u) => u.record === "contact").length} field changes), ` +
      `${p.counts.left_people} marked left, ${p.counts.rechecked} emails rechecked (${p.counts.no_verdict} not on the people list), ${p.counts.company_updates} companies to update, ${p.counts.events} targeting events`,
    ...Object.entries(files).map(([f, t]) => `file: ${f} (${f.endsWith(".csv") ? `${t.trimEnd().split("\n").length - 1} rows` : "AE page"})`),
  ];
  return { lines, files, plan: p, base };
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--trust-association") {
      out.trust = true;
      continue;
    }
    const m = /^--(seats|companies|contacts|people|allow|now|out)$/.exec(argv[i]);
    if (!m || argv[i + 1] === undefined) throw new Error(`unknown or empty argument: ${argv[i]}`);
    out[m[1]] = argv[++i];
  }
  for (const k of ["seats", "companies", "contacts"]) if (!out[k]) throw new Error(`--${k} is required`);
  return out;
}

const USAGE = "usage: node coverage_offline.js --seats <seats.json> --companies <companies.csv> --contacts <contacts.csv> [--people <people.csv>] [--allow <domains.txt> [--trust-association]] [--now <iso>] [--out <dir>]";

function main(argv) {
  const a = args(argv);
  const read = (f) => fs.readFileSync(f, "utf8");
  const now = a.now ? Date.parse(a.now) : Date.now();
  if (!Number.isFinite(now)) throw new Error(`--now: not a date: ${a.now}`);
  let seats;
  try {
    seats = JSON.parse(read(a.seats));
  } catch (e) {
    throw new Error(`--seats: ${e.message}`);
  }
  const r = runOffline({ seats, companiesCsv: read(a.companies), contactsCsv: read(a.contacts), peopleCsv: a.people ? read(a.people) : null, allowText: a.allow ? read(a.allow) : null, trustAssociation: a.trust === true, now });
  const dir = a.out || "coverage-out";
  for (const [f, text] of Object.entries(r.files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  for (const l of r.lines) console.log(l);
  console.log(`wrote ${Object.keys(r.files).length} files to ${dir}`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(String(e.message || e));
    console.error(USAGE);
    process.exit(2);
  }
}

module.exports = { COLUMNS, mapRows, statusOf, loadWorld, loadPeople, runOffline, toCsv };
