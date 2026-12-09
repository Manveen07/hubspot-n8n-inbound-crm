// Builds coverage-pages/<queue>.html: one page per AE queue, from the `accounts` a coverage run returns (a dry run's read, or a
// plan). Reads only. Offline (`node coverage_page.js`) it renders the fixture world's demo story from coverage_live.js: the
// accounts as run 3 leaves them, and behind "read more" as run 4 (91 days later) leaves them. Made-up data only.
// Then: python3 <dotclaude>/tools/page_lint.py coverage-pages/<queue>.html
const fs = require("node:fs");
const path = require("node:path");
const { COVERAGE, SEATS } = require("./coverage.js");

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
const LABEL = { filled: "Filled", unverified: "Unverified", requested: "Requested", left: "Left", gap: "Gap" };
const MEANS = {
  filled: "someone holds the seat and their work email was checked valid in the last 90 days",
  unverified: "someone holds the seat, but their email is catch-all, unknown or not checked lately: signals only, no sequence",
  requested: "an AE asked for the seat to be filled; the next nightly run fills it first",
  left: "the person who held the seat left the company; nobody has replaced them yet",
  gap: "nobody holds the seat",
};

// a seat cell: the status, then who holds it (or who left it)
function cell(a, seat) {
  const s = a.seats[seat.id];
  const who = (ids, extra) => ids.map((id) => a.people[id]).filter(Boolean).map((p) => `${esc(p.name)}${extra(p)}`);
  const names = s.status === "left" || !s.holders.length
    ? who(s.left, () => " (left)")
    : who(s.holders, (p) => (p.email_state === "verified" ? "" : ` (email ${p.email_state.replace("_", "-")})`));
  return `<td><span class="st st-${s.status}">${LABEL[s.status]}</span>${names.length ? `<br><span class="who">${names.join("<br>")}</span>` : ""}</td>`;
}

// who reports to whom: nested lists from the run's chart (people who left are listed under it)
function chart(a) {
  const byEmail = Object.fromEntries(Object.entries(a.people).map(([id, p]) => [p.email, { ...p, id }]));
  const seatsOf = (id) => SEATS.filter((s) => a.seats[s.id].holders.includes(id)).map((s) => s.label.toLowerCase());
  const kids = {};
  for (const e of a.chart.edges) (kids[e.to] ||= []).push(e.from);
  const item = (email) => {
    const p = byEmail[email];
    if (!p) return "";
    const seats = seatsOf(p.id);
    const sub = (kids[email] || []).sort().map(item).join("");
    return `<li>${esc(p.name)} <small>${esc(p.title)}${seats.length ? `, ${esc(seats.join(", "))}` : ""}</small>${sub ? `<ul>${sub}</ul>` : ""}</li>`;
  };
  const gone = Object.values(a.people).filter((p) => p.left);
  const notes = [
    a.chart.manager_unknown ? `${a.chart.manager_unknown} manager${a.chart.manager_unknown === 1 ? "" : "s"} named who ${a.chart.manager_unknown === 1 ? "is" : "are"} not a contact here: not drawn.` : "",
    a.chart.loops_broken ? `${a.chart.loops_broken} reporting loop broken (two people named each other).` : "",
    gone.length ? `Left: ${gone.map((p) => esc(p.name)).join(", ")}.` : "",
  ].filter(Boolean);
  return `<ul class="tree">${a.chart.roots.map(item).join("")}</ul>${notes.length ? `<p><small>${notes.join(" ")}</small></p>` : ""}`;
}

function table(accounts) {
  const head = `<tr><th>Account</th>${SEATS.map((s) => `<th>${esc(s.label)}</th>`).join("")}</tr>`;
  const rows = accounts.map((a) => `<tr><th scope="row">${esc(a.name)}<br><small>${esc(a.domain)}</small></th>${SEATS.map((s) => cell(a, s)).join("")}</tr>`).join("\n");
  const charts = accounts.map((a) => `<details><summary>Org chart: ${esc(a.name)}</summary>${chart(a)}</details>`).join("\n");
  return `<div class="scroll"><table><thead>${head}</thead><tbody>${rows}</tbody></table></div>\n${charts}`;
}

// the one or two lines up front: how many seats are filled, and what is open
function lede(accounts) {
  const all = accounts.flatMap((a) => SEATS.map((s) => ({ a, s, st: a.seats[s.id].status })));
  const open = all.filter((x) => x.st !== "filled");
  const head = `${accounts.length} target account${accounts.length === 1 ? "" : "s"}, ${all.length - open.length} of ${all.length} seats filled.`;
  if (!open.length) return `${head} Nothing open.`;
  return `${head} Open: ${open.map((x) => `${esc(x.a.name)} ${esc(x.s.label.toLowerCase())} (${LABEL[x.st].toLowerCase()})`).join(", ")}.`;
}

/** snapshots: [{ label, note, accounts }] (each a run's `accounts`); the first is shown, the rest sit behind "read more".
 * opts.source replaces the made-up-data line; opts.requests false leaves out the fill-request section (no webhook offline). */
function renderPage(queue, snapshots, opts = {}) {
  const source = opts.source ?? "Made-up companies and people from the demo's people fixture, not real records.";
  const [main, ...rest] = snapshots.map((s) => ({ ...s, accounts: s.accounts.filter((a) => a.queue === queue) }));
  const example = JSON.stringify({ company_domain: main.accounts[0]?.domain || "acme.coverage.example.com", seat: SEATS[0].id, action: "fill_request" });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Account Coverage: ${esc(queue)}</title>
<style>
:root { --bg: #fbfaf8; --fg: #1d1d1b; --muted: #6b6a66; --line: #e4e1db; --card: #ffffff;
  --filled: #2f6f5e; --unverified: #8a6a12; --requested: #3b5a9a; --left: #9a3b3b; --gap: #6b6a66; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #161615; --fg: #ecebe7; --muted: #a3a19b; --line: #33322f; --card: #1e1e1c;
  --filled: #6fbfa6; --unverified: #d8b552; --requested: #8fa9e0; --left: #e08f8f; --gap: #a3a19b; } }
:root[data-theme="dark"] { --bg: #161615; --fg: #ecebe7; --muted: #a3a19b; --line: #33322f; --card: #1e1e1c;
  --filled: #6fbfa6; --unverified: #d8b552; --requested: #8fa9e0; --left: #e08f8f; --gap: #a3a19b; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { font-size: 1.6rem; margin: 0 0 4px; }
h2 { font-size: 1.05rem; margin: 28px 0 8px; }
.lede { margin: 0 0 8px; font-size: 1.05rem; }
small, .muted { color: var(--muted); }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; margin: 12px 0; font-size: 0.92rem; }
th, td { text-align: left; vertical-align: top; padding: 8px; border-bottom: 1px solid var(--line); }
thead th { white-space: nowrap; }
.st { font-weight: 600; }
.st-filled { color: var(--filled); } .st-unverified { color: var(--unverified); } .st-requested { color: var(--requested); }
.st-left { color: var(--left); } .st-gap { color: var(--gap); }
.who { font-size: 0.88rem; }
details { border-top: 1px solid var(--line); padding: 10px 0; }
summary { cursor: pointer; font-weight: 600; }
ul.tree, ul.tree ul { padding-left: 18px; margin: 6px 0; }
code { font-size: 0.88em; overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
<h1>Account coverage: ${esc(queue)}</h1>
<p class="lede">${lede(main.accounts)}</p>
<p class="muted">${esc(main.note)} ${esc(source)}</p>
${table(main.accounts)}
${rest.map((s) => `<details><summary>${esc(s.label)}: ${lede(s.accounts)}</summary>
<p class="muted">${esc(s.note)}</p>
${table(s.accounts)}
</details>`).join("\n")}
${opts.requests === false ? "" : `<details><summary>Ask for a seat to be filled</summary>
<p>POST to the rep decision webhook (header <code>x-demo-key</code>), one change per call:</p>
<p><code>${esc(example)}</code></p>
<p>The seat shows "Requested" until the next nightly run fills it. A seat already filled or already requested answers 200 with no change.</p>
</details>`}
<details><summary>What the statuses mean</summary>
<ul>${COVERAGE.statusOrder.map((s) => `<li><span class="st st-${s}">${LABEL[s]}</span>: ${esc(MEANS[s])}.</li>`).join("")}</ul>
<p>When two apply to one seat, the first in this list wins.</p>
<p>Seats: ${SEATS.map((s) => `${esc(s.label)} (${esc(s.rule)})`).join("; ")}.</p>
</details>
</main>
</body>
</html>
`;
}

// the demo story offline: one page per queue that has a target account
function renderAll() {
  const { demoRuns } = require("./coverage_live.js");
  const x = demoRuns();
  const snaps = [
    { label: "After run 3", note: "As the nightly run leaves the accounts after two AE requests (run 3 of the demo).", accounts: x.p3.accounts },
    { label: "91 days later (run 4)", note: "Emails rechecked, one person moved company, one new hire found.", accounts: x.p4.accounts },
  ];
  const queues = [...COVERAGE.aeQueues, COVERAGE.fallbackQueue].filter((q) => x.p3.accounts.some((a) => a.queue === q));
  return Object.fromEntries(queues.map((q) => [q, renderPage(q, snaps)]));
}

if (require.main === module) {
  const dir = path.join(__dirname, "coverage-pages");
  fs.mkdirSync(dir, { recursive: true });
  for (const [q, html] of Object.entries(renderAll())) {
    fs.writeFileSync(path.join(dir, `${q}.html`), html);
    console.log(`wrote coverage-pages/${q}.html`);
  }
}

module.exports = { renderPage, renderAll };
