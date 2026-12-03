// Agreement between the buying-role title rule and Manveen's own labels (`role_by_hand` in committee-titles.csv).
// Fill `role_by_hand` before reading RULES.md's title table, with the `rule_guess` column hidden, or the labels copy the rule. One role per title, or `none`:
// DECISION_MAKER, BUDGET_HOLDER, INFLUENCER, END_USER, LEGAL_AND_COMPLIANCE, CHAMPION, BLOCKER, EXECUTIVE_SPONSOR, OTHER
// (any case; "decision maker" works too). The rule is run fresh on each title, so the score is today's rule, not the column.
// Run: node committee_score.js
const path = require("node:path");
const { readCsv } = require("./replay.js");
const { titleRole, parseRoles, COMMITTEE } = require("./committee.js");

function score(rows) {
  const norm = (v) => {
    const r = parseRoles(v)[0] || "";
    return r === "NONE" || r === "NO_ROLE" ? "none" : r;
  };
  const labelled = rows.filter((r) => String(r.role_by_hand || "").trim() !== "");
  const bad = labelled.filter((r) => { const v = norm(r.role_by_hand); return v !== "none" && !COMMITTEE.roles.includes(v); });
  const graded = labelled.filter((r) => !bad.includes(r)).map((r) => ({ id: r.id, title: r.title, rule: titleRole(r.title).role || "none", hand: norm(r.role_by_hand) }));
  const agree = graded.filter((g) => g.rule === g.hand);
  return { total: rows.length, labelled: labelled.length, bad: bad.map((r) => r.id), graded, agree: agree.length, misses: graded.filter((g) => g.rule !== g.hand) };
}

if (require.main === module) {
  const s = score(readCsv(path.join(__dirname, "committee-titles.csv")));
  if (!s.labelled) {
    console.log(`not yet scored (0 of ${s.total} labelled): fill role_by_hand in committee-titles.csv, then run this again`);
    process.exit(0);
  }
  if (s.bad.length) console.log(`unreadable labels (skipped): ${s.bad.join(", ")}`);
  const n = s.graded.length;
  console.log(`title rule vs hand labels: ${s.agree} of ${n} agree (${n ? Math.round((100 * s.agree) / n) : 0}%); ${s.labelled} of ${s.total} labelled`);
  for (const m of s.misses) console.log(`miss  ${m.id}  ${m.title.padEnd(34)} rule ${m.rule.padEnd(21)} hand ${m.hand}`);
}

module.exports = { score };
