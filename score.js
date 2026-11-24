// Agreement between the rules and the hand labels (leads.csv, column routed_to_by_hand).
// Run: node score.js
const path = require("node:path");
const { readCsv, replay } = require("./replay.js");

const leads = readCsv(path.join(__dirname, "leads.csv"));
const labelled = leads.filter((l) => l.routed_to_by_hand.trim());
if (!labelled.length) {
  console.log("No hand labels yet: fill routed_to_by_hand in leads.csv first.");
  process.exit(0);
}
const got = Object.fromEntries(replay(leads).map((r) => [r.id, r]));
const misses = labelled.filter((l) => got[l.id].queue !== l.routed_to_by_hand.trim());
console.log(`Rules agree with your labels on ${labelled.length - misses.length} of ${labelled.length}.`);
for (const l of misses) {
  console.log(`  ${l.id}  you: ${l.routed_to_by_hand.trim().padEnd(13)} rules: ${got[l.id].queue.padEnd(13)} (${got[l.id].reasons.slice(2).join("; ")})`);
}
