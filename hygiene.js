// Nightly data hygiene (feature 7): pure functions, no I/O.
// deploy.py pastes this file (plus hygiene_glue.js) into the hygiene workflow's "Plan" Code node, so the tests here test what runs in n8n.
// Rules in plain words: RULES.md, "Data hygiene". Every field it reads or writes: fields.md.

const HYGIENE = {
  seniorities: ["exec", "vp", "director", "manager", "ic", "student", "unknown"],
  functions: ["sales", "marketing", "revops-ops", "it", "finance", "founder", "other"],
  // ISO-3166 alpha-2 code -> spellings (compared lowercased, accents and dots dropped). Same map as route.js CONFIG.countries (a test checks).
  // Short on purpose: a value not in here is left as it is and listed in the run's report, so someone adds it.
  countries: {
    US: ["us", "usa", "united states", "united states of america", "america"],
    GB: ["gb", "uk", "united kingdom", "great britain", "britain", "england", "scotland", "wales"],
    DE: ["de", "germany", "deutschland"],
    FR: ["fr", "france"],
    SE: ["se", "sweden", "sverige"],
    MX: ["mx", "mexico"],
    IN: ["in", "india"],
    NG: ["ng", "nigeria"],
    AU: ["au", "australia"],
    JP: ["jp", "japan"],
    BR: ["br", "brazil", "brasil"],
    PL: ["pl", "poland", "polska"],
    AE: ["ae", "uae", "united arab emirates"],
  },
  // copies of route.js / decision.js settings (a test checks they agree)
  repQueues: ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr", "partnerships"],
  aeQueues: ["enterprise_ae", "midmarket_ae", "smb_ae"],
  freeMailDomains: ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "proton.me", "aol.com"],
  lifecycleOrder: ["subscriber", "lead", "marketingqualifiedlead", "salesqualifiedlead", "opportunity", "customer", "evangelist", "other"],
  recycleReasons: ["no_budget", "bad_timing", "too_small"], // the rejections that send a lead to nurture with a recycle date
  sdrDueHours: 24,
  recycleStatus: "OPEN",
  // company writes (country codes, merges) go only to the made-up demo domains: this test portal also holds real companies, and the
  // first live run (24 Nov IST) rewrote 44 of their countries before this guard existed (restored the same day). Elsewhere: report only.
  demoDomain: /(^|\.)example\.com$/,
  // company fields a merge copies onto the kept company when the kept one is blank
  fillProps: ["name", "numberofemployees", "country", "account_queue", "hubspot_owner_id"],
  // the missing-field report, in this order (fields.md says who writes each one)
  requiredFields: [
    "routed_to", "lead_score", "routing_reason", "first_touch_source", "last_touch_source", "jobtitle", "country",
    "hubspot_owner_id", "company", "first_touch_task", "company.account_queue", "recycle_date",
  ],
  // the only contact fields the test path may set (to plant an import's mess or a past recycle date)
  seedContactProps: ["country", "recycle_date", "first_touch_source", "jobtitle"],
  examplesMax: 5,
};

const JUNK_TITLE = /^(asdf+|test|qwerty|xxx+|n\/?a|none|\.+|-+)$/i;
const SENIORITY_RULES = [
  ["student", /\b(student|intern|internship|phd candidate)\b/i],
  ["vp", /\b(vp|svp|evp|avp)\b|vice[\s-]+president/i],
  ["exec", /\b(ceo|cro|cfo|coo|cto|cmo|cio|ciso|chief|founder|president|managing director)\b|(?<!product )\bowner\b/i],
  ["director", /\b(director|dir|head)\b/i],
  ["manager", /\b(manager|mgr|lead|supervisor)\b/i],
];
// first match wins: "Marketing Operations Manager" is revops-ops, not marketing; "IT Procurement Lead" is it, not finance
const FUNCTION_RULES = [
  ["founder", /\b(founder|ceo)\b|chief executive|(?<!vice[\s-]+)\bpresident\b|managing director|(?<!product )\bowner\b/i],
  ["it", /\b(it|cto|cio|ciso)\b|information technology|engineer|developer|devops|infrastructure|security/i],
  ["revops-ops", /\brev\s?ops\b|revenue operations|sales operations|\bsales ops\b|marketing operations|\bmarketing ops\b|sales systems|\boperations\b|\bops\b|\bcoo\b/i],
  ["finance", /financ|\bcfo\b|accountant|accounting|controller|procurement|purchasing|treasur/i],
  ["sales", /\bsales\b|\bcro\b|chief revenue|\brevenue\b|account exec|business development|\b(sdr|bdr|ae)\b/i],
  ["marketing", /marketing|marketer|\bgrowth\b|\bcmo\b|demand gen|\bbrand\b|\bcontent\b|\bseo\b/i],
];

function txt(v) {
  return typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v).trim();
}

function blank(v) {
  return txt(v) === "";
}

function prop(x, k) {
  return x?.properties?.[k] ?? "";
}

function usableTitle(title) {
  const t = txt(title);
  return t && !JUNK_TITLE.test(t) ? t : "";
}

function seniorityOf(title) {
  const t = usableTitle(title);
  if (!t) return "unknown";
  for (const [level, re] of SENIORITY_RULES) if (re.test(t)) return level;
  return "ic";
}

function functionOf(title) {
  const t = usableTitle(title);
  if (!t) return "other";
  for (const [fn, re] of FUNCTION_RULES) if (re.test(t)) return fn;
  return "other";
}

function countryCode(v) {
  const k = txt(v).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\./g, "").replace(/\s+/g, " ").toLowerCase();
  if (!k) return null;
  for (const [code, names] of Object.entries(HYGIENE.countries)) if (names.includes(k)) return code;
  return null;
}

// "YYYY-MM-DD" from a HubSpot date (day string, ISO time, or midnight epoch ms), "" when blank
function dayOf(v) {
  const s = txt(v);
  if (!s) return "";
  return /^\d+$/.test(s) ? new Date(Number(s)).toISOString().slice(0, 10) : s.slice(0, 10);
}

function toMs(v) {
  const s = txt(v);
  return /^\d+$/.test(s) ? Number(s) : Date.parse(s);
}

function domainKey(d) {
  return txt(d).toLowerCase().replace(/^www\./, "");
}

// companies that share a domain, oldest first (created time, then id). A domain with one company is not a duplicate.
function duplicateGroups(companies) {
  const by = {};
  for (const c of companies) {
    const d = domainKey(prop(c, "domain"));
    if (d) (by[d] = by[d] || []).push(c);
  }
  const age = (c) => {
    const t = toMs(prop(c, "createdate") || c.createdAt);
    return Number.isFinite(t) ? t : Infinity;
  };
  return Object.keys(by)
    .sort()
    .filter((d) => by[d].length > 1)
    .map((d) => ({ domain: d, ids: by[d].sort((a, b) => age(a) - age(b) || Number(a.id) - Number(b.id)).map((c) => String(c.id)) }));
}

// keep the oldest, fill its blanks from the copies (oldest copy first), move the copies' contacts and deals, archive the copies.
// Safe only for a demo domain that is not personal email and has at most one owner (account_queue) across the copies.
function mergePlan(group, { companies, companyContacts = {}, companyDeals = {} }) {
  const byId = Object.fromEntries(companies.map((c) => [String(c.id), c]));
  const [keep, ...archive] = group.ids;
  const k = byId[keep];
  const fill = {};
  for (const f of HYGIENE.fillProps) {
    const have = prop(k, f);
    const empty = blank(have) || (f === "name" && domainKey(have) === group.domain); // HubSpot's auto-made companies are named after the domain
    if (!empty) continue;
    const from = archive.map((id) => prop(byId[id], f)).find((v) => !blank(v) && !(f === "name" && domainKey(v) === group.domain));
    if (from !== undefined) fill[f] = txt(from);
  }
  const owners = [...new Set(group.ids.map((id) => txt(prop(byId[id], "account_queue"))).filter(Boolean))];
  const moved = (assoc) => {
    const onKeep = new Set((assoc[keep] || []).map(String));
    return [...new Set(archive.flatMap((id) => (assoc[id] || []).map(String)))].filter((x) => !onKeep.has(x));
  };
  let safe = true;
  let why = "same domain, one owner";
  if (HYGIENE.freeMailDomains.includes(group.domain)) [safe, why] = [false, "personal email domain: report only"];
  else if (!HYGIENE.demoDomain.test(group.domain)) [safe, why] = [false, "not a demo domain (example.com): report only"];
  else if (owners.length > 1) [safe, why] = [false, `two owners: ${owners.join(", ")} (a person decides)`];
  return { domain: group.domain, keep, archive, safe, why, fill, move_contacts: moved(companyContacts), move_deals: moved(companyDeals) };
}

function forward(current, proposed) {
  const o = HYGIENE.lifecycleOrder;
  return !current || o.indexOf(proposed) > o.indexOf(current) ? proposed : null;
}

// a nurture lead whose recycle date has come (today counts): back to sdr with a first-touch task. null = nothing to do.
// tasks: this contact's tasks; an open [sdr] first-touch task already there (a retry) means no second one.
function recycle(contact, tasks, now) {
  const p = contact.properties || {};
  if (p.routed_to !== "nurture") return null;
  const until = dayOf(p.recycle_date);
  const iso = new Date(now).toISOString();
  const today = iso.slice(0, 10);
  if (!until || until > today) return null;
  const rejected = blank(p.rejection_reason) ? "" : `; rejected by ${txt(p.decision_queue) || "a rep"}: ${txt(p.rejection_reason)}`;
  const properties = {
    routed_to: "sdr",
    recycle_date: "",
    recycled_at: iso,
    hs_lead_status: HYGIENE.recycleStatus,
    routing_reason: `recycled from nurture ${today} (recycle date ${until}${rejected}): SDR re-qualifies`,
  };
  const stage = forward(p.lifecyclestage, "lead");
  if (stage) properties.lifecyclestage = stage;
  const open = tasks.some((t) => String(prop(t, "hs_task_subject")).startsWith("[sdr] First touch: ") && prop(t, "hs_task_status") !== "COMPLETED");
  let task = null;
  if (!open) {
    const name = [p.firstname, p.lastname].filter((x) => !blank(x)).join(" ") || p.email || `contact ${contact.id}`;
    task = {
      hs_timestamp: new Date(now + HYGIENE.sdrDueHours * 3600e3).toISOString(),
      hs_task_subject: `[sdr] First touch: ${name}${blank(p.company) ? "" : `, ${txt(p.company)}`}`,
      hs_task_body: [
        `Recycled from nurture: recycle date ${until} reached (${iso}).`,
        rejected ? `Rejected earlier by ${txt(p.decision_queue) || "a rep"}: ${txt(p.rejection_reason)}.` : "No rejection on record.",
        blank(p.decision_note) ? "No note from the rep." : `Rep's note: "${txt(p.decision_note)}"`,
        "Re-qualify: has the timing or budget changed?",
      ].join("\n"),
      hs_task_status: "NOT_STARTED",
      hs_task_priority: "MEDIUM",
      hs_task_type: "TODO",
    };
    if (!blank(p.hubspot_owner_id)) task.hubspot_owner_id = txt(p.hubspot_owner_id);
  }
  return { properties, task };
}

// what each routed contact lacks, on the state this run leaves behind (its own fixes already applied)
function missingFields({ contacts, companiesById, companiesOf, tasksOf }) {
  const missing = Object.fromEntries(HYGIENE.requiredFields.map((f) => [f, 0]));
  const examples = Object.fromEntries(HYGIENE.requiredFields.map((f) => [f, []]));
  const miss = (f, c) => {
    missing[f] += 1;
    if (examples[f].length < HYGIENE.examplesMax) examples[f].push(c.properties.email || String(c.id));
  };
  for (const c of contacts) {
    const p = c.properties;
    for (const f of ["routed_to", "lead_score", "routing_reason", "first_touch_source", "last_touch_source", "jobtitle", "country"]) if (blank(p[f])) miss(f, c);
    const q = p.routed_to;
    const cos = companiesOf(c.id).map((id) => companiesById[id]).filter(Boolean);
    if (HYGIENE.repQueues.includes(q)) {
      if (blank(p.hubspot_owner_id)) miss("hubspot_owner_id", c);
      if (!cos.length) miss("company", c);
      if (!tasksOf(c.id).some((t) => String(prop(t, "hs_task_subject")).startsWith(`[${q}] First touch: `))) miss("first_touch_task", c);
    }
    if (HYGIENE.aeQueues.includes(q) && cos.length && !cos.some((co) => !blank(prop(co, "account_queue")))) miss("company.account_queue", c);
    if (q === "nurture" && p.rep_decision === "reject" && HYGIENE.recycleReasons.includes(p.rejection_reason) && blank(p.recycle_date)) miss("recycle_date", c);
  }
  return { missing, examples };
}

// input: fresh HubSpot reads by id. contactCompanies / contactTasks / companyContacts / companyDeals: id -> [ids]
function plan({ contacts = [], companies = [], contactCompanies = {}, companyContacts = {}, companyDeals = {}, tasks = [], contactTasks = {}, now }) {
  const taskById = Object.fromEntries(tasks.map((t) => [String(t.id), t]));
  const tasksOfRead = (id) => (contactTasks[String(id)] || []).map((t) => taskById[String(t)]).filter(Boolean);

  // duplicate companies
  const merges = duplicateGroups(companies).map((g) => mergePlan(g, { companies, companyContacts, companyDeals }));
  const safe = merges.filter((m) => m.safe);
  const keeper_of = {};
  for (const m of safe) for (const id of m.archive) keeper_of[id] = m.keep;
  const archived = new Set(Object.keys(keeper_of));
  const association_inputs = {
    contacts: safe.flatMap((m) => m.move_contacts.map((id) => ({ from: { id: m.keep }, to: { id } }))),
    deals: safe.flatMap((m) => m.move_deals.map((id) => ({ from: { id: m.keep }, to: { id } }))),
  };

  // countries (contacts and companies) and merge fills
  const unknown_countries = [];
  let countryFixes = 0;
  const countryFix = (object, id, value) => {
    if (blank(value)) return null;
    const code = countryCode(value);
    if (!code) {
      unknown_countries.push({ object, id: String(id), value: txt(value) });
      return null;
    }
    if (code === value) return null;
    countryFixes += 1;
    return code;
  };
  const company_updates = [];
  const skipped_companies = [];
  for (const co of companies) {
    if (archived.has(String(co.id))) continue;
    if (!HYGIENE.demoDomain.test(domainKey(prop(co, "domain")))) {
      skipped_companies.push(String(co.id));
      continue;
    }
    const m = safe.find((x) => x.keep === String(co.id));
    const props = { ...(m ? m.fill : {}) };
    const fixed = countryFix("company", co.id, props.country ?? prop(co, "country"));
    if (fixed) props.country = fixed;
    if (Object.keys(props).length) company_updates.push({ id: String(co.id), properties: props });
  }

  // contacts: titles, country, recycle
  const contact_updates = [];
  const new_tasks = [];
  const recycled_ids = [];
  let titleUpdates = 0;
  for (const c of contacts) {
    const p = c.properties || {};
    const props = {};
    const sen = seniorityOf(p.jobtitle);
    const fn = functionOf(p.jobtitle);
    if (p.title_seniority !== sen) props.title_seniority = sen;
    if (p.title_function !== fn) props.title_function = fn;
    if (Object.keys(props).length) titleUpdates += 1;
    const fixed = countryFix("contact", c.id, p.country);
    if (fixed) props.country = fixed;
    const r = recycle(c, tasksOfRead(c.id), now);
    if (r) {
      Object.assign(props, r.properties);
      recycled_ids.push(String(c.id));
      if (r.task) new_tasks.push({ contact_id: String(c.id), properties: r.task });
    }
    if (Object.keys(props).length) contact_updates.push({ id: String(c.id), properties: props });
  }

  // the missing-field report runs on the state after this run's own writes
  const updOf = (list) => Object.fromEntries(list.map((u) => [u.id, u.properties]));
  const cu = updOf(contact_updates);
  const cou = updOf(company_updates);
  const after = contacts.map((c) => ({ id: String(c.id), properties: { ...c.properties, ...(cu[String(c.id)] || {}) } }));
  const companiesById = Object.fromEntries(
    companies.filter((co) => !archived.has(String(co.id))).map((co) => [String(co.id), { ...co, properties: { ...co.properties, ...(cou[String(co.id)] || {}) } }]),
  );
  const companiesOf = (id) => [...new Set((contactCompanies[String(id)] || []).map((x) => keeper_of[String(x)] || String(x)))];
  const tasksOf = (id) => [...tasksOfRead(id), ...new_tasks.filter((t) => t.contact_id === String(id)).map((t) => ({ properties: t.properties }))];
  const { missing, examples } = missingFields({ contacts: after, companiesById, companiesOf, tasksOf });

  const archive_company_ids = [...archived];
  const counts = {
    contacts: contacts.length,
    companies: companies.length,
    title_updates: titleUpdates,
    country_updates: countryFixes,
    duplicate_domains: merges.length,
    merged: safe.length,
    report_only: merges.length - safe.length,
    recycled: recycled_ids.length,
  };
  counts.changes =
    contact_updates.length + company_updates.length + archive_company_ids.length + new_tasks.length + association_inputs.contacts.length + association_inputs.deals.length;
  return {
    contact_updates,
    company_updates,
    merges,
    keeper_of,
    association_inputs,
    archive_company_ids,
    new_tasks,
    recycled_ids,
    unknown_countries,
    skipped_companies,
    missing,
    missing_examples: examples,
    counts,
  };
}

// the one line each run leaves behind (run output only: nothing is sent to a person)
function summaryLine(p, run) {
  const c = p.counts;
  const unknown = [...new Set(p.unknown_countries.map((u) => u.value))];
  const gaps = Object.entries(p.missing).filter(([, n]) => n > 0).map(([f, n]) => `${f} ${n}`);
  return (
    `Data hygiene ${run.now_iso}: ${c.contacts} contacts, ${c.companies} companies checked; ` +
    `${c.title_updates} titles mapped, ${c.country_updates} countries fixed (${unknown.length} unknown${unknown.length ? `: ${unknown.join(", ")}` : ""}); ` +
    `${c.duplicate_domains} duplicate domain${c.duplicate_domains === 1 ? "" : "s"} (${c.merged} merged, ${c.report_only} report only); ` +
    `${c.recycled} recycled to sdr; missing: ${gaps.length ? gaps.join(", ") : "none"}.`
  );
}

// the schedule cleans with the real clock; the test path may seed demo duplicates and a few contact fields, nothing else
function runSettings(body = {}, now = Date.now()) {
  const s = body.seed || {};
  const id = (v) => (/^\d+$/.test(txt(v)) ? txt(v) : null);
  const companies = (Array.isArray(s.duplicates) ? s.duplicates : [])
    .map((d) => ({ domain: domainKey(d?.domain), contact: id(d?.contact_id) }))
    .filter((d) => HYGIENE.demoDomain.test(d.domain) && d.contact)
    .map((d) => ({
      properties: { domain: d.domain, name: d.domain }, // what HubSpot's own auto-create makes: a bare company named after the domain
      associations: [{ to: { id: d.contact }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 280 }] }],
    }));
  const contacts = (Array.isArray(s.contacts) ? s.contacts : [])
    .filter((c) => id(c?.id))
    .map((c) => ({ id: id(c.id), properties: Object.fromEntries(HYGIENE.seedContactProps.filter((k) => k in (c.properties || {})).map((k) => [k, txt(c.properties[k])])) }))
    .filter((c) => Object.keys(c.properties).length);
  return { mode: body.seed ? "seed" : "clean", write: body.dry_run !== true, now, now_iso: new Date(now).toISOString(), seed: { companies, contacts } };
}

if (typeof module !== "undefined")
  module.exports = { HYGIENE, seniorityOf, functionOf, countryCode, dayOf, duplicateGroups, mergePlan, recycle, missingFields, plan, summaryLine, runSettings };
