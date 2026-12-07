// The exported workflows are committed (and public), so they must hold nothing from one n8n instance:
// every HubSpot node carries the placeholder credential, and no node keeps an n8n node id or webhook id.
// deploy.py writes them this way (export_copy); this test fails if a hand-made or old export slips in.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PLACEHOLDER = { hubspotAppToken: { id: "HUBSPOT_CREDENTIAL_ID", name: "HubSpot service key" } };
const files = fs.readdirSync(__dirname).filter((f) => f.endsWith("workflow.json")).sort();

test("11 exported workflows: placeholder credential only, no node ids, no webhook ids, known node types only", () => {
  assert.equal(files.length, 11, files.join(", "));
  // every type the 7 older exports use (checked 1 Dec), and nothing else: no LLM, mail, calendar or other-service node
  const TYPES = ["webhook", "manualTrigger", "scheduleTrigger", "code", "if", "switch", "httpRequest", "respondToWebhook"].map((t) => "n8n-nodes-base." + t);
  for (const f of files) {
    const wf = JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
    for (const n of wf.nodes) assert.ok(TYPES.includes(n.type), `${f} / ${n.name}: node type ${n.type}`);
    const withCred = wf.nodes.filter((n) => n.credentials);
    // the targeting capture (feature 11) only stores what it is sent: it calls nothing, so it has no HubSpot node
    if (f === "capture-workflow.json") assert.equal(withCred.length, 0, f);
    else assert.ok(withCred.length > 0, `${f}: no HubSpot node`);
    for (const n of withCred) assert.deepEqual(n.credentials, PLACEHOLDER, `${f} / ${n.name}`);
    for (const n of wf.nodes) {
      assert.equal(n.id, undefined, `${f} / ${n.name}: node id exported`);
      assert.equal(n.webhookId, undefined, `${f} / ${n.name}: webhook id exported`);
    }
    assert.deepEqual(Object.keys(wf).sort(), ["connections", "name", "nodes", "settings"], f);
    // instance-specific values stay placeholders: the key hash and the n8n URL are pasted in only when deploy.py pushes
    assert.ok(!/[0-9a-f]{64}/.test(JSON.stringify(wf.nodes.map((n) => n.parameters.headerParameters || {}))), f);
  }
});
