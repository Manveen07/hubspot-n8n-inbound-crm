// Buying committee (feature 10): pure functions, no I/O.
// deploy.py pastes hygiene.js's rules, then this file, then one glue file into a Code node: the committee workflow's "Plan",
// the rep decision workflow's "Check role" / "Decide role", and the funnel report's "Committee section".
// Rules in plain words: RULES.md, "Buying committee". Fields: fields.md (hs_buying_role, buying_role_source, buying_role_reason).

/* global seniorityOf, functionOf */
// the title mapping is the hygiene job's (seniority and function). In n8n hygiene.js's rules sit above this file in the same
// Code node, so seniorityOf is defined and the require below never runs; in Node (the tests) it loads them.
const CTITLE = typeof seniorityOf === "function" ? { seniorityOf, functionOf } : require("./hygiene.js");

const COMMITTEE = {
  // HubSpot's own hs_buying_role (multi-select checkbox), values read live from the portal on 3 Dec (setup execution 373042)
  roles: ["BLOCKER", "BUDGET_HOLDER", "CHAMPION", "DECISION_MAKER", "END_USER", "EXECUTIVE_SPONSOR", "INFLUENCER", "LEGAL_AND_COMPLIANCE", "OTHER"],
  // the roles the job may guess; BLOCKER, EXECUTIVE_SPONSOR and OTHER come only from a rep
  ruleRoles: ["CHAMPION", "DECISION_MAKER", "BUDGET_HOLDER", "INFLUENCER", "END_USER", "LEGAL_AND_COMPLIANCE"],
  // enrichment: the coverage job (feature 11) wrote the roles on a contact it created
  sources: ["title_rule", "behaviour", "rep", "enrichment"],
  // roles this job never rewrites: a rep's, and the coverage job's
  protectedSources: ["rep", "enrichment"],
  // the seller sells B2B sales software: sales and revenue operations leaders decide
  buyingFunctions: ["sales", "revops-ops"],
  legal: /\b(legal|counsel|compliance|attorney|lawyer|privacy)\b/i,
  // an agency hand-off makes a champion on these labels, unless the rep closed the latest hand-off with one of these outcomes
  championLabels: ["positive", "info_request"],
  notChampionOutcomes: ["wrong_person", "not_a_fit"],
  repQueues: ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr"],
  aeQueues: ["enterprise_ae", "midmarket_ae", "smb_ae"],
  fallbackQueue: "sdr",
  closedStages: ["closedwon", "closedlost"],
  taskDueHours: 72,
  taskPriority: "MEDIUM",
  marker: "Committee check: deal ",
  subject: /^\[(enterprise_ae|midmarket_ae|smb_ae|sdr)\] Multi-thread: /,
  jobPrefix: "Set by the committee job: ",
  demoDomain: /(^|\.)example\.com$/,
  demoFreeMail: /^not\.a\.real\.lead\.[a-z0-9]+@gmail\.com$/,
  readMax: 100, // open deals per run, and contacts per batch read
};

function cstr(v) {
  return typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v).trim();
}

function cprop(x, k) {
  return cstr(x?.properties?.[k]);
}

function isDemoEmail(email) {
  const e = cstr(email).toLowerCase();
  const at = e.lastIndexOf("@");
  return at > 0 && (COMMITTEE.demoDomain.test(e.slice(at + 1)) || COMMITTEE.demoFreeMail.test(e));
}

function isDemoDomain(domain) {
  return COMMITTEE.demoDomain.test(cstr(domain).toLowerCase().replace(/^www\./, ""));
}

// "CHAMPION;influencer" or ["champion", "DECISION MAKER"] -> sorted, unique HubSpot values (unknown ones kept, uppercased)
function parseRoles(v) {
  const parts = Array.isArray(v) ? v : cstr(v).split(";");
  return [...new Set(parts.map((x) => cstr(x).toUpperCase().replace(/[\s-]+/g, "_")).filter(Boolean))].sort();
}

// ---- the title rule (RULES.md table), first match wins ----
function titleRole(title) {
  const t = cstr(title);
  const sen = CTITLE.seniorityOf(t);
  const fn = CTITLE.functionOf(t);
  if (sen === "unknown") return { role: null, why: "no usable title" };
  if (sen === "student") return { role: null, why: `title "${t}": a student` };
  const at = `title "${t}" (${sen}, ${fn})`;
  const top = sen === "exec" || sen === "vp";
  if (COMMITTEE.legal.test(t)) return { role: "LEGAL_AND_COMPLIANCE", why: `${at}, legal` };
  if (top && fn === "finance") return { role: "BUDGET_HOLDER", why: `${at}: finance leader` };
  if (top && COMMITTEE.buyingFunctions.includes(fn)) return { role: "DECISION_MAKER", why: `${at}: leads a buying function` };
  if (fn === "founder") return { role: "DECISION_MAKER", why: `${at}: runs the company` };
  if (top) return { role: "INFLUENCER", why: `${at}: leader outside the buying functions` };
  if (sen === "director" || sen === "manager") return { role: "INFLUENCER", why: at };
  return { role: "END_USER", why: `${at}: individual contributor` };
}

// ---- behaviour: the person who raised their hand ----
// dealIds: the open demo deals this contact is linked to in this run. null = not a champion by behaviour
function championWhy(contact, dealIds = []) {
  const p = contact?.properties || {};
  if (dealIds.length && cstr(p.last_submission_id)) return `came in by form and is on open deal ${[...dealIds].sort().join(", ")}`;
  if (COMMITTEE.notChampionOutcomes.includes(cstr(p.handoff_outcome))) return null;
  const hit = cstr(p.agency_reply_log)
    .split("\n")
    .map((l) => l.trim().split("|"))
    .filter((x) => x.length >= 4 && COMMITTEE.championLabels.includes(x[3]))
    .pop();
  return hit ? `agency hand-off: ${hit[3]} reply ${hit[0]}` : null;
}

// the role list the job itself last wrote (the first sentence of its reason), or null when the job never wrote this reason
function jobWrote(reason) {
  const r = cstr(reason);
  if (!r.startsWith(COMMITTEE.jobPrefix)) return null;
  const m = /^([A-Z_;]*)\./.exec(r.slice(COMMITTEE.jobPrefix.length));
  return m ? parseRoles(m[1]).join(";") : null;
}

// what one contact's roles should be. Returns { roles, source, reason, update } where update is null or the properties to write.
// A rep's roles (source rep, or roles a person changed in HubSpot by hand) and the coverage job's (source enrichment) are never rewritten.
function planContactRole(contact, dealIds = []) {
  const p = contact?.properties || {};
  const stored = parseRoles(p.hs_buying_role).join(";");
  const src = cstr(p.buying_role_source);
  if (COMMITTEE.protectedSources.includes(src)) return { roles: stored ? stored.split(";") : [], source: src, reason: cstr(p.buying_role_reason), update: null, kept: src };
  const wrote = jobWrote(p.buying_role_reason);
  if ((stored !== "" || wrote !== null) && wrote !== stored) {
    // a person set or changed the roles in HubSpot itself: from now on they are the rep's
    const reason = `Changed in HubSpot by hand (the job had written ${wrote || "nothing"}); the committee job leaves it.`;
    return { roles: stored ? stored.split(";") : [], source: "rep", reason, update: { buying_role_source: "rep", buying_role_reason: reason }, kept: "hand edit" };
  }
  const champ = championWhy(contact, dealIds);
  const t = titleRole(p.jobtitle);
  const roles = [...new Set([champ ? "CHAMPION" : null, t.role].filter(Boolean))].sort();
  const source = champ ? "behaviour" : t.role ? "title_rule" : "";
  const why = [champ ? `CHAMPION: ${champ}` : null, t.role ? `${t.role}: ${t.why}` : null].filter(Boolean);
  const reason = roles.length ? `${COMMITTEE.jobPrefix}${roles.join(";")}. ${why.join("; ")}.` : "";
  const want = { hs_buying_role: roles.join(";"), buying_role_source: source, buying_role_reason: reason };
  const same = stored === want.hs_buying_role && src === source && cstr(p.buying_role_reason) === reason;
  return { roles, source, reason, update: same ? null : want, kept: null };
}

// ---- who is on each open deal ----
// reads: deals (search results), dealCompanies / dealContacts / dealTasks / companyContacts: id -> [ids], companies, contacts, tasks
function committeeView({ deals = [], dealCompanies = {}, dealContacts = {}, companies = [], companyContacts = {}, contacts = [] }) {
  const coById = Object.fromEntries(companies.map((c) => [String(c.id), c]));
  const ctById = Object.fromEntries(contacts.map((c) => [String(c.id), c]));
  const ids = (m, k) => [...new Set((m[String(k)] || []).map(String))];
  const out = [];
  const skipped = { non_demo_deals: 0, no_company: [], non_demo_contacts: new Set() };
  for (const d of deals) {
    if (COMMITTEE.closedStages.includes(cprop(d, "dealstage"))) continue;
    const co = ids(dealCompanies, d.id).sort((a, b) => Number(a) - Number(b)).map((id) => coById[id]).find(Boolean);
    if (!co) {
      skipped.no_company.push(String(d.id));
      continue;
    }
    if (!isDemoDomain(cprop(co, "domain"))) {
      skipped.non_demo_deals += 1; // a real company: nothing about it is read further, listed or written
      continue;
    }
    const onDeal = ids(dealContacts, d.id);
    const memberIds = [...new Set([...ids(companyContacts, co.id), ...onDeal])];
    const members = [];
    for (const id of memberIds) {
      const c = ctById[id];
      if (!c) continue;
      if (!isDemoEmail(cprop(c, "email"))) skipped.non_demo_contacts.add(id);
      else members.push(c);
    }
    out.push({ deal: d, company: co, members, onDeal: onDeal.filter((id) => members.some((m) => String(m.id) === id)) });
  }
  return { view: out, skipped: { ...skipped, non_demo_contacts: skipped.non_demo_contacts.size } };
}

function coverage(roleLists) {
  const has = (r) => roleLists.some((rs) => rs.includes(r));
  const single_threaded = roleLists.length === 1;
  const no_decision_maker = !has("DECISION_MAKER");
  const no_champion = !has("CHAMPION");
  return { contacts: roleLists.length, single_threaded, no_decision_maker, no_champion, covered: roleLists.length > 1 && !no_decision_maker && !no_champion };
}

function nameOf(c) {
  const p = c.properties || {};
  return [cstr(p.firstname), cstr(p.lastname)].filter(Boolean).join(" ") || cstr(p.email) || `contact ${c.id}`;
}

// the owning queue of a deal's task: the company's owner, else its form contact's rep queue, else sdr
function queueOf(company, onDealContacts) {
  const aq = cprop(company, "account_queue");
  if (COMMITTEE.aeQueues.includes(aq)) return aq;
  const q = onDealContacts.map((c) => cprop(c, "routed_to")).find((x) => COMMITTEE.repQueues.includes(x));
  return q || COMMITTEE.fallbackQueue;
}

function hasMarker(task, dealId) {
  return cstr(task?.properties?.hs_task_body).split("\n").some((l) => l.trim() === COMMITTEE.marker + dealId);
}

// the whole nightly run: roles to write, then coverage on the roles as they stand after those writes, then tasks
function planCommittee(reads) {
  const { dealTasks = {}, tasks = [], now = Date.now() } = reads;
  const { view, skipped } = committeeView(reads);
  const taskById = Object.fromEntries(tasks.map((t) => [String(t.id), t]));
  const iso = new Date(now).toISOString();

  // every committee contact once; behaviour needs the open demo deals each one is linked to
  const dealsOf = {};
  const contactById = {};
  for (const v of view) {
    for (const c of v.members) {
      contactById[String(c.id)] = c;
      dealsOf[String(c.id)] = dealsOf[String(c.id)] || [];
    }
    for (const id of v.onDeal) dealsOf[id].push(String(v.deal.id));
  }
  const plans = {};
  const role_updates = [];
  let handEdits = 0;
  for (const id of Object.keys(contactById).sort((a, b) => Number(a) - Number(b))) {
    const pl = planContactRole(contactById[id], dealsOf[id]);
    plans[id] = pl;
    if (pl.kept === "hand edit") handEdits += 1;
    if (pl.update) role_updates.push({ id, properties: pl.update });
  }

  const deals = [];
  const new_tasks = [];
  for (const v of view) {
    const d = v.deal;
    const did = String(d.id);
    const members = v.members.map((c) => ({
      id: String(c.id),
      email: cprop(c, "email"),
      name: nameOf(c),
      title: cprop(c, "jobtitle"),
      roles: plans[String(c.id)].roles,
      source: plans[String(c.id)].source,
    }));
    const flags = coverage(members.map((m) => m.roles));
    const company = cprop(v.company, "name") || cprop(v.company, "domain");
    const onDealContacts = v.onDeal.map((id) => contactById[id]).filter(Boolean);
    const queue = queueOf(v.company, onDealContacts);
    // a task this job opened for the deal earlier stays, needed or not (the rep closes it); "exists" either way
    let task = (dealTasks[did] || []).map((t) => taskById[String(t)]).some((t) => hasMarker(t, did)) ? "exists" : "not needed";
    if (task === "not needed" && (flags.single_threaded || flags.no_decision_maker)) {
      task = "created";
      const what = flags.no_decision_maker ? "find the decision maker" : "find a second contact";
      const missing = [flags.no_decision_maker ? "a decision maker" : null, flags.single_threaded ? "a second contact (single-threaded)" : null, flags.no_champion ? "a champion" : null].filter(Boolean);
      // linked to the deal and to one demo contact on it (the form contact first): the reset reaches tasks through contacts
      const anchor = [...onDealContacts].sort((a, b) => Number(Boolean(cprop(b, "last_submission_id"))) - Number(Boolean(cprop(a, "last_submission_id"))))[0] || v.members[0];
      new_tasks.push({
        deal_id: did,
        contact_id: anchor ? String(anchor.id) : null,
        properties: {
          hs_timestamp: new Date(now + COMMITTEE.taskDueHours * 3600e3).toISOString(),
          hs_task_subject: `[${queue}] Multi-thread: ${what} at ${company}`,
          hs_task_body: [
            `${COMMITTEE.marker}${did}`,
            `Deal: ${cprop(d, "dealname") || did}`,
            `Missing: ${missing.join("; ")}.`,
            `Committee (${members.length}):`,
            ...members.map((m) => `- ${m.name}${m.title ? `, ${m.title}` : ""}: ${m.roles.length ? m.roles.join(", ") : "no role"}${m.source ? ` (${m.source})` : ""}`),
            `Opened by the buying-committee job ${iso}. To set a role: rep decision webhook with { email, buying_role }.`,
          ].join("\n"),
          hs_task_status: "NOT_STARTED",
          hs_task_priority: COMMITTEE.taskPriority,
          hs_task_type: "TODO",
        },
      });
    }
    deals.push({ id: did, name: cprop(d, "dealname"), company_id: String(v.company.id), company, queue, members, ...flags, task });
  }
  const n = (f) => deals.filter(f).length;
  const counts = {
    open_deals: deals.length,
    single_threaded: n((x) => x.single_threaded),
    no_decision_maker: n((x) => x.no_decision_maker),
    no_champion: n((x) => x.no_champion),
    covered: n((x) => x.covered),
    contacts: Object.keys(contactById).length,
    role_updates: role_updates.length,
    hand_edits: handEdits,
    tasks_created: new_tasks.length,
    tasks_existing: n((x) => x.task === "exists"),
  };
  counts.changes = role_updates.length + new_tasks.length;
  return { deals, role_updates, new_tasks, skipped, counts };
}

function committeeSummary(p, iso) {
  const c = p.counts;
  return (
    `Buying committee ${iso}: ${c.open_deals} open deals (${c.single_threaded} single-threaded, ${c.no_decision_maker} no decision maker, ` +
    `${c.no_champion} no champion, ${c.covered} covered), ${c.contacts} contacts; ${c.role_updates} roles written (${c.hand_edits} hand edits kept), ` +
    `${c.tasks_created} tasks created, ${c.tasks_existing} already had one; skipped ${p.skipped.non_demo_deals} non-demo deals, ` +
    `${p.skipped.no_company.length} with no company, ${p.skipped.non_demo_contacts} non-demo contacts.`
  );
}

// the test path: {} runs now, { now } moves the clock (task due times), { dry_run: true } plans and writes nothing
function committeeSettings(body = {}, now = Date.now()) {
  const t = typeof body.now === "number" ? body.now : Date.parse(cstr(body.now));
  const at = Number.isFinite(t) ? t : now;
  return { write: body.dry_run !== true, now: at, now_iso: new Date(at).toISOString() };
}

// ---- the rep's override: a branch of the rep decision webhook ----
function validateRoleOverride(body = {}) {
  const errors = [];
  const email = cstr(body.email).toLowerCase();
  const contact_id = /^\d+$/.test(cstr(body.contact_id)) ? cstr(body.contact_id) : "";
  if (!email && !contact_id) errors.push("email or contact_id required");
  const raw = body.buying_role;
  const list = parseRoles(raw);
  let roles = [];
  let auto = false;
  const allowed = `buying_role must be one or more of ${COMMITTEE.roles.join(", ")}, or auto`;
  if (raw === undefined || raw === null || !list.length) errors.push(allowed);
  else if (list.includes("AUTO")) {
    if (list.length > 1) errors.push("auto cannot be mixed with roles");
    else auto = true;
  } else if (list.some((r) => !COMMITTEE.roles.includes(r))) errors.push(allowed);
  else roles = list;
  return { ok: errors.length === 0, errors, email, contact_id, roles, auto, dry_run: body.dry_run === true };
}

// contact: the GET read (null = 404). Never shows or writes a non-demo record.
function planRoleOverride(v, contact, now = Date.now()) {
  const iso = new Date(now).toISOString();
  if (!contact) return { status: 404, changed: false, write: false, message: "no contact with that email or id" };
  if (!isDemoEmail(cprop(contact, "email"))) return { status: 409, changed: false, write: false, message: "not a demo record: nothing written" };
  const p = contact.properties || {};
  const before = { hs_buying_role: parseRoles(p.hs_buying_role).join(";"), buying_role_source: cstr(p.buying_role_source), buying_role_reason: cstr(p.buying_role_reason) };
  let properties;
  if (v.auto) {
    // nothing to hand back: no role and no source (the job's own next run fills it)
    if (!before.hs_buying_role && !before.buying_role_source) properties = null;
    else properties = { hs_buying_role: "", buying_role_source: "", buying_role_reason: `Handed back to the committee job by a rep ${iso}.` };
  } else if (before.buying_role_source === "rep" && before.hs_buying_role === v.roles.join(";")) properties = null;
  else properties = { hs_buying_role: v.roles.join(";"), buying_role_source: "rep", buying_role_reason: `Set by a rep ${iso}.` };
  const changed = properties !== null;
  return {
    status: 200,
    changed,
    write: changed && !v.dry_run,
    contact_id: String(contact.id),
    email: cprop(contact, "email"),
    before,
    properties: properties || {},
    message: changed ? (v.dry_run ? "dry run: would write" : "role set") : "already set: nothing written",
  };
}

// ---- the weekly report's section: what is stored, counted. Reads only; guesses nothing ----
function committeeReport(reads) {
  const { view, skipped } = committeeView(reads);
  const deals = view.map((v) => ({ id: String(v.deal.id), ...coverage(v.members.map((c) => parseRoles(cprop(c, "hs_buying_role")))) }));
  const people = {};
  for (const v of view) for (const c of v.members) people[String(c.id)] = c;
  const by_role = Object.fromEntries(COMMITTEE.roles.map((r) => [r, 0]));
  const by_source = { title_rule: 0, behaviour: 0, rep: 0, enrichment: 0, none: 0 };
  for (const c of Object.values(people)) {
    for (const r of parseRoles(cprop(c, "hs_buying_role"))) by_role[r] = (by_role[r] || 0) + 1;
    const s = cprop(c, "buying_role_source");
    by_source[COMMITTEE.sources.includes(s) ? s : "none"] += 1;
  }
  const n = (f) => deals.filter(f).length;
  return {
    open_deals: deals.length,
    single_threaded: n((d) => d.single_threaded),
    no_decision_maker: n((d) => d.no_decision_maker),
    no_champion: n((d) => d.no_champion),
    covered: n((d) => d.covered),
    contacts: Object.keys(people).length,
    by_role,
    by_source,
    skipped_non_demo_deals: skipped.non_demo_deals,
    no_company: skipped.no_company.length,
  };
}

function committeeReportLine(r) {
  return `Committee: ${r.open_deals} open deals, ${r.single_threaded} single-threaded, ${r.no_decision_maker} with no decision maker, ${r.no_champion} with no champion, ${r.covered} covered; ${r.contacts} contacts (roles by source: ${r.by_source.title_rule} title rule, ${r.by_source.behaviour} behaviour, ${r.by_source.rep} rep, ${r.by_source.enrichment} enrichment, ${r.by_source.none} none).`;
}

function committeeMarkdown(r) {
  const roles = Object.entries(r.by_role).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
  return [
    "## Buying committee (open deals)",
    "",
    "| Open deals | Single-threaded | No decision maker | No champion | Covered |",
    "|---|---|---|---|---|",
    `| ${r.open_deals} | ${r.single_threaded} | ${r.no_decision_maker} | ${r.no_champion} | ${r.covered} |`,
    "",
    `Contacts on those deals' committees: ${r.contacts}. Roles held: ${roles}. Set by: title rule ${r.by_source.title_rule}, behaviour ${r.by_source.behaviour}, rep ${r.by_source.rep}, enrichment ${r.by_source.enrichment}, none ${r.by_source.none}.`,
    r.skipped_non_demo_deals ? `Left out: ${r.skipped_non_demo_deals} open deals on non-demo companies.` : "",
  ].filter((l, i, a) => !(l === "" && i === a.length - 1)).join("\n");
}

if (typeof module !== "undefined")
  module.exports = {
    COMMITTEE, titleRole, isDemoEmail, isDemoDomain, parseRoles, championWhy, jobWrote, planContactRole, committeeView, coverage, planCommittee,
    committeeSummary, committeeSettings, validateRoleOverride, planRoleOverride, committeeReport, committeeReportLine, committeeMarkdown,
  };
