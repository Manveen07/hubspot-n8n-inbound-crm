// Run: node --test
// The banned-word check: the list lives outside the repo, so these tests use made-up stand-in words in a temp file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { scan, loadWords } = require("./words_check.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "words-check-"));
const put = (name, body) => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, body);
  return f;
};
const WORDS = ["zorblax", "plimbo widget"];
const cli = (args, env) => spawnSync(process.execPath, [path.join(__dirname, "words_check.js"), ...args], { encoding: "utf8", env: { ...process.env, ...env } });

test("scan: whole words and phrases, any case, with line numbers; a list word inside a longer word is not a hit", () => {
  const f = put("a.txt", "nothing here\nthe Zorblax is here\nzorblaxes and prezorblax and zorblax1\nZORBLAX_id\nPlimbo   Widget\nplimbo alone\nwidget alone");
  const hits = scan([f], WORDS);
  assert.deepEqual(hits.map((h) => [h.line, h.word]), [[2, "zorblax"], [4, "zorblax"], [5, "plimbo widget"]]);
  assert.equal(hits[0].file, f);
});

test("scan: binary files and missing files are skipped", () => {
  const bin = put("b.bin", Buffer.concat([Buffer.from("zorblax "), Buffer.from([0, 1, 2]), Buffer.from(" zorblax")]));
  assert.deepEqual(scan([bin, path.join(dir, "gone.txt")], WORDS), []);
});

test("loadWords: one word or phrase per line, blanks dropped; a missing list is null", () => {
  const list = put("list.txt", "zorblax\r\n\r\n  plimbo widget  \n");
  assert.deepEqual(loadWords(list), WORDS);
  assert.equal(loadWords(path.join(dir, "no-such-list.txt")), null);
});

test("CLI: exit 1 on a hit, prints file:line and 'banned word', never the word itself", () => {
  const list = put("list2.txt", WORDS.join("\n"));
  const f = put("hit.md", "fine\nsee the plimbo widget page\n");
  const r = cli([f], { CRM_BANNED_WORDS: list });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /hit\.md:2: banned word/);
  for (const w of ["zorblax", "plimbo", "widget"]) assert.equal((r.stdout + r.stderr).toLowerCase().includes(w), false, w);
  const ok = cli([put("clean.md", "all clean\n")], { CRM_BANNED_WORDS: list });
  assert.equal(ok.status, 0);
});

test("CLI: no list file means the check is skipped and passes", () => {
  const r = cli([put("c.md", "zorblax\n")], { CRM_BANNED_WORDS: path.join(dir, "missing.txt") });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /banned-word list not found, check skipped/);
});

test("the real repo scan passes today (tracked files plus new ones)", () => {
  const r = cli([], {});
  assert.equal(r.status, 0, r.stdout.split("\n").filter((l) => l.includes("banned word")).join("\n"));
  // the scan covers the repo's files (110 tracked on 7 Dec), or says it skipped
  const m = /words check: (\d+) files, 0 hits/.exec(r.stdout);
  assert.ok(/check skipped/.test(r.stdout) || (m && Number(m[1]) > 100), r.stdout);
});
