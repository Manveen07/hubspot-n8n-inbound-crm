// Run: node --test   (from this folder)
// The shared-secret header on the three webhooks that listen (routing, rep decision, outbound hand-off). README, "Webhook key".
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { WEBHOOK_KEY, sha256Hex, keyOk } = require("./webhook_key.js");

const PLACEHOLDER = "__KEY_SHA256__";

test("sha256Hex matches node:crypto (empty, one block, the padding edges, several blocks, non-ASCII)", () => {
  for (const s of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "a".repeat(1000), "héllo ✓ 日本", crypto.randomBytes(40).toString("hex")])
    assert.equal(sha256Hex(s), crypto.createHash("sha256").update(s).digest("hex"), s.slice(0, 20));
});

test("keyOk: the right key passes; missing, wrong, short, or a workflow deployed without a key all fail", () => {
  const key = crypto.randomBytes(32).toString("hex");
  const hash = sha256Hex(key);
  assert.equal(keyOk({ [WEBHOOK_KEY.header]: key }, hash), true);
  assert.equal(keyOk({}, hash), false);
  assert.equal(keyOk(undefined, hash), false);
  assert.equal(keyOk({ [WEBHOOK_KEY.header]: key + "x" }, hash), false);
  assert.equal(keyOk({ [WEBHOOK_KEY.header]: "short" }, sha256Hex("short")), false);
  assert.equal(keyOk({ [WEBHOOK_KEY.header]: key }, PLACEHOLDER), false, "the redacted placeholder never matches");
  assert.equal(keyOk({ [WEBHOOK_KEY.header]: key }, ""), false);
});

// every listening webhook: webhook -> Check key -> Key ok?; the false branch reaches only a 401 response (no HubSpot node)
for (const [file, hook] of [["workflow.json", "Form submission"], ["decision-workflow.json", "Rep decision"], ["handoff-workflow.json", "Agency reply"]]) {
  test(`${file}: a request without the right key gets 401 and reaches no HubSpot node; the repo holds no key or hash`, () => {
    const raw = fs.readFileSync(path.join(__dirname, file), "utf8");
    const w = JSON.parse(raw);
    const next = (name, i = 0) => (w.connections[name]?.main?.[i] || []).map((c) => c.node);
    assert.deepEqual(next(hook), ["Check key"], "run python3 deploy.py");
    assert.deepEqual(next("Check key"), ["Key ok?"]);
    const seen = new Set();
    const walk = (n) => { if (seen.has(n)) return; seen.add(n); for (const out of w.connections[n]?.main || []) for (const c of out || []) walk(c.node); };
    for (const n of next("Key ok?", 1)) walk(n);
    assert.deepEqual([...seen], ["Respond 401"]);
    const r401 = w.nodes.find((n) => n.name === "Respond 401");
    assert.equal(r401.parameters.options.responseCode, 401);
    assert.ok(next("Key ok?", 0).length === 1 && next("Key ok?", 0)[0] !== "Respond 401");
    const pure = fs.readFileSync(path.join(__dirname, "webhook_key.js"), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
    const js = w.nodes.find((n) => n.name === "Check key").parameters.jsCode;
    assert.ok(js.startsWith(pure + "\n"), "Check key is out of date: run python3 deploy.py");
    assert.ok(js.includes(`'${PLACEHOLDER}'`), "the export shows the placeholder, not the hash");
    assert.equal(/[0-9a-f]{64}/.test(raw), false, "no 64-hex string (a key hash) in the exported workflow");
  });
}
