// Builds funnel-report.html from the newest live run (funnel-live-<date>.json, written by `node funnel_live.js check ...`).
// Run: node funnel_page.js    then: python3 <dotclaude>/tools/page_lint.py funnel-report.html
const fs = require("node:fs");
const path = require("node:path");

const f = fs.readdirSync(__dirname).filter((x) => /^funnel-live-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().pop();
const run = JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
const c = run.check;
const r = c.report;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
const pct = (x) => (x === null || x === undefined ? "n/a" : `${Math.round(x * 100)}%`);
const k = r.stages.counts;
const R = r.stages.rates;
const passed = Object.values(c.checks).filter(Boolean).length;
const total = Object.keys(c.checks).length;
const o = r.sla.overall;

const stages = [
  ["Leads", k.lead, null],
  ["MQL", k.mql, R.lead_to_mql],
  ["SQL", k.sql, R.mql_to_sql],
  ["Deals", k.deal, R.sql_to_deal],
  ["Won", k.won, R.deal_to_won],
];
const bars = stages
  .map(([name, n, rate]) => `<div class="bar"><span class="lbl">${name}</span><span class="track"><span class="fill" style="width:${((n / k.lead) * 100).toFixed(1)}%"></span></span><span class="num">${n}${rate === null ? "" : ` <small>${pct(rate)}</small>`}</span></div>`)
  .join("\n");
const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((x) => `<td>${esc(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
const t = r.score_test;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inbound Funnel Report</title>
<style>
:root { --bg: #fbfaf8; --fg: #1d1d1b; --muted: #6b6a66; --line: #e4e1db; --bar: #2f6f5e; --track: #ece9e3; --card: #ffffff; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #161615; --fg: #ecebe7; --muted: #a3a19b; --line: #33322f; --bar: #6fbfa6; --track: #2a2927; --card: #1e1e1c; } }
:root[data-theme="dark"] { --bg: #161615; --fg: #ecebe7; --muted: #a3a19b; --line: #33322f; --bar: #6fbfa6; --track: #2a2927; --card: #1e1e1c; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { font-size: 1.6rem; margin: 0 0 4px; }
h2 { font-size: 1.05rem; margin: 28px 0 8px; }
.lede { color: var(--muted); margin: 0 0 24px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 16px; margin: 0 0 16px; }
.bar { display: grid; grid-template-columns: 64px 1fr 90px; align-items: center; gap: 10px; margin: 6px 0; }
.lbl { font-weight: 600; }
.track { background: var(--track); border-radius: 4px; height: 14px; overflow: hidden; }
.fill { display: block; height: 100%; background: var(--bar); }
.num { font-variant-numeric: tabular-nums; text-align: right; }
small { color: var(--muted); }
.answer { font-size: 1.05rem; }
details { border-top: 1px solid var(--line); padding: 10px 0; }
summary { cursor: pointer; font-weight: 600; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 0.92rem; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
ul { padding-left: 20px; }
code { font-size: 0.9em; }
</style>
</head>
<body>
<main>
<h1>Inbound funnel report</h1>
<p class="lede">HubSpot + n8n CRM on synthetic data: ${k.lead} made-up leads, routed live through the CRM, read back by a weekly n8n report. Not numbers from real leads.</p>

<div class="card">
${bars}
</div>

<p class="answer"><strong>Does the lead score predict anything?</strong> ${esc(t.mql_to_sql.text.replace(/^Yes:/, "Yes, for rep acceptance:"))}</p>
<p><small>The simulated reps were made likelier to accept high scores, so this shows the report can detect an effect, not that the score works on real leads. Win rate: ${esc(t.win_rate.verdict)}.</small></p>
<p>Speed to lead: ${pct(o.hit_rate)} of first touches inside their SLA (${o.hit} of ${o.hit + o.miss}). Live check: ${passed} of ${total} passed, and the numbers equal an independent SQL recount.</p>

<details><summary>Conversion by score band</summary>
<div class="scroll">${table(["Band", "Leads", "MQL", "SQL", "MQL to SQL", "Deals", "Won", "Lost", "Open", "Win rate"], r.bands.map((b) => [b.band, b.leads, b.mql, b.sql, pct(b.mql_to_sql), b.deals, b.won, b.lost, b.open, pct(b.win_rate)]))}</div>
<p>MQL to SQL: ${esc(t.mql_to_sql.text)}</p>
<p>Deal win rate: ${esc(t.win_rate.text)}</p>
<p>The test is a one-sided Fisher exact test, top band against bottom band. Under ${10} in either band it says "not enough data" instead of a number.</p>
</details>

<details><summary>Funnel by first-touch source</summary>
<div class="scroll">${table(["Source", "Leads", "MQL", "SQL", "Deals", "Won"], r.by_source.map((s) => [s.source, s.lead, s.mql, s.sql, s.deal, s.won]))}</div>
</details>

<details><summary>Speed to lead by queue</summary>
<div class="scroll">${table(["Queue", "Tasks", "Hit", "Miss", "Pending", "Hit rate", "Median min"], [...Object.entries(r.sla.by_queue).map(([q, s]) => [q, s.tasks, s.hit, s.miss, s.pending, pct(s.hit_rate), s.median_minutes ?? "n/a"]), ["all", o.tasks, o.hit, o.miss, o.pending, pct(o.hit_rate), o.median_minutes ?? "n/a"]])}</div>
<p>Hit means the first-touch task was done by its due time. A miss is a task done late, or still open after it was due. The report clock was set ${30} hours after the last lead, so open AE, SMB and SDR tasks count as misses, and open partnership tasks (48 h SLA) are still pending.</p>
<p>The median minutes are test time: tasks were completed minutes after the leads came in.</p>
</details>

<details><summary>Rejections and the recycle queue</summary>
<p>${r.rejections.total} rejected, ${r.accepted} accepted.</p>
<div class="scroll">${table(["Reason", "Leads"], Object.entries(r.rejections.by_reason).map(([x, n]) => [x, n]))}</div>
<p>Recycle queue: ${r.recycle.waiting} leads in nurture waiting for their recycle date, ${r.recycle.due} due now.</p>
</details>

<details><summary>Definitions</summary>
<ul>
<li>Lead: a demo contact the routing touched in the window (email on example.com).</li>
<li>MQL: the lead reached a sales queue (an AE queue or SDR). Partnerships, nurture and disqualified leads are not MQLs.</li>
<li>SQL: a rep accepted the lead. Deal: an SQL with a deal. Won: that deal is closed won.</li>
<li>Score bands: 0-44, 45-69 and 70+, the same cut-offs as the task priority.</li>
</ul>
</details>

<details><summary>How the data was made and checked</summary>
<ul>
<li>300 leads from a fixed seed (<code>funnel_data.js</code>): a mix of sources, sizes, titles and countries, plus junk, students, a competitor and partners.</li>
<li>Each lead was posted to the live routing webhook. Reps' accepts and rejects went through the live decision webhook.</li>
<li>Better-scored leads were made somewhat more likely to be accepted and won, with noise. So the score answer shows the report can see an effect, not that this score works on real leads.</li>
<li>The report workflow only reads. It found the leads by search filter and read the rest by id.</li>
<li>Its numbers were compared with a separate count written in SQL from the generator's ground truth.</li>
</ul>
<div class="scroll">${table(["Check", "Result"], Object.entries(c.checks).map(([x, v]) => [x, v ? "PASS" : "FAIL"]))}</div>
<p>Run ${esc(c.ran_at.slice(0, 16).replace("T", " "))} UTC. HubSpot API calls for the whole run: about ${c.hubspot_calls.total}.</p>
</details>
</main>
</body>
</html>
`;
fs.writeFileSync(path.join(__dirname, "funnel-report.html"), html);
console.log(`wrote funnel-report.html from ${f}`);
