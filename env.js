// Reads the .env the live scripts and deploy.py share. Values are never printed.
// Where it looks, first hit wins: $INBOUND_ENV_FILE, then .env in this folder, then ../../.env (the folder's old home in a larger repo).
// Key names: .env.example.
const fs = require("node:fs");
const path = require("node:path");

function envPath() {
  const tries = [process.env.INBOUND_ENV_FILE, path.join(__dirname, ".env"), path.join(__dirname, "..", "..", ".env")].filter(Boolean);
  const hit = tries.find((p) => fs.existsSync(p));
  if (!hit) throw new Error("no .env found: copy .env.example to .env in this folder and fill it in (or set INBOUND_ENV_FILE)");
  return hit;
}

function loadEnv() {
  return Object.fromEntries(
    fs.readFileSync(envPath(), "utf8").split(/\r?\n/)
      .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
      .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }),
  );
}

// a workflow id deploy.py printed when it created the workflow; stop with the key name if it is missing
function need(env, key) {
  if (!env[key]) throw new Error(`${key} missing in .env: run python3 deploy.py, which prints the id to add`);
  return env[key];
}

module.exports = { loadEnv, envPath, need };
