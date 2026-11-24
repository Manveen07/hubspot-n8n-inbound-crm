// Shared-secret check for the two webhooks that listen (routing, rep decision): pure functions, no I/O.
// The caller sends the key in an `x-demo-key` header; the workflow holds only its SHA-256 (deploy.py computes it from
// INBOUND_DEMO_WEBHOOK_KEY in the repo .env and never writes the key or the hash to this repo). Missing or wrong key: 401.
// SHA-256 is written out here because n8n's Code node can't require('crypto') on a default install.

const WEBHOOK_KEY = { header: "x-demo-key", minLength: 16 };

function sha256Hex(text) {
  const bytes = [...new TextEncoder().encode(String(text))];
  const K = [];
  const H = [];
  const frac = (x) => ((x - Math.floor(x)) * 4294967296) >>> 0;
  for (let n = 2, found = 0; found < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (found < 8) H.push(frac(Math.pow(n, 1 / 2)));
    K.push(frac(Math.pow(n, 1 / 3)));
    found++;
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(Math.floor(bitLen / Math.pow(2, i * 8)) & 0xff);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const w = new Array(64);
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[off + 4 * i] << 24) | (bytes[off + 4 * i + 1] << 16) | (bytes[off + 4 * i + 2] << 8) | bytes[off + 4 * i + 3];
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [h, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
    }
    const add = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) H[i] = (H[i] + add[i]) >>> 0;
  }
  return H.map((x) => x.toString(16).padStart(8, "0")).join("");
}

// headers: the webhook's request headers (n8n lowercases the names); expectedHash: the key's SHA-256 in hex
function keyOk(headers, expectedHash) {
  const v = headers?.[WEBHOOK_KEY.header];
  if (typeof v !== "string" || v.length < WEBHOOK_KEY.minLength) return false;
  if (!/^[0-9a-f]{64}$/.test(String(expectedHash))) return false; // a workflow deployed without a key lets nothing in
  return sha256Hex(v) === expectedHash;
}

if (typeof module !== "undefined") module.exports = { WEBHOOK_KEY, sha256Hex, keyOk };
