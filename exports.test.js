// The exported workflows are committed (and public), so they must hold nothing from one n8n instance:
// every HubSpot node carries the placeholder credential, and no node keeps an n8n node id or webhook id.
// deploy.py writes them this way (export_copy); this test fails if a hand-made or old export slips in.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PLACEHOLDER = { hubspotAppToken: { id: "HUBSPOT_CREDENTIAL_ID", name: "HubSpot service key" } };
const files = fs.readdirSync(__dirname).filter((f) => f.endsWith("workflow.json")).sort();

test("7 exported workflows: placeholder credential only, no node ids, no webhook ids", () => {
  assert.equal(files.length, 7, files.join(", "));
  for (const f of files) {
    const wf = JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
    const withCred = wf.nodes.filter((n) => n.credentials);
    assert.ok(withCred.length > 0, `${f}: no HubSpot node`);
    for (const n of withCred) assert.deepEqual(n.credentials, PLACEHOLDER, `${f} / ${n.name}`);
    for (const n of wf.nodes) {
      assert.equal(n.id, undefined, `${f} / ${n.name}: node id exported`);
      assert.equal(n.webhookId, undefined, `${f} / ${n.name}: webhook id exported`);
    }
    assert.deepEqual(Object.keys(wf).sort(), ["connections", "name", "nodes", "settings"], f);
  }
});
