// Run: node --test
// Feature 10, the buying committee: rules in committee.js, plain words in RULES.md ("Buying committee").
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const wf = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
const nextOf = (w) => (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);

test("setup's portal check reads HubSpot's buying role field and the association labels, and writes nothing", () => {
  const w = wf("setup-workflow.json");
  const next = nextOf(w);
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  assert.ok(next("Run once").includes("Read buying role field"));
  const chain = ["Read buying role field", "Read deal-contact labels", "Read task-deal labels", "Portal check"];
  for (let i = 0; i + 1 < chain.length; i++) assert.deepEqual(next(chain[i]), [chain[i + 1]]);
  for (const n of chain.slice(0, 3)) assert.equal(by[n].parameters.method, "GET", n);
  assert.match(by["Read buying role field"].parameters.url, /crm\/v3\/properties\/contacts\/hs_buying_role$/);
  assert.deepEqual(next("Portal check"), [], "nothing after the check");
});
