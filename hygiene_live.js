// Live check for feature 7 (nightly data hygiene + routing that respects a rep's rejection), run after a reset + `node replay_live.js`.
// The hygiene workflow stays inactive (its nightly schedule is off), so its test webhook doesn't listen: each hygiene run is a manual
// execution of its "Test run" trigger (n8n MCP execute_workflow, manual mode, with the body `prep` prints). Routing and rep decisions
// are active webhooks, so this script posts to them directly.
//
//   node hygiene_live.js prep                          7 messy leads (2 at once: the duplicate-company race), 5 rejects, 5 re-submits;
//                                                       prints the seed body and the two hygiene run bodies
//   node hygiene_live.js check seed=<id> h1=<id> h2=<id>   reads the 3 executions back from n8n and checks them
//   node hygiene_live.js lifted                        after check: the lifted L05 rejected for bad_timing again (feature 8, gap (a))
//
// Writes hygiene-live-<date>.json. N8N_URL and N8N_API_KEY come from .env (env.js) and are never printed.
const fs = require("node:fs");
const path = require("node:path");
const { readCsv } = require("./replay.js");
const { route } = require("./route.js");

const { loadEnv, need } = require("./env.js");
const env = loadEnv(); // .env path: env.js
const HYGIENE_ID = need(env, "INBOUND_WF_HYGIENE_ID"); // deploy.py prints it when it creates the workflow
const BASE = env.N8N_URL.replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the webhooks need the shared key (README, "Webhook key"): INBOUND_DEMO_WEBHOOK_KEY from .env (env.js), sent as x-demo-key, never printed
async function post(hook, body) {
  const res = await fetch(`${BASE}/webhook/${hook}`, { method: "POST", headers: { "content-type": "application/json", "x-demo-key": env.INBOUND_DEMO_WEBHOOK_KEY }, body: JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { http: res.status, ...json };
}
const api = async (p) => {
  const res = await fetch(BASE + "/api/v1" + p, { headers: { "X-N8N-API-KEY": env.N8N_API_KEY, accept: "application/json" } });
  if (res.status !== 200) throw new Error(`GET ${p.split("?")[0]} -> ${res.status}`);
  return res.json();
};
const clean = ({ routed_to_by_hand, ...l }) => l;
const L = readCsv(path.join(__dirname, "leads.csv")).map(clean);
const H = readCsv(path.join(__dirname, "hygiene-leads.csv")).map(clean);
const byId = Object.fromEntries([...L, ...H].map((l) => [l.id, l]));
const emailOf = (id) => byId[id].email.trim().toLowerCase();
const domainOf = (id) => (byId[id].domain || byId[id].email.split("@")[1]).trim().toLowerCase();

// my labels for every demo title (the expected answer, written by hand, not computed by hygiene.js)
const TITLES = {
  L01: "vp/sales", L02: "unknown/other", L03: "director/revops-ops", L04: "exec/founder", L05: "director/marketing", L06: "ic/sales",
  L07: "manager/revops-ops", L08: "student/other", L09: "exec/sales", L10: "manager/sales", L11: "manager/it", L12: "exec/founder",
  L13: "manager/other", L14: "director/sales", L15: "director/revops-ops", L16: "ic/other", L17: "manager/revops-ops", L18: "ic/marketing",
  L19: "ic/revops-ops", L20: "unknown/other", H01: "director/revops-ops", H02: "exec/founder", H03: "vp/marketing", H04: "ic/sales",
  H05: "unknown/other", H06: "director/it", H07: "exec/finance",
};
// countries planted by the seed run (an import's mess), and what the routing should have cleaned at the door
const SEED_COUNTRY = { L01: "usa", L07: " sweden", L11: "Nigeria" };
const COUNTRY_AFTER = { L01: "US", L07: "SE", L11: "NG", H01: "GB", H02: "GB", H03: "EUROPE", H04: "US", H05: "", H06: "DE", H07: "US" };
// rejects (rep decision webhook), then a new form from each (routing webhook)
const REJECTS = [
  { id: "L05", reason: "bad_timing", to: "nurture" },
  { id: "L12", reason: "no_budget", to: "nurture" },
  { id: "L14", reason: "spam_or_competitor", to: "disqualified" },
  { id: "L15", reason: "not_the_buyer", to: "sdr" },
  { id: "L10", reason: "too_small", to: "nurture" }, // the recycle case: the seed moves its recycle date to yesterday
];
const RESUBMITS = [
  { key: "L05_calm", id: "L05", source: "demo form", message: "Can we see the product?", want: "nurture", held: true },
  { key: "L12", id: "L12", source: "pricing page", message: "Ready to buy now, budget approved.", want: "nurture", held: true },
  { key: "L14", id: "L14", source: "demo form", message: "Need a call asap.", want: "disqualified", held: true },
  { key: "L15", id: "L15", source: "demo form", message: "Evaluating vendors, need a call this week.", want: "sdr", held: true },
  { key: "L05_hot", id: "L05", source: "demo form", message: "Our timing changed: need a call this week.", want: "smb_ae", held: false },
];

function newest(prefix) {
  const file = fs.readdirSync(__dirname).filter((f) => new RegExp(`^${prefix}-\\d{4}-\\d{2}-\\d{2}\\.json$`).test(f)).sort().pop();
  return { file, data: JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8")) };
}

async function prep() {
  const replayRun = newest("replay-live");
  const ids = Object.fromEntries(replayRun.data.first.map((r) => [r.id, String(r.contact_id)]));
  // H01 + H02: two people from one brand-new company at the same moment, the race that makes two companies for one domain
  const [h01, h02] = await Promise.all([post("inbound-lead-demo", H[0]), post("inbound-lead-demo", H[1])]);
  const leads = { H01: h01, H02: h02 };
  for (const l of H.slice(2)) leads[l.id] = await post("inbound-lead-demo", l);
  for (const l of H) ids[l.id] = String(leads[l.id].contact_id);
  const rejects = {};
  for (const r of REJECTS) rejects[r.id] = await post("inbound-rep-decision", { email: emailOf(r.id), decision: "reject", reason: r.reason, note: `hygiene live check: ${r.reason}` });
  await sleep(15000); // the routing reads the contact through HubSpot search, which lags a few seconds behind the decision's write
  const resubmits = {};
  for (const r of RESUBMITS) resubmits[r.key] = await post("inbound-lead-demo", { ...byId[r.id], source: r.source, message: r.message });
  const yesterday = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
  const seed = {
    seed: {
      // a bare company named after the domain is what HubSpot's own auto-create makes
      duplicates: [{ domain: domainOf("L01"), contact_id: ids.L01 }, { domain: domainOf("L19"), contact_id: ids.L19 }],
      contacts: [
        ...Object.entries(SEED_COUNTRY).map(([id, country]) => ({ id: ids[id], properties: { country } })),
        { id: ids.L09, properties: { first_touch_source: "" } }, // an import that lost its attribution
        { id: ids.L10, properties: { recycle_date: yesterday } },
      ],
    },
  };
  const out = { ran_at: new Date().toISOString(), replay_file: replayRun.file, ids, leads, rejects, resubmits, seed, yesterday };
  fs.writeFileSync(path.join(__dirname, `hygiene-live-${out.ran_at.slice(0, 10)}.json`), JSON.stringify(out, null, 1));
  for (const l of H) console.log(`run   ${l.id}  ${leads[l.id].http} ${leads[l.id].queue} company ${leads[l.id].company_action} ${leads[l.id].company_id}`);
  for (const r of REJECTS) console.log(`run   reject ${r.id} ${r.reason}: ${rejects[r.id].http} ${rejects[r.id].message}`);
  for (const r of RESUBMITS) console.log(`run   resubmit ${r.key.padEnd(8)} ${resubmits[r.key].http} ${resubmits[r.key].queue} held=${resubmits[r.key].held} task=${resubmits[r.key].task_id} deal=${resubmits[r.key].deal_id}`);
  console.log(`seed  ${JSON.stringify(seed)}`);
  console.log("h1    {}");
  console.log("h2    {}");
}

async function exec(id) {
  const e = await api(`/executions/${id}?includeData=true`);
  const rd = e.data?.resultData?.runData || {};
  const last = (rd["Summary"] || rd["Seed summary"])?.[0]?.data?.main?.[0]?.[0]?.json;
  return { workflowId: e.workflowId, status: e.status, mode: e.mode, out: last || {} };
}

// my own recount of the missing-field report from the raw read-back (not hygiene.js's missingFields)
function recount(s, emails) {
  const REP = ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr", "partnerships"];
  const AE = REP.slice(0, 3);
  const live = Object.fromEntries(s.companies.map((c) => [c.id, c]));
  const taskBy = Object.fromEntries(s.tasks.map((t) => [t.id, t]));
  const n = {};
  const add = (f) => { n[f] = (n[f] || 0) + 1; };
  const no = (v) => v === null || v === undefined || String(v).trim() === "";
  for (const c of s.contacts.filter((x) => emails.has(x.email))) {
    for (const f of ["routed_to", "lead_score", "routing_reason", "first_touch_source", "last_touch_source", "jobtitle", "country"]) if (no(c[f])) add(f);
    const cos = (s.contact_companies[c.id] || []).map((id) => live[id]).filter(Boolean);
    const ts = (s.contact_tasks[c.id] || []).map((id) => taskBy[id]).filter(Boolean);
    if (REP.includes(c.routed_to)) {
      if (no(c.hubspot_owner_id)) add("hubspot_owner_id");
      if (!cos.length) add("company");
      if (!ts.some((t) => t.subject.startsWith(`[${c.routed_to}] First touch: `))) add("first_touch_task");
    }
    if (AE.includes(c.routed_to) && cos.length && cos.every((co) => no(co.account_queue))) add("company.account_queue");
    if (c.routed_to === "nurture" && c.rep_decision === "reject" && ["no_budget", "bad_timing", "too_small"].includes(c.rejection_reason) && no(c.recycle_date)) add("recycle_date");
  }
  return n;
}

async function check(args) {
  const prev = newest("hygiene-live");
  const P = prev.data;
  const ids = P.ids;
  const ex = Object.fromEntries(args.map((a) => a.split("=")));
  for (const k of ["seed", "h1", "h2"]) if (!ex[k]) throw new Error(`missing ${k}=<execution id>`);
  const runs = { seed: await exec(ex.seed), h1: await exec(ex.h1), h2: await exec(ex.h2) };
  const wf = await api(`/workflows/${HYGIENE_ID}`);
  const s1 = runs.seed.out, h1 = runs.h1.out, h2 = runs.h2.out;
  const st = h2.stored || { contacts: [], companies: [], contact_companies: {}, contact_tasks: {}, company_contacts: {}, company_deals: {}, tasks: [] };
  const demoIds = Object.keys(TITLES);
  const demoEmails = new Set(demoIds.map(emailOf));
  const C = Object.fromEntries(st.contacts.map((c) => [c.email, c]));
  const c = (id) => C[emailOf(id)] || {};
  const demoDomains = new Set(demoIds.map(domainOf));
  const nonzero = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v > 0));
  // key order must not matter: HubSpot's batch read returns contacts in no fixed order, so counts come out in a different order (24 Nov)
  const norm = (x) => (Array.isArray(x) ? x.map(norm) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, norm(x[k])])) : x);
  const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

  // the duplicates the run should find: the 2 seeded copies, plus the race's domain if both race posts created a company
  const raced = P.leads.H01.company_id && P.leads.H02.company_id && String(P.leads.H01.company_id) !== String(P.leads.H02.company_id);
  const wantDup = [domainOf("L01"), domainOf("L19"), ...(raced ? [domainOf("H01")] : [])].sort();
  const foundDup = (h1.merges || []).map((m) => m.domain).filter((d) => demoDomains.has(d)).sort();
  const liveByDomain = {};
  for (const co of st.companies) (liveByDomain[co.domain] = liveByDomain[co.domain] || []).push(co.id);
  const merges = Object.fromEntries((h1.merges || []).map((m) => [m.domain, m]));
  // contacts that had a company before the merge: still linked, and to the kept company
  const h1s = h1.stored || { contact_companies: {}, contacts: [] };
  const linkedBefore = h1s.contacts.filter((x) => demoEmails.has(x.email) && (h1s.contact_companies[x.id] || []).length);
  const relinked = linkedBefore.filter((x) => {
    const d = x.email.split("@")[1];
    const keep = merges[d]?.keep;
    const now = st.contact_companies[x.id] || [];
    return now.some((id) => st.companies.find((co) => co.id === id)) && (!keep || now.includes(keep));
  });
  const movedDeals = (h1.merges || []).filter((m) => m.safe).flatMap((m) => m.move_deals.map((d) => [m.keep, d]));

  const expectMissing = { first_touch_source: 1, jobtitle: 2, country: 1 }; // L09 (seeded); L02 + H05 (no title in the CSVs); H05 (no country)
  const csvBlank = (f) => [...L, ...H].filter((l) => !String(l[f] || "").trim()).map((l) => l.id);
  const titleMiss = demoIds.filter((id) => `${c(id).title_seniority}/${c(id).title_function}` !== TITLES[id]);
  const countryWant = (id) => COUNTRY_AFTER[id] ?? byId[id].country.trim().toUpperCase();
  const countryMiss = demoIds.filter((id) => String(c(id).country ?? "") !== countryWant(id));
  const tasksOf = (id) => (st.contact_tasks[c(id).id] || []).map((t) => st.tasks.find((x) => x.id === t)).filter(Boolean);
  const recycleTask = tasksOf("L10").filter((t) => t.subject.startsWith("[sdr] First touch: "));
  const R = P.resubmits;
  const held = RESUBMITS.filter((r) => r.held);

  const checks = {
    "prep: 7 messy leads posted, all 200, queue + score = offline route()": H.every((l) => P.leads[l.id].http === 200 && P.leads[l.id].queue === route(l).queue && P.leads[l.id].score === route(l).score),
    "prep: country cleaned at the door (United Kingdom, uk -> GB; usa -> US; Deutschland -> DE); Europe left for the report": ["H01", "H02", "H04", "H06", "H03"].every((id) => c(id).country === COUNTRY_AFTER[id]),
    "prep: 5 rejects answered 200 and moved the lead (bad_timing, no_budget, too_small -> nurture; spam -> disqualified; not_the_buyer -> sdr)": REJECTS.every((r) => P.rejects[r.id].http === 200 && P.rejects[r.id].to === r.to),
    [`rejected lead + high-intent form: ${held.map((r) => r.key).join(", ")} stay where the reject put them; 0 AE queues, 0 tasks, 0 deals`]: held.every((r) => R[r.key].http === 200 && R[r.key].queue === r.want && R[r.key].held === true && !R[r.key].task_id && !R[r.key].deal_id),
    "bad_timing + a buying signal: L05 back to smb_ae (its company's owner) with a first-touch task": R.L05_hot.http === 200 && R.L05_hot.queue === "smb_ae" && R.L05_hot.held === false && Boolean(R.L05_hot.task_id),
    "3 hygiene runs: manual executions of the hygiene workflow, all succeeded; workflow inactive (nightly schedule off)": Object.values(runs).every((x) => x.workflowId === HYGIENE_ID && x.status === "success" && x.mode === "manual") && wf.active === false,
    "seed: 2 HubSpot-style copies made, 5 contacts set": (s1.seeded_companies || []).length === 2 && (s1.seeded_contacts || []).length === 5,
    "titles: seniority + function in HubSpot = my labels for 27/27": titleMiss.length === 0,
    "countries: usa -> US, sweden -> SE, Nigeria -> NG; the other 24 unchanged": countryMiss.length === 0,
    "countries: Europe is not written, and is listed as unknown": (h1.unknown_countries || []).some((u) => u.value === "EUROPE") && c("H03").country === "EUROPE",
    [`duplicates found = ${wantDup.join(", ")} (L06, L08, L20's HubSpot-made companies are one per domain, not duplicates)`]: same(foundDup, wantDup) && ["L06", "L08", "L20"].every((id) => !foundDup.includes(domainOf(id))),
    "merge: all safe, kept the oldest, archived the copies; 1 company per demo domain remains": wantDup.every((d) => merges[d]?.safe && same(liveByDomain[d], [merges[d].keep]) && merges[d].archive.every((a) => !st.companies.some((co) => co.id === a))) &&
      Object.entries(liveByDomain).filter(([d]) => demoDomains.has(d)).every(([, v]) => v.length === 1),
    [`merge: ${linkedBefore.length}/${linkedBefore.length} contacts with a company still linked, to the kept one; ${movedDeals.length} deals moved`]: relinked.length === linkedBefore.length &&
      movedDeals.every(([keep, d]) => (st.company_deals[keep] || []).includes(d)),
    "missing-field report (demo contacts): first_touch_source 1, jobtitle 2, country 1, every other field 0": same(nonzero(recount(st, demoEmails)), expectMissing) &&
      same(csvBlank("job_title").sort(), ["H05", "L02"]) && same(csvBlank("country"), ["H05"]),
    "missing-field report: the run's counts = my recount of what HubSpot holds": same(nonzero(h1.missing), nonzero(recount(st, new Set(st.contacts.map((x) => x.email))))) && same(h1.missing, h2.missing),
    "recycle: L10 (too_small, recycle date yesterday) -> sdr, OPEN, recycle date cleared, recycled_at set, 1 open [sdr] first-touch task": same(h1.recycled_ids, [ids.L10]) &&
      c("L10").routed_to === "sdr" && c("L10").hs_lead_status === "OPEN" && !c("L10").recycle_date && Boolean(c("L10").recycled_at) &&
      recycleTask.length === 1 && recycleTask[0].status === "NOT_STARTED" && same(h1.wrote?.tasks_created, [recycleTask[0].id]),
    "recycle: L12 (no_budget, recycle date not reached) left in nurture with its date": c("L12").routed_to === "nurture" && Boolean(c("L12").recycle_date) && c("L12").recycle_date > P.yesterday,
    "held leads after the runs: L12 nurture, L14 disqualified, L15 sdr, L05 smb_ae": c("L12").routed_to === "nurture" && c("L14").routed_to === "disqualified" && c("L15").routed_to === "sdr" && c("L05").routed_to === "smb_ae",
    "run again: 0 changes (0 contact or company writes, 0 merges, 0 recycles, 0 tasks)": h2.counts?.changes === 0 && (h2.merges || []).length === 0 && (h2.recycled_ids || []).length === 0 && (h2.wrote?.tasks_created || []).length === 0,
    "every hygiene run left one summary line": [h1, h2].every((x) => typeof x.summary === "string" && x.summary.startsWith("Data hygiene ") && !x.summary.includes("\n")),
  };
  const out = { ran_at: new Date().toISOString(), execution_ids: ex, raced, checks, misses: { titleMiss, countryMiss }, runs };
  fs.writeFileSync(path.join(__dirname, prev.file), JSON.stringify({ ...P, check: out }, null, 1));
  console.log(`run   seed ${s1.summary}`);
  console.log(`run   h1   ${h1.summary}`);
  console.log(`run   h2   ${h2.summary}`);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  console.log(`info  race: H01 + H02 ${raced ? "made 2 companies for one domain (both searches missed the other's write)" : "made 1 company (the second search saw the first)"}`);
  console.log(`info  merges: ${(h1.merges || []).map((m) => `${m.domain} keep ${m.keep} archive ${m.archive.join("+")} (${m.why})`).join("; ") || "none"}`);
  console.log(`info  non-demo duplicates reported: ${(h1.merges || []).filter((m) => !demoDomains.has(m.domain)).map((m) => m.domain).join(", ") || "none"}`);
  if (titleMiss.length || countryMiss.length) console.log(`info  title misses ${titleMiss.join(",")}; country misses ${countryMiss.map((id) => `${id}=${c(id).country}`).join(",")}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

// feature 8, gap (a): after `check`, L05 is back in smb_ae (a buying signal lifted its bad_timing reject) and still carries
// rep_decision = reject / bad_timing. The AE rejects it for bad_timing again: that must be a new decision, not "already recorded".
async function lifted() {
  const prev = newest("hygiene-live");
  const P = prev.data;
  const body = { email: emailOf("L05"), decision: "reject", reason: "bad_timing", note: "gap (a) live check: lifted, then bad_timing again" };
  const again = await post("inbound-rep-decision", body);
  const resend = await post("inbound-rep-decision", body);
  const newDeal = String(P.resubmits.L05_hot.deal_id);
  const checks = {
    "gap (a): lifted L05 (smb_ae, old reject bad_timing) rejected for bad_timing again -> 200, a new decision: smb_ae -> nurture, its new deal closed lost":
      again.http === 200 && again.changed === true && again.from === "smb_ae" && again.to === "nurture" && (again.written?.deals_closed || []).includes(newDeal),
    "gap (a): the same reject resent -> 200 'already recorded', nothing written": resend.http === 200 && resend.changed === false && /already recorded/.test(resend.message) && !resend.written,
  };
  fs.writeFileSync(path.join(__dirname, prev.file), JSON.stringify({ ...P, lifted: { ran_at: new Date().toISOString(), again, resend, checks } }, null, 1));
  console.log(`run   ${again.message}; resend: ${resend.message}`);
  for (const [k, v] of Object.entries(checks)) console.log(`${v ? "PASS" : "FAIL"}  ${k}`);
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

const [cmd, ...args] = process.argv.slice(2);
(cmd === "prep" ? prep() : cmd === "check" ? check(args) : cmd === "lifted" ? lifted() : Promise.reject(new Error("usage: node hygiene_live.js prep | check seed=<id> h1=<id> h2=<id> | lifted")))
  .catch((e) => { console.error(String(e.message || e)); process.exit(2); });
