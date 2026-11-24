// Run: node --test   (from this folder)
// Feature 8: the weekly funnel report (lead -> MQL -> SQL -> deal -> won, SLA hit rate, conversion by score band). RULES.md, "Funnel report".
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { FUNNEL, isDemoEmail, runSettings, bandOf, build, fisherOneSided, scoreTest, dealMoves, markdown, summaryLine, pages } = require("./funnel.js");
const { CONFIG } = require("./route.js");
const { DECISION } = require("./decision.js");

const NOW = Date.UTC(2026, 10, 25, 12); // the report's clock
const H = 3600e3;
const T0 = NOW - 30 * H; // when the leads came in

let n = 0;
// one routed demo contact; tasks/deals are attached through the association maps, as HubSpot returns them
function lead(props, { deals = [], tasks = [] } = {}) {
  n += 1;
  const id = String(1000 + n);
  return {
    contact: { id, properties: { email: `p${n}@co${n}.funnel.example.com`, routed_to: "smb_ae", lead_score: "60", first_touch_source: "google", createdate: new Date(T0).toISOString(), last_submission_id: `s${n}`, ...props } },
    deals: deals.map((d, i) => ({ id: `${id}d${i}`, properties: { dealstage: "appointmentscheduled", amount: "4800", ...d } })),
    tasks: tasks.map((t, i) => ({ id: `${id}t${i}`, properties: t })),
  };
}
const ftTask = (queue, { created = T0, dueHours = CONFIG.slaHours[queue], done = null, subject = null } = {}) => ({
  hs_task_subject: subject || `[${queue}] First touch: Someone, Co`,
  hs_task_status: done === null ? "NOT_STARTED" : "COMPLETED",
  hs_createdate: new Date(created).toISOString(),
  hs_timestamp: new Date(created + dueHours * H).toISOString(),
  hs_task_completion_date: done === null ? null : new Date(done).toISOString(),
});
function input(leads, extra = {}) {
  return {
    contacts: leads.map((l) => l.contact),
    deals: leads.flatMap((l) => l.deals),
    tasks: leads.flatMap((l) => l.tasks),
    contactDeals: Object.fromEntries(leads.map((l) => [l.contact.id, l.deals.map((d) => d.id)])),
    contactTasks: Object.fromEntries(leads.map((l) => [l.contact.id, l.tasks.map((t) => t.id)])),
    now: NOW,
    since: NOW - 7 * 86400e3,
    ...extra,
  };
}

test("demo scope: only emails on example.com (or a subdomain of it) are demo records", () => {
  for (const e of ["a@x.funnel.example.com", "Leo@Quantly.Example.com ", "b@example.com"]) assert.equal(isDemoEmail(e), true, e);
  for (const e of ["ceo@sony.com", "x@example.com.evil.test", "x@notexample.com", "x@example.co", "", null, undefined, "example.com"]) assert.equal(isDemoEmail(e), false, String(e));
});

test("run settings: a 7-day window on the real clock; a test run may move the clock, plant records, or ask for deal moves", () => {
  const real = runSettings({}, NOW);
  assert.deepEqual([real.mode, real.now, real.since, real.test_clock, real.plant, real.close_deals], ["report", NOW, NOW - 7 * 86400e3, false, [], []]);
  const t = runSettings({ now: new Date(NOW + H).toISOString(), since: "2026-11-20T00:00:00Z", plant: [{ id: "1", properties: { email: "x@sony.com" } }] }, NOW);
  assert.deepEqual([t.mode, t.now, t.since, t.test_clock, t.plant.length], ["report", NOW + H, Date.parse("2026-11-20T00:00:00Z"), true, 1]);
  const c = runSettings({ close_deals: [{ deal_id: "123", stage: "closedwon" }, { deal_id: "abc", stage: "closedwon" }, { deal_id: "9", stage: "contractsent" }, { deal_id: 77, stage: "closedlost", reason: "lost_to_competitor" }] }, NOW);
  assert.equal(c.mode, "close_deals");
  assert.deepEqual(c.close_deals, [{ deal_id: "123", stage: "closedwon", reason: "" }, { deal_id: "77", stage: "closedlost", reason: "lost_to_competitor" }]);
  assert.equal(runSettings({ close_deals: Array.from({ length: 150 }, (_, i) => ({ deal_id: String(i + 1), stage: "closedwon" })) }, NOW).close_deals.length, 100);
  assert.deepEqual(pages(0), [{ after: "0" }]);
  assert.deepEqual(pages(250), [{ after: "0" }, { after: "100" }, { after: "200" }]);
  assert.equal(pages(5000).length, FUNNEL.maxPages);
});

test("stages: lead -> MQL (reached a sales rep) -> SQL (a rep accepted) -> deal -> won, by first-touch source", () => {
  const leads = [
    lead({ routed_to: "enterprise_ae", rep_decision: "accept", decision_queue: "enterprise_ae" }, { deals: [{ dealstage: "closedwon", amount: "60000" }] }),
    lead({ routed_to: "midmarket_ae", rep_decision: "accept", decision_queue: "midmarket_ae", first_touch_source: "linkedin" }, { deals: [{ dealstage: "closedlost" }] }),
    lead({ routed_to: "sdr", rep_decision: "accept", decision_queue: "sdr" }), // SQL with no deal: an SDR accept opens none
    lead({ routed_to: "sdr", rep_decision: "reject", rejection_reason: "not_the_buyer", decision_queue: "smb_ae" }, { deals: [{ dealstage: "closedlost" }] }),
    lead({ routed_to: "disqualified", rep_decision: "reject", rejection_reason: "spam_or_competitor", decision_queue: "smb_ae" }, { deals: [{ dealstage: "closedlost" }] }),
    lead({ routed_to: "nurture", rep_decision: "reject", rejection_reason: "bad_timing", decision_queue: "sdr", recycle_date: "2027-02-21" }),
    lead({ routed_to: "smb_ae" }, { deals: [{}] }), // MQL, nobody decided yet
    lead({ routed_to: "partnerships", first_touch_source: "direct" }), // not a sales lead
    lead({ routed_to: "nurture", first_touch_source: "direct" }),
    lead({ routed_to: "disqualified", first_touch_source: "" }),
  ];
  const r = build(input(leads));
  assert.deepEqual(r.stages.counts, { lead: 10, mql: 7, sql: 3, deal: 2, won: 1 });
  assert.deepEqual(r.stages.rates, { lead_to_mql: 0.7, mql_to_sql: 0.429, sql_to_deal: 0.667, deal_to_won: 0.5 });
  assert.equal(r.partnerships, 1);
  assert.equal(r.won_amount, 60000);
  const src = Object.fromEntries(r.by_source.map((s) => [s.source, s]));
  assert.deepEqual(src.google, { source: "google", lead: 6, mql: 6, sql: 2, deal: 1, won: 1 });
  assert.deepEqual(src.linkedin, { source: "linkedin", lead: 1, mql: 1, sql: 1, deal: 1, won: 0 });
  assert.equal(src["(none)"].lead, 1, "a blank first touch is counted, not dropped");
  assert.deepEqual(r.rejections, { total: 3, by_reason: { not_the_buyer: 1, no_budget: 0, bad_timing: 1, too_small: 0, duplicate: 0, spam_or_competitor: 1 } });
  assert.equal(r.accepted, 3);
  assert.deepEqual(r.recycle, { waiting: 1, due: 0 });
  assert.deepEqual(r.queues, { enterprise_ae: 1, midmarket_ae: 1, smb_ae: 1, sdr: 2, partnerships: 1, nurture: 2, disqualified: 2 });
});

test("SLA: the first first-touch task per lead; done by its due time = hit, done late or open past due = miss, open and not due = pending", () => {
  const leads = [
    lead({ routed_to: "enterprise_ae" }, { tasks: [ftTask("enterprise_ae", { done: T0 + 20 * 60e3 })] }), // hit, 20 min
    lead({ routed_to: "enterprise_ae" }, { tasks: [ftTask("enterprise_ae", { done: T0 + 2 * H })] }), // miss (1 h SLA), 120 min
    lead({ routed_to: "enterprise_ae" }, { tasks: [ftTask("enterprise_ae")] }), // open, 30 h past: miss
    lead({ routed_to: "partnerships" }, { tasks: [ftTask("partnerships")] }), // open, due in 48 h: pending
    // AE said not_the_buyer: the AE task (first) counts, not the later SDR task
    lead({ routed_to: "sdr", rep_decision: "reject", rejection_reason: "not_the_buyer", decision_queue: "smb_ae" }, {
      tasks: [ftTask("sdr", { created: T0 + H }), ftTask("smb_ae", { done: T0 + 10 * 60e3 })],
    }),
    // a rep's own task is not a first-touch task
    lead({ routed_to: "smb_ae" }, { tasks: [{ ...ftTask("smb_ae"), hs_task_subject: "Call back about pricing" }] }),
    lead({ routed_to: "nurture" }),
  ];
  const r = build(input(leads));
  assert.deepEqual(r.sla.by_queue.enterprise_ae, { tasks: 3, hit: 1, miss: 2, pending: 0, hit_rate: 0.333, median_minutes: 70 });
  assert.deepEqual(r.sla.by_queue.smb_ae, { tasks: 1, hit: 1, miss: 0, pending: 0, hit_rate: 1, median_minutes: 10 });
  assert.deepEqual(r.sla.by_queue.partnerships, { tasks: 1, hit: 0, miss: 0, pending: 1, hit_rate: null, median_minutes: null });
  assert.equal(r.sla.by_queue.sdr.tasks, 0);
  assert.deepEqual(r.sla.overall, { tasks: 5, hit: 2, miss: 2, pending: 1, hit_rate: 0.5, median_minutes: 20 });
  assert.equal(r.sla.no_task_in_rep_queue, 1, "the smb_ae lead with no first-touch task is flagged, not silently a hit");
});

test("score bands: 0-44, 45-69, 70+ (the task priority bands); MQL->SQL and win rate per band with counts", () => {
  assert.deepEqual([0, 44, 45, 69, 70, 100].map(bandOf), ["0-44", "0-44", "45-69", "45-69", "70+", "70+"]);
  assert.equal(bandOf(""), "none");
  assert.equal(bandOf("abc"), "none");
  const leads = [
    lead({ lead_score: "80", routed_to: "enterprise_ae", rep_decision: "accept", decision_queue: "enterprise_ae" }, { deals: [{ dealstage: "closedwon" }] }),
    lead({ lead_score: "75", routed_to: "midmarket_ae", rep_decision: "accept", decision_queue: "midmarket_ae" }, { deals: [{ dealstage: "closedlost" }] }),
    lead({ lead_score: "72", routed_to: "smb_ae", rep_decision: "accept", decision_queue: "smb_ae" }, { deals: [{}] }),
    lead({ lead_score: "50", routed_to: "sdr", rep_decision: "reject", rejection_reason: "bad_timing", decision_queue: "sdr" }),
    lead({ lead_score: "30", routed_to: "sdr" }),
    lead({ lead_score: "20", routed_to: "nurture" }),
  ];
  const b = Object.fromEntries(build(input(leads)).bands.map((x) => [x.band, x]));
  assert.deepEqual(b["70+"], { band: "70+", leads: 3, mql: 3, sql: 3, mql_to_sql: 1, deals: 3, won: 1, lost: 1, open: 1, win_rate: 0.5 });
  assert.deepEqual(b["45-69"], { band: "45-69", leads: 1, mql: 1, sql: 0, mql_to_sql: 0, deals: 0, won: 0, lost: 0, open: 0, win_rate: null });
  assert.deepEqual(b["0-44"], { band: "0-44", leads: 2, mql: 1, sql: 0, mql_to_sql: 0, deals: 0, won: 0, lost: 0, open: 0, win_rate: null });
});

test("does the score predict anything: one-sided Fisher exact test, top band vs bottom band, 'not enough data' when counts are small", () => {
  // hypergeometric by hand: P(X >= 8), N=20, K=10, n=10 = (45*45 + 10*10 + 1) / 184756
  assert.ok(Math.abs(fisherOneSided(8, 10, 2, 10) - 2126 / 184756) < 1e-12);
  assert.ok(Math.abs(fisherOneSided(0, 10, 0, 10) - 1) < 1e-12);
  const yes = scoreTest({ k: 30, n: 40 }, { k: 8, n: 30 });
  assert.equal(yes.verdict, "higher");
  assert.ok(yes.p < 0.05);
  assert.match(yes.text, /^Yes: 70\+ 75% \(30\/40\) vs 0-44 27% \(8\/30\), one-sided Fisher p < 0\.001/);
  const flat = scoreTest({ k: 12, n: 30 }, { k: 11, n: 30 });
  assert.equal(flat.verdict, "no clear difference");
  assert.match(flat.text, /^No clear difference/);
  const small = scoreTest({ k: 5, n: 6 }, { k: 0, n: 4 });
  assert.equal(small.verdict, "not enough data");
  assert.equal(small.p, null);
  assert.match(small.text, new RegExp(`^Not enough data: 70\\+ n=6, 0-44 n=4 \\(need ${FUNNEL.minN} in each\\)`));
});

test("non-demo records are never counted: a real company's contact in the read, its deal and task, and a planted record are all left out", () => {
  const demo = [
    lead({ routed_to: "enterprise_ae", rep_decision: "accept", decision_queue: "enterprise_ae" }, { deals: [{ dealstage: "closedwon", amount: "60000" }], tasks: [ftTask("enterprise_ae", { done: T0 + 60e3 })] }),
    lead({ routed_to: "sdr" }, { tasks: [ftTask("sdr")] }),
  ];
  const base = build(input(demo));
  const real = lead({ email: "buyer@sony.com", routed_to: "enterprise_ae", rep_decision: "accept", decision_queue: "enterprise_ae", lead_score: "99" }, {
    deals: [{ dealstage: "closedwon", amount: "999999" }], tasks: [ftTask("enterprise_ae", { done: T0 + 60e3 })],
  });
  const withReal = build(input([...demo, real]));
  const planted = build(input(demo, { planted: [{ id: "999", properties: { email: "planted@not-a-demo.invalid", routed_to: "enterprise_ae", rep_decision: "accept", lead_score: "95" } }] }));
  for (const r of [withReal, planted]) {
    for (const k of ["stages", "by_source", "sla", "bands", "score_test", "rejections", "recycle", "queues", "won_amount"]) assert.deepEqual(r[k], base[k], k);
    assert.equal(r.scope.excluded_non_demo, 1);
    assert.equal(r.scope.counted, 2);
    assert.ok(!r.rows.some((x) => !isDemoEmail(x.email)));
  }
  assert.deepEqual(withReal.scope.excluded_ids, [real.contact.id]);
  assert.equal(base.scope.excluded_non_demo, 0);
});

test("deal moves (test path only): demo deals only, closed won or lost, already there = skipped; a real company's deal is refused", () => {
  const deals = [
    { id: "1", properties: { dealstage: "appointmentscheduled" } },
    { id: "2", properties: { dealstage: "appointmentscheduled" } },
    { id: "3", properties: { dealstage: "closedwon" } },
    { id: "4", properties: { dealstage: "appointmentscheduled" } },
  ];
  const dealContacts = { 1: ["c1"], 2: ["c2"], 3: ["c1"], 4: [] };
  const contactEmails = { c1: "a@x.funnel.example.com", c2: "ceo@sony.com" };
  const asked = [
    { deal_id: "1", stage: "closedlost", reason: "lost_to_competitor" },
    { deal_id: "2", stage: "closedwon", reason: "" },
    { deal_id: "3", stage: "closedwon", reason: "" },
    { deal_id: "4", stage: "closedwon", reason: "" },
    { deal_id: "5", stage: "closedwon", reason: "" },
  ];
  const m = dealMoves(asked, { deals, dealContacts, contactEmails, now: NOW });
  assert.deepEqual(m.updates, [{ id: "1", properties: { dealstage: "closedlost", closedate: new Date(NOW).toISOString(), closed_lost_reason: "lost_to_competitor" } }]);
  assert.deepEqual(m.skipped, ["3"]);
  assert.deepEqual(m.refused.map((x) => x.deal_id), ["2", "4", "5"]);
  assert.match(m.refused[0].why, /not a demo contact/);
  assert.match(m.refused[1].why, /no contact/);
  assert.match(m.refused[2].why, /not found/);
});

test("same input, same report: two runs agree to the number; the summary line and the markdown say synthetic data", () => {
  const leads = [lead({ routed_to: "enterprise_ae", rep_decision: "accept", decision_queue: "enterprise_ae", lead_score: "77" }, { deals: [{ dealstage: "closedwon" }], tasks: [ftTask("enterprise_ae", { done: T0 + 5 * 60e3 })] })];
  const a = build(input(leads));
  assert.deepEqual(build(input(leads)), a);
  const line = summaryLine(a);
  assert.match(line, /^Funnel report 2026-11-25T12:00:00\.000Z \(since 2026-11-18T12:00:00\.000Z\): 1 leads -> 1 MQL -> 1 SQL -> 1 deals -> 1 won; SLA hit rate 100% \(1\/1\); /);
  assert.ok(!line.includes("\n"));
  const md = markdown(a);
  assert.match(md, /synthetic data/i);
  assert.match(md, /\| 70\+ \|/);
  assert.match(md, /Does the score predict anything\?/);
});

test("funnel.js copies of the other modules' settings agree with them", () => {
  assert.deepEqual(FUNNEL.salesQueues, [...CONFIG.aeQueues, "sdr"]);
  assert.deepEqual(FUNNEL.reasons, Object.keys(DECISION.reasons));
  assert.deepEqual(Object.keys(FUNNEL.slaHours), Object.keys(CONFIG.slaHours));
  assert.deepEqual(FUNNEL.slaHours, CONFIG.slaHours);
});

test("the n8n funnel workflow holds funnel.js + funnel_glue.js, keeps its weekly trigger, and its report path writes nothing", () => {
  const wf = path.join(__dirname, "funnel-workflow.json");
  assert.ok(fs.existsSync(wf), "run python3 deploy.py");
  const w = JSON.parse(fs.readFileSync(wf, "utf8"));
  const pure = fs.readFileSync(path.join(__dirname, "funnel.js"), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
  const glue = fs.readFileSync(path.join(__dirname, "funnel_glue.js"), "utf8").replace(/\r\n/g, "\n");
  // git on the Windows drive may check files out with CRLF; deploy.py reads them as LF
  assert.equal(w.nodes.find((x) => x.name === "Report").parameters.jsCode, pure + "\n" + glue, "live workflow is out of date: run python3 deploy.py");
  assert.ok(w.nodes.find((x) => x.name === "Run settings").parameters.jsCode.startsWith(pure + "\n"), "Run settings is out of date: run python3 deploy.py");
  assert.ok(w.nodes.some((x) => x.type === "n8n-nodes-base.scheduleTrigger"), "weekly schedule node");
  // every node the report path can reach (the Mode switch's fallback output) is a read: search, batch read, or a GET
  const byName = Object.fromEntries(w.nodes.map((x) => [x.name, x]));
  const seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const out of w.connections[name]?.main || []) for (const c of out || []) walk(c.node);
  };
  const modeOuts = w.connections.Mode.main;
  for (const c of modeOuts[modeOuts.length - 1]) walk(c.node);
  const http = [...seen].map((s) => byName[s]).filter((x) => x.type === "n8n-nodes-base.httpRequest");
  assert.ok(http.length >= 4);
  for (const h of http) {
    const url = String(h.parameters.url);
    const read = h.parameters.method === "GET" || /\/search|batch\/read|\$json\.url/.test(url);
    assert.ok(read, `${h.name} is not a read`);
  }
  // the per-item batch reads go only to read endpoints (funnel_glue's plans)
  for (const kind of Object.values(FUNNEL.readUrls)) assert.match(kind, /batch\/read$/);
});

// ---- the synthetic data: 300 leads from a fixed seed (funnel_data.js) ----
test("synthetic leads: same seed, same 300 leads; all on example.com; the committed CSV is the generator's output", () => {
  const { generate, SEED, toCsv } = require("./funnel_data.js");
  const a = generate(SEED);
  assert.deepEqual(generate(SEED), a);
  assert.notDeepEqual(generate(SEED + 1), a);
  assert.equal(a.length, 300);
  assert.equal(new Set(a.map((l) => l.email)).size, 300);
  for (const l of a) {
    assert.ok(isDemoEmail(l.email), l.email);
    assert.ok(l.email.endsWith(".funnel.example.com") || l.email.endsWith("@quantly.example.com"), l.email);
  }
  const csv = fs.readFileSync(path.join(__dirname, "funnel-leads.csv"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(csv, toCsv(a), "run node funnel_data.js to rewrite funnel-leads.csv");
  // the reset workflow knows every one of them
  const reset = JSON.parse(fs.readFileSync(path.join(__dirname, "reset-workflow.json"), "utf8")).nodes.find((x) => x.name === "Demo records").parameters.jsCode;
  for (const l of a) assert.ok(reset.includes(`"${l.email}"`), `reset misses ${l.email}`);
});

test("synthetic leads: a realistic mix (every queue, every band, junk, students, competitors, partners, repeat companies)", () => {
  const { generate, SEED, offline } = require("./funnel_data.js");
  const leads = generate(SEED);
  const routed = offline(leads);
  const count = (f) => routed.filter(f).length;
  for (const q of Object.keys(CONFIG.slaHours).concat(["nurture", "disqualified"])) assert.ok(count((r) => r.queue === q) >= 5, q);
  for (const b of ["0-44", "45-69", "70+"]) assert.ok(count((r) => bandOf(r.score) === b) >= 30, b);
  assert.ok(leads.filter((l) => l.kind === "junk").length >= 5);
  assert.ok(leads.filter((l) => l.kind === "student").length >= 5);
  assert.ok(leads.filter((l) => l.kind === "competitor").length >= 3);
  assert.ok(leads.filter((l) => l.kind === "partner").length >= 5);
  assert.ok(leads.filter((l) => l.phase === 2).length >= 15, "second contacts at an existing company");
  // repeat contacts come after every first contact, so the routing's company search has caught up
  const firstPhase2 = leads.findIndex((l) => l.phase === 2);
  assert.ok(leads.slice(firstPhase2).every((l) => l.phase === 2));
  for (const s of ["google", "linkedin", "meta", "bing", "email", "other", "direct"]) assert.ok(routed.filter((r) => r.source === s).length >= 5, s);
});

test("downstream plan: seeded, decisions only for sales queues, better scores somewhat more likely to be accepted", () => {
  const { generate, SEED, offline, simulate } = require("./funnel_data.js");
  const leads = generate(SEED);
  const routed = offline(leads);
  const plan = simulate(routed, SEED);
  assert.deepEqual(simulate(routed, SEED), plan);
  const byId = Object.fromEntries(routed.map((r) => [r.id, r]));
  for (const p of plan) {
    assert.ok(FUNNEL.salesQueues.includes(byId[p.id].queue) || (byId[p.id].queue === "partnerships" && !p.decision), p.id);
    if (p.reason === "too_small") assert.ok(["smb_ae", "sdr"].includes(byId[p.id].queue), p.id);
    if (p.deal) assert.ok(p.decision === "accept" && CONFIG.aeQueues.includes(byId[p.id].queue), p.id);
  }
  const rate = (band) => {
    const d = plan.filter((p) => p.decision && bandOf(byId[p.id].score) === band);
    return d.filter((p) => p.decision === "accept").length / d.length;
  };
  assert.ok(rate("70+") > rate("0-44"), `${rate("70+")} vs ${rate("0-44")}`);
});
