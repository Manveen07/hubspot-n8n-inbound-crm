// Banned-word check: no word that points at the plan's real source may sit in this public repo.
// The list lives OUTSIDE the repo (one word or phrase per line, matched case-insensitively on whole words):
// default C:\Users\Manveen\.config\hubspot-crm\banned-words.txt, or the path in CRM_BANNED_WORDS.
//
//   node words_check.js            scans every tracked file plus new (not ignored) files
//   node words_check.js <files>    scans only those files
//
// Prints file:line and "banned word" for each hit, never the word itself; exit 1 on any hit.
// With no list file it prints "banned-word list not found, check skipped" and exits 0, so a clone elsewhere tests green.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const DEFAULT_LIST = "/mnt/c/Users/Manveen/.config/hubspot-crm/banned-words.txt";
const WIN_LIST = "C:\\Users\\Manveen\\.config\\hubspot-crm\\banned-words.txt";

function listPath() {
  if (process.env.CRM_BANNED_WORDS) return process.env.CRM_BANNED_WORDS;
  return process.platform === "win32" ? WIN_LIST : DEFAULT_LIST;
}

/** @returns {string[] | null} the list's words and phrases, or null when there is no list file */
function loadWords(file) {
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

// a whole word: no letter or digit right before or after (so "_" and "-" separate words); spaces in a phrase match any run of spaces
function pattern(word) {
  const body = word.split(/\s+/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, "iu");
}

/** @returns {{ file: string, line: number, word: string }[]} */
function scan(files, words) {
  const res = words.map((w) => [w, pattern(w)]);
  const hits = [];
  for (const file of files) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) continue; // binary
    buf.toString("utf8").split("\n").forEach((text, i) => {
      for (const [word, re] of res) if (re.test(text)) hits.push({ file, line: i + 1, word });
    });
  }
  return hits;
}

// tracked plus new files; outside a git checkout (a downloaded zip), every file under the folder except .git and node_modules
function repoFiles(root) {
  try {
    return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\0").filter(Boolean);
  } catch {
    const out = [];
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
        if ([".git", "node_modules"].includes(e.name)) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r);
        else out.push(r);
      }
    };
    walk("");
    return out;
  }
}

function main(args) {
  const words = loadWords(listPath());
  if (!words) {
    console.log("banned-word list not found, check skipped");
    return 0;
  }
  const root = __dirname;
  const files = args.length ? args : [...new Set(repoFiles(root))].sort();
  const hits = scan(files.map((f) => path.resolve(root, f)), words);
  for (const h of hits) console.log(`${path.relative(root, h.file).split(path.sep).join("/") || h.file}:${h.line}: banned word`);
  console.log(`words check: ${files.length} files, ${hits.length} hits`);
  return hits.length ? 1 : 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { scan, loadWords, listPath };
