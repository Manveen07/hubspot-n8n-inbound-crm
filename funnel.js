// Weekly funnel report (feature 8): pure functions, no I/O.
// deploy.py pastes this file (plus funnel_glue.js) into the funnel workflow's "Report" Code node, so the tests here test what runs in n8n.
// Definitions in plain words: RULES.md, "Funnel report". Read-only: the report itself writes nothing to HubSpot.

const FUNNEL = {
  // copies of route.js / decision.js settings (a test checks they agree)
  salesQueues: ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr"],
  allQueues: ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr", "partnerships", "nurture", "disqualified"],
  slaHours: { enterprise_ae: 1, midmarket_ae: 1, smb_ae: 4, sdr: 24, partnerships: 48 },
  reasons: ["not_the_buyer", "no_budget", "bad_timing", "too_small", "duplicate", "spam_or_competitor"],
  sources: ["google", "linkedin", "meta", "bing", "email", "other", "direct"],
  // the task priority bands in RULES.md (70+ HIGH, 45-69 MEDIUM, under 45 LOW)
  bands: [
    { name: "0-44", min: 0, max: 44 },
    { name: "45-69", min: 45, max: 69 },
    { name: "70+", min: 70, max: Infinity },
  ],
  firstTouchSubject: /^\[(enterprise_ae|midmarket_ae|smb_ae|sdr|partnerships)\] First touch: /,
  // demo records only: the made-up leads all live on example.com. This test portal also holds real companies and contacts.
  demoEmail: /^[^@\s]+@([a-z0-9-]+\.)*example\.com$/,
  windowDays: 7,
  minN: 10, // fewer than this many in either band: "not enough data", no p-value
  alpha: 0.05,
  maxPages: 10, // 10 pages x 100 contacts per run; more = truncated (the summary says so)
  maxDealMoves: 100,
  wonStage: "closedwon",
  lostStage: "closedlost",
  readUrls: {
    contacts: "https://api.hubapi.com/crm/v3/objects/contacts/batch/read",
    contact_deals: "https://api.hubapi.com/crm/v4/associations/contacts/deals/batch/read",
    contact_tasks: "https://api.hubapi.com/crm/v4/associations/contacts/tasks/batch/read",
    deals: "https://api.hubapi.com/crm/v3/objects/deals/batch/read",
    tasks: "https://api.hubapi.com/crm/v3/objects/tasks/batch/read",
  },
  contactProps: ["email", "routed_to", "lead_score", "first_touch_source", "rep_decision", "rejection_reason", "decision_queue", "recycle_date", "createdate", "last_submission_id"],
  dealProps: ["dealname", "dealstage", "amount", "closedate", "closed_lost_reason"],
  taskProps: ["hs_task_subject", "hs_task_status", "hs_timestamp", "hs_createdate", "hs_task_completion_date"],
};

function txt(v) {
  return typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v).trim();
}

function prop(x, k) {
  return x?.properties?.[k] ?? "";
}

function toMs(v) {
  const s = txt(v);
  if (!s) return NaN;
  return /^\d+$/.test(s) ? Number(s) : Date.parse(s);
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function dayOf(v) {
  const s = txt(v);
  if (!s) return "";
  return /^\d+$/.test(s) ? iso(Number(s)).slice(0, 10) : s.slice(0, 10);
}

function rate(k, n) {
  return n ? Math.round((k / n) * 1000) / 1000 : null;
}

function pct(r) {
  return r === null ? "n/a" : `${Math.round(r * 100)}%`;
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function isDemoEmail(email) {
  return FUNNEL.demoEmail.test(txt(email).toLowerCase());
}

function bandOf(score) {
  const s = txt(score);
  if (!/^\d+(\.\d+)?$/.test(s)) return "none";
  const n = Number(s);
  return FUNNEL.bands.find((b) => n >= b.min && n <= b.max)?.name || "none";
}

// search pages: offsets 0, 100, 200, ... for `total` contacts, at most maxPages (always at least the first page)
function pages(total) {
  const n = Math.min(FUNNEL.maxPages, Math.max(1, Math.ceil(Number(total || 0) / 100)));
  return Array.from({ length: n }, (_, i) => ({ after: String(i * 100) }));
}

// the schedule reports on the last 7 days with the real clock. A test run may pass:
//   now      move the clock (judges open tasks as if it were that time; like the watchdog's test clock)
//   since    the window start
//   plant    records injected into the read, exactly where a search hit would land (to prove the demo guard; never written)
//   close_deals  [{ deal_id, stage: closedwon | closedlost, reason }]: the test path that moves demo deals (no report)
function runSettings(body = {}, realNow = Date.now()) {
  const asked = toMs(body.now);
  const now = Number.isFinite(asked) ? asked : realNow;
  const askedSince = toMs(body.since);
  const since = Number.isFinite(askedSince) ? askedSince : now - FUNNEL.windowDays * 86400e3;
  const close = (Array.isArray(body.close_deals) ? body.close_deals : [])
    .map((d) => ({ deal_id: txt(d?.deal_id), stage: txt(d?.stage), reason: txt(d?.reason).slice(0, 200) }))
    .filter((d) => /^\d+$/.test(d.deal_id) && [FUNNEL.wonStage, FUNNEL.lostStage].includes(d.stage))
    .slice(0, FUNNEL.maxDealMoves);
  const plant = (Array.isArray(body.plant) ? body.plant : []).filter((p) => p && typeof p === "object").slice(0, 5);
  return {
    mode: close.length ? "close_deals" : "report",
    now,
    now_iso: iso(now),
    test_clock: Number.isFinite(asked),
    since,
    since_iso: iso(since),
    plant,
    close_deals: close,
  };
}

// the first first-touch task the routing opened for this lead (a later SDR handoff task is not the first touch)
function firstTouchTask(tasks) {
  const ft = tasks.filter((t) => FUNNEL.firstTouchSubject.test(txt(prop(t, "hs_task_subject"))));
  ft.sort((a, b) => toMs(prop(a, "hs_createdate")) - toMs(prop(b, "hs_createdate")) || Number(a.id) - Number(b.id));
  return ft[0] || null;
}

// hit = completed by its due time; miss = completed late, or still open after its due time; pending = open, not due yet
function slaOf(task, now) {
  if (!task) return null;
  const queue = FUNNEL.firstTouchSubject.exec(txt(prop(task, "hs_task_subject")))[1];
  const created = toMs(prop(task, "hs_createdate"));
  const due = toMs(prop(task, "hs_timestamp"));
  const done = prop(task, "hs_task_status") === "COMPLETED";
  const completed = toMs(prop(task, "hs_task_completion_date"));
  let result;
  if (done && Number.isFinite(completed)) result = completed <= due ? "hit" : "miss";
  else if (done) result = "hit"; // completed with no completion time recorded: the rep did it, the clock is unknown
  else result = due < now ? "miss" : "pending";
  const minutes = done && Number.isFinite(completed) && Number.isFinite(created) && completed >= created ? Math.round((completed - created) / 60000) : null;
  return { queue, result, minutes, task_id: String(task.id) };
}

function row(c, deals, tasks, now) {
  const p = c.properties || {};
  const routed = txt(p.routed_to);
  const dq = txt(p.decision_queue);
  const mql = FUNNEL.salesQueues.includes(routed) || FUNNEL.salesQueues.includes(dq);
  const sql = mql && p.rep_decision === "accept";
  const stages = deals.map((d) => txt(prop(d, "dealstage")));
  const deal = sql && deals.length > 0;
  const won = deal && stages.includes(FUNNEL.wonStage);
  const open = deal && !won && stages.some((s) => s !== FUNNEL.lostStage);
  const lost = deal && !won && !open;
  const today = iso(now).slice(0, 10);
  const recycle = routed === "nurture" && dayOf(p.recycle_date) ? (dayOf(p.recycle_date) > today ? "waiting" : "due") : null;
  const sla = slaOf(firstTouchTask(tasks), now);
  return {
    id: String(c.id),
    email: txt(p.email).toLowerCase(),
    source: txt(p.first_touch_source) || "(none)",
    score: txt(p.lead_score) === "" ? null : Number(p.lead_score),
    band: bandOf(p.lead_score),
    routed_to: routed,
    decision_queue: dq || null,
    decision: txt(p.rep_decision) || null,
    reason: txt(p.rejection_reason) || null,
    mql,
    sql,
    deal,
    won,
    lost,
    open_deal: open,
    won_amount: won ? deals.filter((d) => prop(d, "dealstage") === FUNNEL.wonStage).reduce((s, d) => s + (Number(prop(d, "amount")) || 0), 0) : 0,
    recycle,
    sla: sla ? sla.result : null,
    sla_queue: sla ? sla.queue : null,
    minutes: sla ? sla.minutes : null,
    first_touch_task: sla ? sla.task_id : null,
  };
}

// P(X >= a) for the top band's successes under "the score makes no difference" (hypergeometric: one-sided Fisher exact test)
function fisherOneSided(a, n1, c, n2) {
  const N = n1 + n2;
  const K = a + c;
  const lf = [0];
  for (let i = 1; i <= N; i++) lf[i] = lf[i - 1] + Math.log(i);
  const choose = (n, k) => lf[n] - lf[k] - lf[n - k];
  const denom = choose(N, n1);
  let p = 0;
  for (let x = a; x <= Math.min(n1, K); x++) {
    if (K - x > n2) continue;
    p += Math.exp(choose(K, x) + choose(N - K, n1 - x) - denom);
  }
  return Math.min(1, p);
}

function scoreTest(top, bottom, labels = ["70+", "0-44"]) {
  const r1 = rate(top.k, top.n);
  const r2 = rate(bottom.k, bottom.n);
  const t = { top: { ...top, rate: r1 }, bottom: { ...bottom, rate: r2 }, p: null };
  const counts = `${labels[0]} ${pct(r1)} (${top.k}/${top.n}) vs ${labels[1]} ${pct(r2)} (${bottom.k}/${bottom.n})`;
  if (top.n < FUNNEL.minN || bottom.n < FUNNEL.minN) {
    return { ...t, verdict: "not enough data", text: `Not enough data: ${labels[0]} n=${top.n}, ${labels[1]} n=${bottom.n} (need ${FUNNEL.minN} in each).` };
  }
  const p = fisherOneSided(top.k, top.n, bottom.k, bottom.n);
  const ps = p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(3)}`;
  const higher = p < FUNNEL.alpha && top.k / top.n > bottom.k / bottom.n;
  return {
    ...t,
    p: Math.round(p * 1e6) / 1e6,
    verdict: higher ? "higher" : "no clear difference",
    text: `${higher ? "Yes" : "No clear difference"}: ${counts}, one-sided Fisher ${ps}.`,
  };
}

function stageCounts(rows) {
  const c = (f) => rows.filter(f).length;
  return { lead: rows.length, mql: c((r) => r.mql), sql: c((r) => r.sql), deal: c((r) => r.deal), won: c((r) => r.won) };
}

function slaStats(rows) {
  const done = rows.filter((r) => r.minutes !== null).map((r) => r.minutes);
  const hit = rows.filter((r) => r.sla === "hit").length;
  const miss = rows.filter((r) => r.sla === "miss").length;
  return { tasks: rows.length, hit, miss, pending: rows.filter((r) => r.sla === "pending").length, hit_rate: rate(hit, hit + miss), median_minutes: median(done) };
}

// input: fresh HubSpot reads by id. contactDeals / contactTasks: contact id -> [ids]. planted: test-only records (never written)
function build({ contacts = [], deals = [], tasks = [], contactDeals = {}, contactTasks = {}, now, since, planted = [] }) {
  const read = [...contacts, ...planted];
  const demo = read.filter((c) => isDemoEmail(prop(c, "email")));
  const excluded = read.filter((c) => !isDemoEmail(prop(c, "email"))).map((c) => String(c.id));
  // deals and tasks are reached only through a demo contact, never on their own
  const dealById = Object.fromEntries(deals.map((d) => [String(d.id), d]));
  const taskById = Object.fromEntries(tasks.map((t) => [String(t.id), t]));
  const of = (map, byId, id) => [...new Set((map[String(id)] || []).map(String))].map((x) => byId[x]).filter(Boolean);
  const rows = demo
    .map((c) => row(c, of(contactDeals, dealById, c.id), of(contactTasks, taskById, c.id), now))
    .sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));

  const counts = stageCounts(rows);
  const stages = {
    counts,
    rates: { lead_to_mql: rate(counts.mql, counts.lead), mql_to_sql: rate(counts.sql, counts.mql), sql_to_deal: rate(counts.deal, counts.sql), deal_to_won: rate(counts.won, counts.deal) },
  };
  const sources = [...new Set([...FUNNEL.sources, ...rows.map((r) => r.source)])].filter((s) => rows.some((r) => r.source === s));
  const by_source = sources
    .map((s) => ({ source: s, ...stageCounts(rows.filter((r) => r.source === s)) }))
    .sort((a, b) => b.lead - a.lead || a.source.localeCompare(b.source));

  const withTask = rows.filter((r) => r.sla !== null);
  const sla = {
    by_queue: Object.fromEntries(Object.keys(FUNNEL.slaHours).map((q) => [q, slaStats(withTask.filter((r) => r.sla_queue === q))])),
    overall: slaStats(withTask),
    no_task_in_rep_queue: rows.filter((r) => r.routed_to in FUNNEL.slaHours && r.sla === null).length,
  };

  const bands = FUNNEL.bands.map((b) => {
    const rs = rows.filter((r) => r.band === b.name);
    const s = stageCounts(rs);
    const won = s.won;
    const lost = rs.filter((r) => r.lost).length;
    return { band: b.name, leads: s.lead, mql: s.mql, sql: s.sql, mql_to_sql: rate(s.sql, s.mql), deals: s.deal, won, lost, open: rs.filter((r) => r.open_deal).length, win_rate: rate(won, won + lost) };
  });
  const top = bands[bands.length - 1];
  const bottom = bands[0];
  const mqlTest = scoreTest({ k: top.sql, n: top.mql }, { k: bottom.sql, n: bottom.mql });
  const winTest = scoreTest({ k: top.won, n: top.won + top.lost }, { k: bottom.won, n: bottom.won + bottom.lost });
  const score_test = { mql_to_sql: mqlTest, win_rate: winTest };

  const rejected = rows.filter((r) => r.decision === "reject");
  const rejections = { total: rejected.length, by_reason: Object.fromEntries(FUNNEL.reasons.map((x) => [x, rejected.filter((r) => r.reason === x).length])) };
  return {
    window: { since: iso(since), now: iso(now) },
    scope: { read: read.length, counted: rows.length, excluded_non_demo: excluded.length, excluded_ids: excluded },
    stages,
    by_source,
    sla,
    bands,
    score_test,
    rejections,
    accepted: rows.filter((r) => r.decision === "accept").length,
    recycle: { waiting: rows.filter((r) => r.recycle === "waiting").length, due: rows.filter((r) => r.recycle === "due").length },
    queues: Object.fromEntries(FUNNEL.allQueues.map((q) => [q, rows.filter((r) => r.routed_to === q).length])),
    partnerships: rows.filter((r) => r.routed_to === "partnerships").length,
    won_amount: rows.reduce((s, r) => s + r.won_amount, 0),
    rows,
  };
}

function summaryLine(r, { truncated = false } = {}) {
  const c = r.stages.counts;
  const o = r.sla.overall;
  return (
    `Funnel report ${r.window.now} (since ${r.window.since}): ${c.lead} leads -> ${c.mql} MQL -> ${c.sql} SQL -> ${c.deal} deals -> ${c.won} won; ` +
    `SLA hit rate ${pct(o.hit_rate)} (${o.hit}/${o.hit + o.miss}); score predicts MQL->SQL: ${r.score_test.mql_to_sql.verdict}; ` +
    `excluded non-demo: ${r.scope.excluded_non_demo}${truncated ? "; TRUNCATED: more contacts than one run reads" : ""}.`
  );
}

function markdown(r) {
  const c = r.stages.counts;
  const R = r.stages.rates;
  const L = [];
  L.push(`# Inbound funnel, ${r.window.since.slice(0, 10)} to ${r.window.now.slice(0, 10)}`);
  L.push("");
  L.push("HubSpot + n8n CRM on synthetic data (made-up leads on example.com). Not production numbers.");
  L.push("");
  L.push(`**${c.lead} leads -> ${c.mql} MQL (${pct(R.lead_to_mql)}) -> ${c.sql} SQL (${pct(R.mql_to_sql)}) -> ${c.deal} deals (${pct(R.sql_to_deal)}) -> ${c.won} won (${pct(R.deal_to_won)})**`);
  L.push("");
  L.push("## Does the score predict anything?");
  L.push("");
  L.push(`- MQL -> SQL: ${r.score_test.mql_to_sql.text}`);
  L.push(`- Deal win rate: ${r.score_test.win_rate.text}`);
  L.push("");
  L.push("| Band | Leads | MQL | SQL | MQL->SQL | Deals | Won | Lost | Open | Win rate |");
  L.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const b of r.bands) L.push(`| ${b.band} | ${b.leads} | ${b.mql} | ${b.sql} | ${pct(b.mql_to_sql)} | ${b.deals} | ${b.won} | ${b.lost} | ${b.open} | ${pct(b.win_rate)} |`);
  L.push("");
  L.push("## By first-touch source");
  L.push("");
  L.push("| Source | Leads | MQL | SQL | Deals | Won |");
  L.push("|---|---|---|---|---|---|");
  for (const s of r.by_source) L.push(`| ${s.source} | ${s.lead} | ${s.mql} | ${s.sql} | ${s.deal} | ${s.won} |`);
  L.push("");
  L.push("## Speed to lead (first-touch task SLA)");
  L.push("");
  L.push("| Queue | Tasks | Hit | Miss | Pending | Hit rate | Median min to first touch |");
  L.push("|---|---|---|---|---|---|---|");
  for (const [q, s] of Object.entries(r.sla.by_queue)) L.push(`| ${q} | ${s.tasks} | ${s.hit} | ${s.miss} | ${s.pending} | ${pct(s.hit_rate)} | ${s.median_minutes ?? "n/a"} |`);
  const o = r.sla.overall;
  L.push(`| all | ${o.tasks} | ${o.hit} | ${o.miss} | ${o.pending} | ${pct(o.hit_rate)} | ${o.median_minutes ?? "n/a"} |`);
  L.push("");
  L.push("## Rejections and recycling");
  L.push("");
  L.push(`${r.rejections.total} rejected, ${r.accepted} accepted. ` + FUNNEL.reasons.map((x) => `${x} ${r.rejections.by_reason[x]}`).join(", ") + ".");
  L.push(`Recycle queue: ${r.recycle.waiting} in nurture waiting for their recycle date, ${r.recycle.due} due now.`);
  L.push("");
  L.push(`Scope: ${r.scope.counted} demo contacts counted; ${r.scope.excluded_non_demo} non-demo records left out.`);
  return L.join("\n");
}

// test path: move demo deals to closed won / lost. A deal moves only if it exists and every contact on it is a demo contact.
// asked: runSettings().close_deals; deals: batch read; dealContacts: deal id -> [contact ids]; contactEmails: contact id -> email
function dealMoves(asked, { deals = [], dealContacts = {}, contactEmails = {}, now }) {
  const byId = Object.fromEntries(deals.map((d) => [String(d.id), d]));
  const updates = [];
  const skipped = [];
  const refused = [];
  for (const a of asked) {
    const d = byId[a.deal_id];
    const cs = (dealContacts[a.deal_id] || []).map(String);
    if (!d) refused.push({ deal_id: a.deal_id, why: "deal not found" });
    else if (!cs.length) refused.push({ deal_id: a.deal_id, why: "no contact on the deal: can't tell it is demo data" });
    else if (!cs.every((c) => isDemoEmail(contactEmails[c]))) refused.push({ deal_id: a.deal_id, why: "a contact on the deal is not a demo contact (example.com)" });
    else if (prop(d, "dealstage") === a.stage) skipped.push(a.deal_id);
    else {
      const properties = { dealstage: a.stage, closedate: iso(now) };
      if (a.stage === FUNNEL.lostStage) properties.closed_lost_reason = a.reason || "lost";
      updates.push({ id: a.deal_id, properties });
    }
  }
  return { updates, skipped, refused };
}

if (typeof module !== "undefined")
  module.exports = { FUNNEL, isDemoEmail, bandOf, pages, runSettings, firstTouchTask, slaOf, fisherOneSided, scoreTest, build, summaryLine, markdown, dealMoves, toMs };
