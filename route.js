// Inbound lead routing: one pure function, no I/O.
// deploy.py pastes this file (plus glue.js) into the n8n Code node, so the tests here test what runs in n8n.
// Rules in plain words: RULES.md.

const CONFIG = {
  freeMailDomains: ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "proton.me", "aol.com"],
  competitorDomains: ["quantly.example.com"],
  highIntentSources: ["demo form", "pricing page"],
  aeQueues: ["enterprise_ae", "midmarket_ae", "smb_ae"],
  // someone gathering facts for a decision-maker: a small, low-intent lead goes to sdr instead of nurture (never to an AE)
  researchingForPhrases: [
    "my boss", "my manager", "my supervisor", "my director", "my ceo", "our ceo", "my founder", "our founder",
    "asked me to find out", "asked to find out", "asked me to look into", "asked me to research", "on behalf of",
  ],
  // hours until the first-touch task is due, per queue
  slaHours: { enterprise_ae: 1, midmarket_ae: 1, smb_ae: 4, sdr: 24, partnerships: 48 },
  lifecycleOrder: ["subscriber", "lead", "marketingqualifiedlead", "salesqualifiedlead", "opportunity", "customer", "evangelist", "other"],
  // feature 7: ISO-3166 alpha-2 code -> the spellings forms send (compared lowercased, accents and dots dropped).
  // Same map as hygiene.js HYGIENE.countries (a test checks): routing cleans at the door, the nightly job cleans imports and hand edits.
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
  // feature 7: a rep's reject holds the lead in the queue the reject sent it to (decision.js DECISION.reasons; a test checks).
  // nurture holds only until the recycle date; bad_timing is lifted early by a buying signal in the new form's message.
  rejectionHolds: { not_the_buyer: "sdr", no_budget: "nurture", bad_timing: "nurture", too_small: "nurture", spam_or_competitor: "disqualified" },
  liftedBySignal: ["bad_timing"],
};

const JUNK = /^(asdf+|test|qwerty|xxx+|n\/?a|none|\.+)$/i;
const BUYING_SIGNAL =
  /this week|asap|contract ends|budget|ready to buy|need a call|\bq[1-4]\b|before they start|evaluating|vendors?\b|security questionnaire|\bdpa\b|\bsso\b|procurement/i;
const PARTNER = /\bresell|\brefer\b|\breferral|\bpartner/i;
const SENIORITY = [
  [/\b(ceo|cro|cfo|coo|cto|founder|co-founder|owner|president|chief|vp|vice president)\b/i, 25, "exec"],
  [/\b(director|head)\b/i, 20, "director"],
  [/\b(manager|lead)\b/i, 12, "manager"],
];
const BUYER_FUNCTION = /sales|revenue|revops|growth|marketing op|sales systems|sales development/i;

function clean(v) {
  return typeof v === "string" ? v.trim() : v ?? "";
}

function countryKey(v) {
  return clean(String(v ?? "")).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\./g, "").replace(/\s+/g, " ").toLowerCase();
}

// ISO alpha-2 code for a known spelling, else null
function countryCode(v) {
  const k = countryKey(v);
  if (!k) return null;
  for (const [code, names] of Object.entries(CONFIG.countries)) if (names.includes(k)) return code;
  return null;
}

// "YYYY-MM-DD" from a HubSpot date (a day string, an ISO time or midnight epoch ms), "" when blank
function dayOf(v) {
  const s = clean(String(v ?? ""));
  if (!s) return "";
  return /^\d+$/.test(s) ? new Date(Number(s)).toISOString().slice(0, 10) : s.slice(0, 10);
}

function normalize(raw) {
  const email = clean(raw.email).toLowerCase();
  const domain = (clean(raw.domain) || email.split("@")[1] || "").toLowerCase();
  const n = parseInt(clean(String(raw.employees ?? "")), 10);
  return {
    first_name: clean(raw.first_name),
    last_name: clean(raw.last_name),
    email,
    company: clean(raw.company),
    domain,
    employees: Number.isFinite(n) && n > 0 ? n : null,
    job_title: clean(raw.job_title),
    country: countryCode(raw.country) || clean(raw.country).toUpperCase(),
    source: clean(raw.source).toLowerCase(),
    message: clean(raw.message),
  };
}

function validate(lead) {
  const errors = [];
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(lead.email)) errors.push("email missing or malformed");
  if (!lead.source) errors.push("source missing");
  return errors;
}

function isJunk(l) {
  const fields = [l.first_name, l.last_name, l.company, l.job_title].filter(Boolean);
  return (
    fields.some((f) => JUNK.test(f)) ||
    /^(test\s*)+$/i.test(l.message) ||
    /^test\./.test(l.domain)
  );
}

function isStudent(l) {
  return /student/i.test(l.job_title) || /(^|\.)edu$|\.edu\.|(^|\.)uni\./.test(l.domain);
}

function researchingFor(message) {
  const m = message.toLowerCase();
  return CONFIG.researchingForPhrases.some((p) => m.includes(p));
}

function segment(employees) {
  if (employees === null) return null;
  if (employees >= 1000) return "enterprise";
  if (employees >= 100) return "midmarket";
  return "smb";
}

function score(l) {
  const reasons = [];
  const e = l.employees;
  const size = e === null ? 5 : e >= 1000 ? 30 : e >= 100 ? 25 : e >= 20 ? 15 : e >= 2 ? 8 : 3;
  let seniority = /student/i.test(l.job_title) ? 0 : 5;
  let level = "individual";
  for (const [re, pts, name] of SENIORITY) {
    if (re.test(l.job_title)) {
      seniority = pts;
      level = name;
      break;
    }
  }
  const fn = BUYER_FUNCTION.test(l.job_title) ? 5 : 0;
  const fit = size + seniority + fn;
  reasons.push(`fit ${fit} (size ${e ?? "unknown"}, ${level}${fn ? ", buyer function" : ""})`);

  const srcPts = { "demo form": 25, "pricing page": 20, "contact form": 10, webinar: 10, "partner form": 10, "content download": 5, newsletter: 2 };
  const signal = BUYING_SIGNAL.exec(l.message);
  const intent = Math.min(40, (srcPts[l.source] ?? 5) + (signal ? 15 : 0));
  reasons.push(`intent ${intent} (${l.source}${signal ? `, said "${signal[0]}"` : ""})`);
  return { fit, intent, score: fit + intent, signal: Boolean(signal), reasons };
}

// a rep's reject (decision.js) still holds this contact: { queue, why } to keep it there, { lifted } when a signal frees it, or null
// rejection: { decision, reason, recycle_date, routed_to } as HubSpot holds them now
function rejectionHold(rejection, signal, now) {
  const r = rejection || {};
  const dest = CONFIG.rejectionHolds[r.reason];
  // only while the contact is still where the reject put it: recycled to sdr, re-routed or decided again = no hold
  if (r.decision !== "reject" || !dest || r.routed_to !== dest) return null;
  let why = `rejected by a rep (${r.reason}): stays in ${dest}`;
  if (dest === "nurture") {
    const until = dayOf(r.recycle_date);
    const today = new Date(now).toISOString().slice(0, 10);
    if (!until || until <= today) return null; // the recycle date has come: routed like anyone else
    if (signal && CONFIG.liftedBySignal.includes(r.reason)) return { lifted: `${r.reason} rejection lifted: buying signal in the new form` };
    why = `rejected by a rep (${r.reason}): stays in nurture until the recycle date ${until}`;
  }
  return { queue: dest, why };
}

function laterStage(current, proposed) {
  const o = CONFIG.lifecycleOrder;
  if (!current) return proposed;
  if (!proposed) return null;
  // HubSpot won't move a contact backwards; only send a stage that moves it forward
  return o.indexOf(proposed) > o.indexOf(current) ? proposed : null;
}

// ctx: { existingContactQueue, existingAccountQueue, existingLifecycle, rejection, now } read from HubSpot before routing
function route(raw, ctx = {}) {
  const lead = normalize(raw);
  const errors = validate(lead);
  if (errors.length) return { ok: false, errors, lead };

  const s = score(lead);
  const reasons = [...s.reasons];
  const freeMail = CONFIG.freeMailDomains.includes(lead.domain);
  const seg = segment(lead.employees);
  const highIntent = CONFIG.highIntentSources.includes(lead.source) || s.signal;
  const hold = rejectionHold(ctx.rejection, s.signal, ctx.now ?? Date.now());
  const held = Boolean(hold && hold.queue);
  let queue;

  if (isJunk(lead)) {
    queue = "disqualified";
    reasons.push("junk or test submission");
  } else if (CONFIG.competitorDomains.includes(lead.domain)) {
    queue = "disqualified";
    reasons.push("competitor domain");
  } else if (lead.source === "partner form" || PARTNER.test(lead.message)) {
    queue = "partnerships";
    reasons.push("partner or referral ask");
  } else if (isStudent(lead)) {
    queue = "nurture";
    reasons.push("student");
  } else if (freeMail && !lead.company) {
    queue = "nurture";
    reasons.push("personal email, no company");
  } else if (held) {
    queue = hold.queue;
    reasons.push(hold.why);
  } else if (CONFIG.aeQueues.includes(ctx.existingContactQueue)) {
    queue = ctx.existingContactQueue;
    reasons.push("contact already owned, kept with the same queue");
  } else if (!freeMail && CONFIG.aeQueues.includes(ctx.existingAccountQueue)) {
    // a shared domain means a shared company, except for gmail.com and the like
    queue = ctx.existingAccountQueue;
    reasons.push("company already owned by this queue");
  } else if (seg === null) {
    queue = "sdr";
    reasons.push("company size unknown, SDR researches first");
  } else if (highIntent) {
    queue = { enterprise: "enterprise_ae", midmarket: "midmarket_ae", smb: "smb_ae" }[seg];
    reasons.push(`${seg}, high intent`);
  } else if (seg === "smb" && researchingFor(lead.message)) {
    queue = "sdr";
    reasons.push("small company, low intent, but researching for a decision-maker: SDR qualifies");
  } else if (seg === "smb") {
    queue = "nurture";
    reasons.push("small company, low intent");
  } else {
    queue = "sdr";
    reasons.push(`${seg}, low intent, SDR qualifies first`);
  }

  const lifecycleFor = {
    enterprise_ae: "marketingqualifiedlead",
    midmarket_ae: "marketingqualifiedlead",
    smb_ae: "marketingqualifiedlead",
    sdr: "lead",
    partnerships: "other",
    nurture: lead.source === "newsletter" ? "subscriber" : "lead",
    disqualified: "other",
  };
  if (hold && hold.lifted) reasons.push(hold.lifted);
  // held: the rejection already set lead status, lifecycle and who works the lead, so this form only updates score, reason and touch
  const leadStatus = held ? null : queue === "disqualified" ? "UNQUALIFIED" : queue === "nurture" ? null : "NEW";
  const priority = s.score >= 70 ? "HIGH" : s.score >= 45 ? "MEDIUM" : "LOW";
  const due = held ? undefined : CONFIG.slaHours[queue];
  const name = [lead.first_name, lead.last_name].filter(Boolean).join(" ") || lead.email;
  const task =
    due === undefined
      ? null
      : {
          priority,
          dueHours: due,
          subject: `[${queue}] First touch: ${name}${lead.company ? `, ${lead.company}` : ""}`,
          body: [
            `Score ${s.score} (fit ${s.fit}, intent ${s.intent}).`,
            `Why this queue: ${reasons.slice(2).join("; ")}.`,
            lead.message ? `They wrote: "${lead.message}"` : "No message on the form.",
          ].join("\n"),
        };

  return {
    ok: true,
    lead,
    freeMail,
    queue,
    score: s.score,
    fit: s.fit,
    intent: s.intent,
    reasons,
    held,
    lifecycle: held ? null : laterStage(ctx.existingLifecycle, lifecycleFor[queue]),
    leadStatus,
    task,
  };
}

// ---- Feature 2: companies. One company per domain; the company holds the account owner (account_queue). ----
// existing: the HubSpot company found by domain, or undefined
function companyPlan(r, existing) {
  // no company record for personal email, students (their university is not a buyer), junk or competitors
  if (!r.ok || r.freeMail || !r.lead.domain || r.queue === "disqualified" || isStudent(r.lead)) return { action: "none" };
  const wanted = {
    domain: r.lead.domain,
    name: r.lead.company || r.lead.domain,
    numberofemployees: r.lead.employees === null ? null : String(r.lead.employees),
    country: r.lead.country || null,
    account_queue: CONFIG.aeQueues.includes(r.queue) ? r.queue : null,
  };
  if (!existing) {
    const properties = Object.fromEntries(Object.entries(wanted).filter(([, v]) => v !== null && v !== ""));
    return { action: "create", properties };
  }
  // an existing company only gets blanks filled: never rename it, never move its owner
  const have = existing.properties || {};
  const properties = Object.fromEntries(
    Object.entries(wanted).filter(([k, v]) => v !== null && v !== "" && k !== "domain" && (have[k] === null || have[k] === undefined || have[k] === "")),
  );
  // nothing to fill in: just link the contact to it
  return Object.keys(properties).length ? { action: "update", id: String(existing.id), properties } : { action: "link", id: String(existing.id) };
}

// ---- Feature 3: deals. An AE lead opens one deal; a contact who already has an OPEN deal doesn't get another. ----
// Feature 8 (gap (b) from feature 7): "has a deal" was HubSpot's num_associated_deals from the contact search, a count HubSpot
// fills in late, so a lifted lead's new deal depended on timing. Now the routing reads the contact's deals by association and
// counts the open ones: a closed-lost or closed-won deal never blocks a new one.
const CLOSED_STAGES = ["closedwon", "closedlost"];
function openDealCount(deals = []) {
  return deals.filter((d) => !CLOSED_STAGES.includes(String(d?.properties?.dealstage ?? ""))).length;
}
const DEAL = {
  amount: { enterprise_ae: 60000, midmarket_ae: 18000, smb_ae: 4800 }, // first-year value estimate by segment
  closeDays: { enterprise_ae: 90, midmarket_ae: 45, smb_ae: 21 },
};
function dealPlan(r, { duplicate = false, openDeals = 0, now = Date.now() } = {}) {
  if (!r.ok || !CONFIG.aeQueues.includes(r.queue) || duplicate || Number(openDeals) > 0) return null;
  return {
    dealname: `${r.lead.company || r.lead.domain}: inbound (${r.queue.replace("_ae", "")})`,
    pipeline: "default",
    dealstage: "appointmentscheduled",
    amount: String(DEAL.amount[r.queue]),
    closedate: new Date(now + DEAL.closeDays[r.queue] * 86400e3).toISOString(),
    description: `Opened by inbound routing. Score ${r.score}. ${r.reasons.slice(2).join("; ")}.`,
  };
}

// ---- Feature 4: UTM capture. First touch is set once and never overwritten; last touch follows every submission. ----
// Lists are short on purpose (RULES.md, "UTM rules"). Keys are compared after trim, lowercase, "www." dropped, spaces/hyphens -> "_".
const UTM = {
  sources: {
    google: ["google", "google.com", "adwords", "googleads", "google_ads", "gclid"],
    linkedin: ["linkedin", "linkedin.com", "lnkd", "lnkd.in", "li"],
    meta: ["meta", "facebook", "facebook.com", "fb", "instagram", "instagram.com", "ig"],
    bing: ["bing", "bing.com", "microsoft_ads", "bingads"],
    email: ["email", "e_mail", "newsletter"],
  },
  mediums: {
    cpc: ["cpc", "ppc", "paid", "paid_search", "paidsearch", "sem"],
    paid_social: ["paid_social", "paidsocial", "social_paid", "sponsored"],
    social: ["social", "organic_social"],
    email: ["email", "e_mail", "newsletter"],
    organic: ["organic", "seo"],
    referral: ["referral"],
    display: ["display", "banner"],
  },
};

function utmKey(v) {
  return clean(String(v ?? "")).toLowerCase().replace(/^www\./, "").replace(/[\s-]+/g, "_");
}

function lookup(table, v) {
  const k = utmKey(v);
  if (!k) return "";
  for (const [canon, aliases] of Object.entries(table)) if (aliases.includes(k)) return canon;
  return "other";
}

function normalizeUtm(raw = {}) {
  const src = utmKey(raw.utm_source);
  const campaign = clean(String(raw.utm_campaign ?? "")).toLowerCase().replace(/\s+/g, "_");
  let medium = lookup(UTM.mediums, raw.utm_medium);
  let source;
  if (src) source = lookup(UTM.sources, src);
  else if (clean(String(raw.gclid ?? ""))) [source, medium] = ["google", medium || "cpc"];
  else if (clean(String(raw.fbclid ?? ""))) [source, medium] = ["meta", medium || "paid_social"];
  // a tagged link that lost its source is bad tagging, not direct traffic
  else source = medium || campaign ? "other" : "direct";
  return { source, medium, campaign };
}

// existing: the contact's stored first_touch_* / last_touch_* (from the "Find contact" search), or undefined for a new contact
// returns the contact properties to write; empty strings are sent on purpose so a later direct visit clears old last-touch values
function attribution(raw, existing = {}, now = Date.now()) {
  const t = normalizeUtm(raw);
  const at = new Date(now).toISOString();
  const props = { last_touch_source: t.source, last_touch_medium: t.medium, last_touch_campaign: t.campaign, last_touch_at: at };
  if (clean(existing?.first_touch_source ?? "")) return props;
  return { first_touch_source: t.source, first_touch_medium: t.medium, first_touch_campaign: t.campaign, first_touch_at: at, ...props };
}

if (typeof module !== "undefined") module.exports = { route, normalize, companyPlan, dealPlan, openDealCount, normalizeUtm, attribution, countryCode, segment, CONFIG, DEAL, UTM };
