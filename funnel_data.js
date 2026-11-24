// Synthetic data for the funnel report (feature 8): 300 made-up leads and what happens to them downstream, from a fixed seed.
// Same seed, same leads, same plan: the live check and the offline recount both start from here.
//   node funnel_data.js        rewrites funnel-leads.csv (committed) and prints the mix
// Every email and company domain is on example.com: <company>.funnel.example.com, plus the competitor quantly.example.com.
const fs = require("node:fs");
const path = require("node:path");
const { route, normalizeUtm, CONFIG } = require("./route.js");
const { replay } = require("./replay.js");

const SEED = 20261124;
const N = 300;
const COLUMNS = ["id", "first_name", "last_name", "email", "company", "domain", "employees", "job_title", "country", "source", "message", "utm_source", "utm_medium", "utm_campaign", "kind", "phase"];

// mulberry32: small, seedable, good enough for test data
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
// weighted pick: [[value, weight], ...]
function wpick(r, pairs) {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [v, w] of pairs) if ((x -= w) < 0) return v;
  return pairs[pairs.length - 1][0];
}

const FIRST = ["Ava", "Ben", "Chloe", "Dev", "Elena", "Farah", "Gabe", "Hana", "Ivan", "Jade", "Kofi", "Lena", "Marco", "Nia", "Omar", "Priya", "Quinn", "Rosa", "Sami", "Tara", "Uma", "Victor", "Wen", "Ximena", "Yusuf", "Zoe", "Arjun", "Bea", "Carlos", "Dana", "Emil", "Freya", "Goran", "Isla", "Jonas", "Keiko", "Luis", "Maya", "Noor", "Oscar"];
const LAST = ["Adams", "Berg", "Costa", "Dubois", "Eze", "Fischer", "Garcia", "Huang", "Ito", "Jensen", "Khan", "Lopez", "Meyer", "Nowak", "Okafor", "Patel", "Quist", "Rossi", "Silva", "Tanaka", "Ueda", "Varga", "Weber", "Xu", "Yilmaz", "Zimmer", "Ahmed", "Brown", "Chen", "Diaz"];
const CO_A = ["Acorn", "Basalt", "Cobalt", "Driftwood", "Ember", "Fjord", "Granite", "Harbor", "Indigo", "Juniper", "Kestrel", "Lumen", "Meridian", "Nimbus", "Orchid", "Pinnacle", "Quarry", "Redwood", "Summit", "Tidal", "Umber", "Vertex", "Willow", "Zephyr", "Atlas", "Beacon", "Cedar", "Delta", "Echo", "Falcon"];
const CO_B = ["Logistics", "Health", "Analytics", "Labs", "Freight", "Systems", "Foods", "Energy", "Robotics", "Finance", "Media", "Retail", "Software", "Security", "Clinics", "Insurance"];
// [title, weight]: exec / VP / director / manager / IC mix
const TITLES = [
  ["CEO", 4], ["Founder", 4], ["Chief Revenue Officer", 2], ["COO", 2], ["VP of Sales", 5], ["VP Marketing", 4],
  ["Director of Revenue Operations", 5], ["Head of Sales", 5], ["Head of Growth", 3], ["Director of Marketing", 4],
  ["Sales Manager", 6], ["Marketing Operations Manager", 5], ["RevOps Lead", 4], ["Customer Success Manager", 3],
  ["Account Executive", 6], ["SDR", 4], ["Marketing Specialist", 5], ["Data Analyst", 4], ["Software Engineer", 4], ["Office Manager", 3], ["Operations Coordinator", 3],
];
const COUNTRIES = [["US", 38], ["GB", 14], ["DE", 9], ["FR", 6], ["SE", 4], ["IN", 8], ["AU", 6], ["BR", 4], ["PL", 3], ["MX", 3], ["United Kingdom", 2], ["usa", 2], ["Deutschland", 1]];
// channel -> [utm_source, utm_medium, campaigns, form sources with weights]; raw values are messy on purpose (routing cleans them)
const CHANNELS = [
  [{ s: ["google", "GOOGLE", "Google Ads"], m: ["cpc", "CPC", "ppc"], c: ["brand_search", "Routing Q4", "competitor_terms"], f: [["pricing page", 4], ["demo form", 3], ["content download", 2], ["contact form", 1]] }, 26],
  [{ s: ["linkedin", "LinkedIn ", "lnkd.in"], m: ["paid_social", "Paid Social"], c: ["abm_enterprise", "RevOps Webinar", "lead_gen_form"], f: [["content download", 4], ["webinar", 3], ["demo form", 2]] }, 20],
  [{ s: ["facebook", "fb", "instagram"], m: ["paid_social", "paidsocial"], c: ["lookalike_nov", "retarget"], f: [["content download", 5], ["newsletter", 2], ["contact form", 1]] }, 8],
  [{ s: ["bing", "Bing"], m: ["cpc", "PPC"], c: ["brand", "crm_routing"], f: [["pricing page", 3], ["demo form", 2]] }, 5],
  [{ s: ["newsletter", "email"], m: ["email"], c: ["weekly_digest", "Nov Product Update"], f: [["webinar", 3], ["newsletter", 3], ["contact form", 2]] }, 10],
  [{ s: ["g2", "capterra", "partner-blog"], m: ["referral", "review_site"], c: ["listing", ""], f: [["demo form", 4], ["contact form", 2], ["pricing page", 2]] }, 9],
  [{ s: [""], m: [""], c: [""], f: [["demo form", 4], ["contact form", 4], ["pricing page", 2]] }, 22], // direct: no UTMs
];
const SIGNAL_MSG = [
  "Evaluating vendors for Q1, need a call.", "Our contract ends in March, need a call this week.", "Budget approved, want pricing asap.",
  "We need SSO and a DPA before procurement signs.", "Ready to buy, comparing two vendors.", "Security questionnaire attached, evaluating now.",
];
const PLAIN_MSG = [
  "Want to see how lead routing works.", "Curious about the HubSpot sync.", "Just downloaded the guide.", "How does round robin work?",
  "Looking around for ideas.", "", "Saw the webinar, interesting.", "Do you integrate with Salesforce?",
];
const RESEARCH_MSG = ["My boss asked me to find out more.", "Asked to find out what this costs, on behalf of our ops lead."];
const SIGNAL_P = { "demo form": 0.45, "pricing page": 0.35, "contact form": 0.2, webinar: 0.1, "content download": 0.05, newsletter: 0.02 };

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function sizeOf(r) {
  const b = wpick(r, [["micro", 20], ["small", 30], ["mid", 30], ["ent", 14], ["unknown", 6]]);
  if (b === "unknown") return "";
  const [lo, hi] = { micro: [2, 19], small: [20, 99], mid: [100, 999], ent: [1000, 20000] }[b];
  return String(lo + Math.floor(r() * (hi - lo + 1)));
}

function generate(seed = SEED) {
  const r = rng(seed);
  const companies = [];
  const used = new Set();
  const emails = new Set();
  const person = () => {
    for (;;) {
      const f = pick(r, FIRST);
      const l = pick(r, LAST);
      if (!used.has(f + l)) {
        used.add(f + l);
        return [f, l];
      }
    }
  };
  const newCompany = () => {
    for (;;) {
      const name = `${pick(r, CO_A)} ${pick(r, CO_B)}`;
      const domain = `${slug(name)}.funnel.example.com`;
      if (!companies.some((c) => c.domain === domain)) {
        const c = { name, domain, employees: sizeOf(r), country: wpick(r, COUNTRIES) };
        companies.push(c);
        return c;
      }
    }
  };
  const channelFields = () => {
    const ch = wpick(r, CHANNELS);
    const source = wpick(r, ch.f);
    return { source, utm_source: pick(r, ch.s), utm_medium: ch.s[0] ? pick(r, ch.m) : "", utm_campaign: ch.s[0] ? pick(r, ch.c) : "" };
  };
  const message = (source, kind) => {
    if (kind === "partner") return pick(r, ["We resell CRM tools in the Nordics, can we partner?", "Interested in your referral program for agencies."]);
    if (r() < (SIGNAL_P[source] ?? 0.05)) return pick(r, SIGNAL_MSG);
    if (r() < 0.06) return pick(r, RESEARCH_MSG);
    return pick(r, PLAIN_MSG);
  };

  const leads = [];
  for (let i = 0; i < N; i++) {
    const kind = wpick(r, [["normal", 85], ["junk", 3], ["student", 4], ["competitor", 2.5], ["partner", 5.5]]);
    const [first, last] = person();
    const ch = channelFields();
    let lead;
    if (kind === "junk") {
      const d = `junk-${i}.funnel.example.com`;
      lead = { first_name: pick(r, ["asdf", "test", "qwerty"]), last_name: pick(r, ["asdf", "xxx", "test"]), email: `${slug(first)}.${i}@${d}`, company: pick(r, ["test", "asdf", "n/a"]), domain: d, employees: "", job_title: "test", country: "US", message: "test" };
    } else if (kind === "student") {
      const d = `${pick(r, ["northfield", "lakeside", "hillcrest", "riverbend"])}-university.funnel.example.com`;
      lead = { first_name: first, last_name: last, email: `${slug(first)}.${slug(last)}@${d}`, company: "", domain: d, employees: "", job_title: pick(r, ["MBA Student", "Student", "Marketing Intern"]), country: wpick(r, COUNTRIES), message: pick(r, ["Researching CRMs for my thesis.", "Class project on sales tools."]) };
    } else if (kind === "competitor") {
      lead = { first_name: first, last_name: last, email: `${slug(first)}.${slug(last)}@quantly.example.com`, company: "Quantly", domain: "quantly.example.com", employees: "60", job_title: pick(r, ["Account Executive", "Product Manager"]), country: "FR", message: "Comparing notes on your routing features." };
    } else {
      // ~1 in 7 normal leads is a second person from a company already in the data
      const repeat = companies.length > 10 && r() < 0.14;
      const c = repeat ? pick(r, companies) : newCompany();
      lead = { first_name: first, last_name: last, email: `${slug(first)}.${slug(last)}@${c.domain}`, company: c.name, domain: c.domain, employees: c.employees, job_title: wpick(r, TITLES), country: c.country, repeat };
      if (kind === "partner" && r() < 0.5) ch.source = "partner form";
    }
    if (emails.has(lead.email)) lead.email = lead.email.replace("@", `.${i}@`);
    emails.add(lead.email);
    lead.message = lead.message ?? message(ch.source, kind);
    leads.push({ ...lead, ...ch, kind, phase: lead.repeat ? 2 : 1 });
  }
  // second contacts at a company go after every first contact, so the routing's company search has caught up with the first one
  const ordered = [...leads.filter((l) => l.phase === 1), ...leads.filter((l) => l.phase === 2)];
  return ordered.map((l, i) => {
    const out = { id: `F${String(i + 1).padStart(3, "0")}` };
    for (const k of COLUMNS.slice(1)) out[k] = l[k] === undefined ? "" : l[k];
    return out;
  });
}

function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(leads) {
  return [COLUMNS.join(","), ...leads.map((l) => COLUMNS.map((k) => csvCell(l[k])).join(","))].join("\n") + "\n";
}

// what the live routing will do with them, in posting order (same code: route.js, through replay.js's HubSpot-state model)
function offline(leads) {
  const form = (l) => Object.fromEntries(Object.entries(l).filter(([k]) => !["kind", "phase"].includes(k)));
  return replay(leads.map(form)).map((x, i) => ({
    id: x.id,
    email: leads[i].email.toLowerCase(),
    queue: x.queue,
    score: x.score,
    source: normalizeUtm(leads[i]).source,
    company_action: x.company_action,
    deal: Boolean(x.deal),
    task: Boolean(x.task_created),
    due_hours: x.task ? x.task.dueHours : null,
  }));
}

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
// what reps and deals do afterwards, seeded. Better-scored leads are somewhat more likely to be accepted and won, with noise.
//   touch: the rep did the first touch (task completed); decision: accept | reject (with reason) | none; deal: won | lost | open
function simulate(routed, seed = SEED) {
  const r = rng(seed + 1);
  const plan = [];
  for (const x of routed) {
    if (x.queue === "partnerships") {
      plan.push({ id: x.id, touch: r() < 0.5, decision: null, reason: null, deal: null });
      continue;
    }
    if (!["enterprise_ae", "midmarket_ae", "smb_ae", "sdr"].includes(x.queue)) continue;
    const touch = r() < 0.8;
    let decision = null;
    let reason = null;
    let deal = null;
    if (touch && r() < 0.8) {
      const pAccept = clamp(0.12 + (0.7 * (x.score - 25)) / 65 + (r() - 0.5) * 0.25, 0.05, 0.9);
      if (r() < pAccept) {
        decision = "accept";
        if (CONFIG.aeQueues.includes(x.queue)) {
          const pWin = clamp(0.15 + (0.45 * (x.score - 40)) / 55 + (r() - 0.5) * 0.2, 0.08, 0.75);
          const d = r();
          deal = d < pWin ? "won" : d < pWin + (1 - pWin) * 0.55 ? "lost" : "open";
        }
      } else {
        decision = "reject";
        const small = ["smb_ae", "sdr"].includes(x.queue);
        reason = wpick(r, [["not_the_buyer", 22], ["bad_timing", 26], ["no_budget", 20], ["too_small", small ? 16 : 0], ["duplicate", 6], ["spam_or_competitor", 5]]);
      }
    }
    plan.push({ id: x.id, touch, decision, reason, deal });
  }
  return plan;
}

module.exports = { SEED, N, COLUMNS, rng, generate, toCsv, offline, simulate };

if (require.main === module) {
  const leads = generate(SEED);
  fs.writeFileSync(path.join(__dirname, "funnel-leads.csv"), toCsv(leads));
  const routed = offline(leads);
  const plan = simulate(routed, SEED);
  const tally = (xs, f) => xs.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});
  const band = (s) => (s >= 70 ? "70+" : s >= 45 ? "45-69" : "0-44");
  console.log(`wrote funnel-leads.csv: ${leads.length} leads (seed ${SEED})`);
  console.log("kinds  ", JSON.stringify(tally(leads, (l) => l.kind)));
  console.log("phase  ", JSON.stringify(tally(leads, (l) => l.phase)));
  console.log("queues ", JSON.stringify(tally(routed, (x) => x.queue)));
  console.log("bands  ", JSON.stringify(tally(routed, (x) => band(x.score))));
  console.log("sources", JSON.stringify(tally(routed, (x) => x.source)));
  console.log("plan   ", JSON.stringify(tally(plan, (p) => `${p.decision || (p.touch ? "touch only" : "untouched")}${p.reason ? `:${p.reason}` : ""}${p.deal ? `:${p.deal}` : ""}`)));
  console.log("company", JSON.stringify(tally(routed, (x) => x.company_action)), "deals", routed.filter((x) => x.deal).length, "tasks", routed.filter((x) => x.task).length);
}
