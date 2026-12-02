# Outbound Reply Hand-off Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A second entry point for the CRM: a reply from a made-up outbound agency, posted to a keyed webhook, lands in HubSpot as company, contact, thread note and a rep task with a deadline; the watchdog escalates late hand-offs, reps close them with an outcome, and the weekly report gains an outbound section.

**Architecture:** One new pure rule file, `handoff.js`, holds every hand-off rule (reply intake, owner, outcome, watchdog, report section). It is pasted, with one small glue file each, into four Code nodes: the `Plan` node of a new 8th workflow (reply intake), a new branch of the rep decision workflow, a new node group at the end of the SLA watchdog, and a new node group after the funnel workflow's `Report` node. `route.js`, `glue.js`, `sla.js`, `sla_glue.js`, `decision.js`, `decision_glue.js`, `funnel.js`, `funnel_glue.js` and `hygiene.js` are not edited (one exception: `segment` is added to `route.js`'s export line, which n8n never sees), so every inbound Code node stays byte-identical and the inbound tests stay green after every task. A new offline `python3 deploy.py --export` rebuilds the committed `*workflow.json` files without touching n8n, so the drift tests can go green before anything is deployed.

**Tech Stack:** Node 24 (`node --test`, `node:assert/strict`, `node:sqlite` for the recount), plain CommonJS with no dependencies; Python 3 standard library (`deploy.py`); n8n Code / HTTP Request / IF / Switch / Webhook nodes; HubSpot CRM v3 objects (contacts, companies, tasks, notes) and v4 associations.

**Spec:** `docs/specs/2026-12-01-outbound-reply-handoff-design.md` (read it in full, including "Settled after the builder check").

## Global Constraints

- Nothing real. No real agency, client, prospect, campaign or workspace name, domain, screenshot or copy. Every company domain is a reserved `example.com` subdomain; personal-email cases use `not.a.real.lead.<id>@gmail.com`. The repo is public.
- Never print, echo, log or commit a secret: the n8n URL, the n8n API key, the webhook key or its hash, a credential id, or any other `.env` value. Key names only. One exception: n8n workflow ids and execution ids are not secrets (`deploy.py` already prints a new workflow's id) and may appear in output and in the live JSON files.
- Do not run `python3 deploy.py` with no flag, any `*_live.js run|check|...` subcommand that talks to the network, or anything that touches n8n or HubSpot, outside a task marked **LIVE: needs Manveen's go**. `npm test`, `python3 deploy.py --export` and `node handoff_live.js plan` are offline and always allowed. Type `--export` exactly: after Task 1 any other argument stops `deploy.py` before it reads `.env` (before Task 1 the flag is ignored and the command deploys).
- n8n: Manveen's personal project folder on the agency's self-hosted n8n, with the test portal's own HubSpot credential. Never a client credential, never another workflow.
- Do not `git push`. Commit per task on branch `outbound-reply-handoff`; every commit message ends with the line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Stage only the files the task names (never `git add -A`).
- Rule files are pasted into n8n Code nodes: no `require`, no `import`, no top-level side effects; the last statement is `if (typeof module !== "undefined") module.exports = {...}` (deploy.py cuts the file at `\nif (typeof module`). Never edit a workflow in the n8n UI or a `*workflow.json` by hand.
- New config lives in `HANDOFF` in `handoff.js`. Do not add keys to `CONFIG.slaHours`, `CONFIG.aeQueues`, `DECISION.repQueues`, `DECISION.reasons`, `FUNNEL.salesQueues`, `FUNNEL.slaHours`, `FUNNEL.reasons`, `SLA.firstTouchSubject` or `HYGIENE.repQueues`.
- The hand-off never writes these contact fields: `lead_score`, `routing_reason`, `last_submission_id`, `rep_decision`, `rejection_reason`, `decision_queue`, `decision_note`, `accepted_at`, `rejected_at`, `recycle_date`, `hs_lead_status`, `lifecyclestage`, `minutes_to_first_touch`, any `first_touch_*` / `last_touch_*`. It writes `routed_to` only when the contact has none.
- Task subjects never start `[queue] First touch: ` (that prefix belongs to the inbound watchdog, decision, hygiene and funnel).
- After every task: `npm test` shows 0 fail, and `python3 deploy.py --export && git status --short -- '*workflow.json'` shows only the exports that task says it changes.
- Tests normalise CRLF (`.replace(/\r\n/g, "\n")`) before comparing file text; keep new files LF.
- README and RESULTS state only what a run printed.

## Decisions the spec left to the builder

**Made-up names.** Agency: "Wrenhollow Outbound" (`wrenhollow.example.com`, sender "Jo Marlow"). Seller: the existing unnamed made-up B2B sales-software company. Campaigns: `logistics-ops-q4`, `revops-leaders`, `founder-led-sales`. New prospect domains: `<slug>.outbound.example.com`. The 14 names in this plan were checked against real companies on 1 Dec 2026 (Task 1 step 2): four company names that a real company trades under, and the agency name (too close to a real outbound agency), were replaced with invented names that returned no company. No later task introduces a company or agency name that is not on that list; Task 14 only re-reads.

**Queues.** Hand-off rep queues: `enterprise_ae`, `midmarket_ae`, `smb_ae`, `sdr` (not `partnerships`). New queue values `sales_manager` and `agency` are appended to `deploy.py` `QUEUES` (so `routed_to` and `decision_queue` accept them). Automation writes `routed_to = agency` only on a new contact whose first reply is `wrong_person`; `sales_manager` appears as the tag of the manager task and is never written to a contact by code.

**Owner order** (`ownerFor`): contact `routed_to` if it is one of the 4 hand-off rep queues; else the company's `account_queue`; else size band (1000+ `enterprise_ae`, 100-999 `midmarket_ae`, 1-99 `smb_ae`; the same thresholds as `route.js` `segment`); size unknown `sdr`. Size = the reply's `company_size`, else the found company's `numberofemployees`.

**Answer times and priority.** `positive` 4 h MEDIUM; `info_request` 4 h MEDIUM; `neutral` 24 h LOW. No hand-off starts at HIGH, so the watchdog's escalation to HIGH is a real raise for every label (spec: "raised priority plus a task for the rep's manager"); HIGH on a hand-off task means "late". Due time = `received_at` + hours (a reply that is already older than its answer time lands overdue). Manager task: due 4 h after the escalation, HIGH. Referral task: due 48 h after it is opened, MEDIUM.

**Tasks** (type TODO, linked to the contact, association type 204). Every body carries the lines `Hand-off id: <reply_id>`, `Campaign: <campaign>`, `Label: <label>`, `Received: <ISO time>`, then `They wrote: "<reply_text, first 500 chars>"`.
- Rep task: `[<queue>] Hand-off: <name>[, <company>]`
- Manager task: `[sales_manager] Escalated hand-off: <name>[, <company>]`
- Referral task: `[agency] Referral: <name>[, <company>]` (carries the reply text in full; nothing parsed out of it)
- Markers written into the rep task body, once each: `Hand-off late: escalated <ISO> (due <ISO>, N min late; priority was X).`, `First answer: N min (completed <ISO>, recorded <ISO>).`, `Outcome: <code>[ (<reason>)] <ISO>`.

**Thread note.** One HubSpot note per hand-off (object `notes`, `hs_note_body` HTML-escaped, `hs_timestamp` = `received_at`, linked to the contact with association type 202), holding the earlier emails in order and the reply. Each reply block starts `Reply <reply_id> (<label>, <campaign>, <ISO>)`. A later reply while the hand-off is open is appended to the same note. Capped at 60,000 characters (older thread emails are dropped first; the cut is stated in the note).

**Dedupe.** A reply is a duplicate (nothing written) when its `reply_id` is in the contact's `agency_reply_log`. The log line is the last write of a run, so a `reply_id` found only in a `Reply <id>` line of one of the contact's notes, or a `Hand-off id:` line of one of its tasks, means an earlier run died half-way: the resend is `resumed`, which writes only the parts that are missing (never a second note or task) and always the contact's hand-off fields. The contact is read by email with a GET (not a search), so a resend seconds later sees the first write. Write order: company, contact, note, task, then the contact's hand-off fields last.

**`out_of_office`** is answered `200 { status: "ignored", reply_id, label }` and writes nothing to HubSpot. The spec's "logged" is the n8n execution of the webhook, which holds the reply id and label. The report cannot count it, and says so.

**Demo guard, two layers** (the test portal also holds real companies; the hygiene job once rewrote 44 of them, RESULTS.md:154). Layer 1, at the door: `validateReply` refuses (400) an email that is not on `example.com` or the `not.a.real.lead.*@gmail.com` pattern, and a `company_domain` that is not on `example.com`. Layer 2, on the records read: `planReply` writes nothing (status `refused`, 400) when the reply's email fails the guard, the company found has a domain outside `example.com`, or the contact found has an email that fails the guard. "A demo email" means the same thing everywhere in this plan: `HANDOFF.demoDomain` matches the email's domain, or `HANDOFF.demoFreeMail` matches the email.

**New contact fields** (12; no company field). `fields.md` rows are in Task 5.

| Field | HubSpot type / fieldType | Values |
|---|---|---|
| `handoff_source` | enumeration / select | `agency` |
| `agency_reply_log` | string / textarea | one line per stored reply: `reply_id\|received ISO\|campaign\|label` (four parts joined by `\|`), newest last, 200 lines kept |
| `handoff_id` | string / text | the `reply_id` that opened the latest hand-off |
| `handoff_status` | enumeration / select | `open`, `closed` |
| `handoff_queue` | enumeration / select | `enterprise_ae`, `midmarket_ae`, `smb_ae`, `sdr`, `agency` |
| `handoff_campaign` | string / text | campaign of the latest hand-off |
| `handoff_note_id` | string / text | HubSpot id of the latest hand-off's thread note |
| `minutes_to_first_answer` | number / number | whole minutes, `received_at` to the rep task's completion |
| `handoff_outcome` | enumeration / select | `worked`, `meeting_booked`, `not_a_fit`, `wrong_person`, `already_in_pipeline`, `no_response_from_prospect` |
| `handoff_outcome_reason` | string / text | free text, 500 chars |
| `handoff_outcome_at` | same pair as `accepted_at` in `PROPS` | time the outcome was recorded |
| `agency_do_not_contact` | bool / booleancheckbox (options Yes=`true`, No=`false`) | `true` after a `negative` or `unsubscribe` reply |

**New files.** `handoff.js`, `handoff.test.js`, `handoff_glue.js`, `handoff_outcome_glue.js`, `handoff_sla_glue.js`, `handoff_report_glue.js`, `handoff_replay.js`, `handoff-replies.csv`, `handoff-workflow.json` (generated), `handoff_live.js`, `handoff_recount.sql`, `HANDOFF-NOTES.md`. New workflow: "Inbound CRM: outbound reply hand-off", webhook node `Agency reply`, path `outbound-reply-handoff`, `.env` key `INBOUND_WF_HANDOFF_ID`, kept active (webhook only, no schedule).

**Report unit.** One hand-off = one rep task (read through its contact), so a contact with two hand-offs over time counts twice. Replies are counted from `agency_reply_log` lines inside the window. Median minutes to first answer = the median, over the answered hand-off tasks in the window, of round((task completion time - the task's `Received:` time) / 60000); it is read from the tasks, not from the contact's `minutes_to_first_answer` (which holds only the latest hand-off). A contact is outbound when `handoff_source = agency`; the inbound sections keep their own search (`last_submission_id` is set), and the hand-off never writes `last_submission_id`, so an outbound-only contact stays out of the inbound funnel and a contact with both histories is in both.

**First owner wins, and where it does not.** Inbound first: the hand-off keeps the contact's rep queue (tested in Task 3). Outbound first: the unchanged inbound router keeps an existing contact's queue only for the 3 AE queues (`route.js:208`), and keeps a company's `account_queue`. So a hand-off contact owned by an AE queue stays there when it later fills a form; a hand-off contact owned by `sdr` is re-routed by the inbound rules, exactly as an inbound `sdr` contact is today. `route.js` is not edited, so this stays, is pinned by a test in Task 3, and is listed under "Not covered" in `RULES.md` (Task 11).

**Cut order if time runs over** (spec): 1) the inbound-vs-outbound comparison line (Task 10 step 3, `comparisonLine`); 2) neutral's separate answer time (set `HANDOFF.answerHours.neutral` to 4 and `priority.neutral` to `MEDIUM`, fix the tests that name 24 h or LOW); 3) the referral task (drop the task from `planReply` / `planOutcome`, keep the note and `handoff_queue = agency`).

## Review Focus

1. Reply text or thread with `<`, `>`, `&`, quotes, or a very long thread: the note must show it as text (escaped), stay under 60,000 characters, and say when it was cut. Test in Task 3.
2. A run that died after the task was created but before the contact was marked, then the same reply resent: no second note and no second task, and the contact still gets its hand-off fields (without them the outcome, the watchdog and the report cannot see the hand-off). Test in Task 3.
3. `received_at` missing, not a time, or in the future: 400 and nothing written; a `received_at` older than the answer time: accepted, task due in the past. Tests in Tasks 2 and 3.
4. A reply for a real (non-`example.com`) email or domain, or an email with capitals and spaces, or a domain written `WWW.Foo.example.com`: refused, or cleaned to one lowercase form so one company per domain holds (test in Task 2). A real company or contact that HubSpot returns anyway is never written (test in Task 3, planted real company). The live probe for this uses the reserved `not-a-demo.invalid` domain and `dry_run: true` (Task 7).
5. A rep task whose `Hand-off id:` / `Received:` lines were edited away, and an outcome sent for a `handoff_id` that is no longer the contact's current one: the watchdog skips the task and lists it as unreadable (no crash, no escalation loop); the outcome gets 409. Tests in Tasks 8 and 9.

---

### Task 1: Branch, baseline, name check, and an offline export mode for `deploy.py`

**Files:**
- Modify: `deploy.py` (docstring, `main()` near line 2241, new `export_offline()`)

**Interfaces:**
- Produces:
  - `python3 deploy.py --export`: for every entry of `WORKFLOWS`, builds the nodes with `CRED_PLACEHOLDER` as the credential and writes `json.dumps({"name": name, "nodes": [node reduced to EXPORT_NODE_KEYS], "connections": connections(edges), "settings": SETTINGS}, indent=1, ensure_ascii=False)` to the export file. It never calls `env()`, `cred()`, `key_hash()` or `call()`, and exits 0. (Checked on 1 Dec: this text is byte-identical to all 7 committed exports.)
  - An argument guard: `python3 deploy.py <anything else>` exits 1 with `unknown argument: use no argument (live deploy) or --export (offline)` before `.env` is read or n8n is called. A mistyped `--export` can no longer deploy.

- [ ] **Step 1: Branch and baseline**

Run: `git switch -c outbound-reply-handoff && npm test`
Expected: `tests 88`, `fail 0`.

- [ ] **Step 2: Check the made-up names before anything carries them**

Search the web once for each of the 14 names: the agency ("Wrenhollow Outbound") and the 13 new companies in Task 4's table (Brinemoor Shipping, Vellacott Freight, Pinecone Couriers, Larkfield Transport, Ironbridge Haulage, Corrowdale Cargo, Quillstone Supply, Oakhollow Trading, Halden Parcel, Brackenridge Lines, Pellridge Foods, Thornbury Goods, Wexcombe Freight). A hit = a real company trading under that exact name. For each hit pick a new invented name, search it, and replace it everywhere in this plan file (Decisions, the Task 2 `reply()` fixture and assertions, the Task 4 table, the step list above). Put the final checked list and the date in step 6's commit message. No later task introduces a company or agency name that is not on that list.

- [ ] **Step 3: Confirm the flag does not exist yet**

Run: `grep -c -- "--export" deploy.py`
Expected: `0`. Do NOT run `python3 deploy.py --export` before step 4: today the flag is ignored and `main()` would push to n8n.

- [ ] **Step 4: Implement `export_offline() -> None` and the argument guard in `deploy.py`**

Add `import sys` to the import block (`deploy.py:13-18` has no `sys`). `hubspot()` calls `cred()`; in export mode make `cred()` return `CRED_PLACEHOLDER` (a module flag `OFFLINE = "--export" in sys.argv` checked at the top of `cred()`, `env()` and `call()`; `env()` and `call()` raise `SystemExit("offline export must not read .env or call n8n")` when it is set). `main()` starts with `args = sys.argv[1:]`; if `args` is neither `[]` nor `["--export"]` it raises `SystemExit("unknown argument: use no argument (live deploy) or --export (offline)")` before `cred()`; with `["--export"]` it calls `export_offline()` and returns. Update the docstring: one line on `--export`.

- [ ] **Step 5: Verify**

Run: `python3 deploy.py --export && git status --short -- '*workflow.json' && npm test`
Expected: exit 0, no `*workflow.json` listed as changed, `tests 88`, `fail 0`.

Then check the guard without giving a typo the chance to deploy (do NOT run `python3 deploy.py --exprot` directly: if the guard were missing it would push to n8n). This one-liner replaces `env` and `call` with a function that raises, then calls `main()` with a mistyped flag:

```bash
python3 -c "
import sys, deploy
def stop(*a, **k): raise AssertionError('reached .env or n8n')
deploy.env = deploy.call = stop
sys.argv = ['deploy.py', '--exprot']
deploy.main()"; echo "exit $?"
```

Expected: `unknown argument: use no argument (live deploy) or --export (offline)` and `exit 1`, with no `AssertionError` traceback.

- [ ] **Step 6: Commit**

```bash
git add deploy.py docs/specs/2026-12-01-outbound-reply-handoff-design.md docs/superpowers/plans/2026-12-01-outbound-reply-handoff.md
git commit -m "deploy.py --export: rebuild the committed workflow exports offline

Made-up names checked against real companies on <date>: <the 14 final names>

Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>"
```

### Task 2: `handoff.js`: config, reply check, owner

**Files:**
- Create: `handoff.js`, `handoff.test.js`
- Modify: `route.js:381` (export line only: add `segment`)

**Interfaces:**
- Produces:
  - `HANDOFF` with at least: `source: "agency"`, `labels` (the 7, in spec order), `handoffLabels: ["positive","info_request","neutral"]`, `noteOnlyLabels: ["negative","unsubscribe"]`, `repQueues` (4), `aeQueues` (3), `managerQueue: "sales_manager"`, `agencyQueue: "agency"`, `sizeBands: [{min:1000,queue:"enterprise_ae"},{min:100,queue:"midmarket_ae"},{min:1,queue:"smb_ae"}]`, `unknownSizeQueue: "sdr"`, `answerHours: {positive:4, info_request:4, neutral:24}`, `priority: {positive:"MEDIUM", info_request:"MEDIUM", neutral:"LOW"}`, `escalatedPriority: "HIGH"`, `managerDueHours: 4`, `referralDueHours: 48`, `outcomes: {worked:{reason:false}, meeting_booked:{reason:false}, not_a_fit:{reason:true}, wrong_person:{reason:true}, already_in_pipeline:{reason:true}, no_response_from_prospect:{reason:true}}`, `subjects: {handoff: /^\[(enterprise_ae|midmarket_ae|smb_ae|sdr)\] Hand-off: /, manager: /^\[sales_manager\] Escalated hand-off: /, referral: /^\[agency\] Referral: /}`, `escalatedMarker: "Hand-off late: escalated"`, `measuredMarker: "First answer:"`, `freeMailDomains` (copy of `CONFIG.freeMailDomains`), `demoDomain: /(^|\.)example\.com$/`, `demoFreeMail: /^not\.a\.real\.lead\.[a-z0-9]+@gmail\.com$/`, `textMax: 5000`, `threadMax: 20`, `noteMax: 60000`, `logMax: 200`, `reasonMax: 500`, `futureSkewMin: 5`.
  - `validateReply(body = {}, now = Date.now()) -> { ok: boolean, errors: string[], dry_run: boolean, reply: { reply_id, received_at: number (ms), received_iso, campaign, label, email, first_name, last_name, title, company_name, company_domain, company_size: number|null, reply_text, thread: [{from, at, text}] } }`. Email and domain are trimmed and lowercased, a leading `www.` is dropped from the domain; `company_domain` defaults to the email's domain, and is `""` for a free-mail address; `company_size` that is not a whole number above 0 becomes `null` (no error); the `company_domain` demo error is reported only when the email passed the demo guard; `thread` missing = `[]`; `reply_text` cut to `textMax`, thread to the last `threadMax` items. `dry_run` is true only for boolean `true`.
  - Error strings, exactly: `reply_id required`, `received_at missing or not a time`, `received_at is in the future`, `campaign required`, `label must be one of positive, info_request, wrong_person, neutral, negative, unsubscribe, out_of_office`, `email missing or malformed`, `demo portal: email must be on example.com`, `demo portal: company_domain must be on example.com`, `thread must be a list`.
  - `ownerFor({ contactQueue, accountQueue, size }) -> { queue: string, why: "contact"|"company"|"size"|"size unknown" }`.
  - `handoffToMs(v) -> number|NaN` (ISO string or all-digit epoch ms, like `sla.js` `toMs`).
  - `isDemoReplyEmail(email) -> boolean`: `HANDOFF.demoDomain` matches the part after `@`, or `HANDOFF.demoFreeMail` matches the whole email. The one demo test used by `validateReply`, `planReply` and `outboundReport`.
- Consumes: `route.js` `CONFIG`, `segment` (tests only).

- [ ] **Step 1: Write the failing tests** in `handoff.test.js` (header comment `// Run: node --test`, `NOW = Date.UTC(2026, 11, 1, 9, 0, 0)`, a `reply(extra)` factory returning a valid positive reply `kl-r-0001` from Ana Reyes, `ana@brinemoor-shipping.outbound.example.com`, `company_name: "Brinemoor Shipping"`, `company_size: 2400`, campaign `logistics-ops-q4`, `received_at` = NOW - 20 min, `thread` of two emails).

```js
test("a well-formed reply passes and is cleaned", () => {
  const v = validateReply(reply({ email: "  Ana@Brinemoor-Shipping.Outbound.Example.com ", company_domain: "WWW.Brinemoor-Shipping.outbound.example.com" }), NOW);
  assert.equal(v.ok, true);
  assert.equal(v.reply.email, "ana@brinemoor-shipping.outbound.example.com");
  assert.equal(v.reply.company_domain, "brinemoor-shipping.outbound.example.com");
  assert.equal(v.reply.received_at, NOW - 20 * 60000);
});
test("each of the 7 labels is accepted; anything else is refused", () => {
  for (const label of HANDOFF.labels) assert.equal(validateReply(reply({ label }), NOW).ok, true, label);
  assert.deepEqual(validateReply(reply({ label: "interested" }), NOW).errors, ["label must be one of positive, info_request, wrong_person, neutral, negative, unsubscribe, out_of_office"]);
});
test("a malformed body is refused with every reason", () => {
  assert.deepEqual(validateReply({ thread: "x" }, NOW).errors, ["reply_id required", "received_at missing or not a time", "campaign required",
    "label must be one of positive, info_request, wrong_person, neutral, negative, unsubscribe, out_of_office", "email missing or malformed", "thread must be a list"]);
  assert.deepEqual(validateReply(reply({ received_at: new Date(NOW + 10 * 60000).toISOString() }), NOW).errors, ["received_at is in the future"]);
  assert.equal(validateReply(reply({ received_at: new Date(NOW - 30 * 3600e3).toISOString() }), NOW).ok, true, "an old reply is accepted: it lands overdue");
});
test("demo guard: a real email or company domain is refused", () => {
  assert.deepEqual(validateReply(reply({ email: "someone@real-company.com", company_domain: "" }), NOW).errors, ["demo portal: email must be on example.com"]);
  assert.deepEqual(validateReply(reply({ company_domain: "real-company.com" }), NOW).errors, ["demo portal: company_domain must be on example.com"]);
  const g = validateReply(reply({ email: "not.a.real.lead.r12@gmail.com", company_domain: "", company_size: "" }), NOW);
  assert.equal(g.ok, true); assert.equal(g.reply.company_domain, ""); assert.equal(g.reply.company_size, null);
  assert.deepEqual(["ana@x.outbound.example.com", "not.a.real.lead.r12@gmail.com", "someone@gmail.com", "a@example.com.evil.com", "probe@not-a-demo.invalid"].map(isDemoReplyEmail), [true, true, false, false, false]);
});
test("owner order: contact's rep queue, then the company's owner, then size, unknown size to sdr", () => {
  assert.deepEqual(ownerFor({ contactQueue: "sdr", accountQueue: "enterprise_ae", size: 5000 }), { queue: "sdr", why: "contact" });
  for (const q of ["partnerships", "nurture", "disqualified", "agency", "sales_manager", "", undefined])
    assert.deepEqual(ownerFor({ contactQueue: q, accountQueue: "midmarket_ae", size: 5 }), { queue: "midmarket_ae", why: "company" }, String(q));
  assert.deepEqual([1000, 999, 100, 99, 1].map((size) => ownerFor({ size }).queue), ["enterprise_ae", "midmarket_ae", "midmarket_ae", "smb_ae", "smb_ae"]);
  assert.deepEqual(ownerFor({ size: null }), { queue: "sdr", why: "size unknown" });
});
test("hand-off settings agree with route.js", () => {
  assert.deepEqual(HANDOFF.aeQueues, CONFIG.aeQueues);
  assert.deepEqual(HANDOFF.freeMailDomains, CONFIG.freeMailDomains);
  for (const n of [1, 99, 100, 999, 1000, 20000]) assert.equal(ownerFor({ size: n }).queue, `${segment(n)}_ae`, String(n));
  for (const q of HANDOFF.repQueues) assert.ok(q in CONFIG.slaHours, q);
  assert.equal(HANDOFF.subjects.handoff.test("[sdr] First touch: A"), false);
  assert.equal(SLA.firstTouchSubject.test("[sdr] Hand-off: A"), false, "the inbound watchdog never sees a hand-off task");
  assert.equal(FUNNEL.firstTouchSubject.test("[sdr] Hand-off: A"), false);
});
```

- [ ] **Step 2: Run** `node --test handoff.test.js`. Expected: FAIL, `Cannot find module './handoff.js'`.
- [ ] **Step 3: Implement** `HANDOFF`, `handoffToMs`, `isDemoReplyEmail`, `validateReply`, `ownerFor` in `handoff.js`; add `segment` to the `module.exports` object on `route.js:381`.
- [ ] **Step 4: Run** `npm test`. Expected: 0 fail; the `route.test.js` drift test still passes (the pasted part of `route.js` did not change).
- [ ] **Step 5: Commit** `handoff.js handoff.test.js route.js` with message `handoff: reply check and owner order` plus the Co-Authored-By line.

### Task 3: `planReply`: what one reply writes

**Files:**
- Modify: `handoff.js`, `handoff.test.js`

**Interfaces:**
- Consumes: `validateReply().reply`, `ownerFor`, `isDemoReplyEmail`; `route.js` `route` and `replay.js` `readCsv` (tests only).
- Produces: `planReply({ reply, contact = null, company = null, tasks = [], notes = [], ownerId = null, now }) -> { status: "ignored"|"refused"|"duplicate"|"resumed"|"handoff"|"appended"|"referral"|"note_only", changed: boolean, message: string, queue: string|null, why: string|null, company: {action:"none"} | {action:"create", properties} | {action:"update", id, properties} | {action:"link", id}, contact_properties: object, note: {action:"none"} | {action:"create", properties:{hs_note_body, hs_timestamp}} | {action:"append", id, properties:{hs_note_body}}, tasks: object[], contact_mark: object }`.
  - `contact`, `company`, `tasks`, `notes` are HubSpot reads shaped `{ id, properties }`; `contact` null = new.
  - `contact_properties` (written before the note and task): `email`; `firstname`, `lastname`, `jobtitle`, `company` only where the contact's value is blank; `routed_to` only when the contact has none (the owner queue for a hand-off, `agency` for `wrong_person`, absent for note-only labels); `hubspot_owner_id` only when blank, `ownerId` is given and a task is created.
  - `contact_mark` (written last): always `handoff_source: "agency"` and the new `agency_reply_log`; for a new hand-off `handoff_id`, `handoff_status: "open"`, `handoff_queue`, `handoff_campaign`, and `handoff_outcome`, `handoff_outcome_reason`, `handoff_outcome_at`, `minutes_to_first_answer` set to `""`; for `wrong_person` `handoff_queue: "agency"` only when no hand-off is open; for `negative` / `unsubscribe` `agency_do_not_contact: "true"`. `handoff_note_id` for a new hand-off: added by the glue after the note is created; on a `resumed` plan whose note already exists, `planReply` puts the found note's id in `contact_mark` itself.
  - Company plan follows `route.js` `companyPlan`: none for a free-mail address or blank domain; create with `domain`, `name` (company name or the domain), `numberofemployees` (when known), `account_queue` (only for a hand-off whose queue is an AE queue), `hubspot_owner_id` (with `account_queue` and `ownerId`); an existing company only gets blanks filled, never renamed, never re-owned.
  - Status by case, checked in this order: `out_of_office` -> `ignored`; the record guard fails (`!isDemoReplyEmail(reply.email)`, or `company` is given and its `properties.domain` does not match `HANDOFF.demoDomain`, or `contact` is given and its `properties.email` fails `isDemoReplyEmail`) -> `refused`; `reply_id` in the contact's `agency_reply_log` -> `duplicate`; a hand-off label with no open hand-off -> `handoff` (1 task, note create); any writing label while `handoff_status === "open"` -> `appended` (note append to `handoff_note_id`, no rep task; a `wrong_person` reply still adds one referral task); `wrong_person` otherwise -> `referral` (note create, one referral task); `negative` / `unsubscribe` otherwise -> `note_only` (note create, no task).
  - `resumed`: when `reply_id` is not in the log but is in a note's `Reply <id>` line or a task's `Hand-off id:` line, build the plan the reply would get by the rules above, then take out what is already stored: `note` becomes `{action:"none"}` when a note carries the id (and, for a hand-off, `contact_mark.handoff_note_id` = that note's id); every planned task whose subject kind (rep or referral) already has a task with that `Hand-off id:` is dropped; `contact_properties`, `company` and `contact_mark` stay as planned (they only fill blanks or repeat the same values). The status reported is `resumed`, `changed` is true.
  - `changed` is false only for `ignored`, `refused` and `duplicate`, and then every write part is empty (`company`/`note` `{action:"none"}`, `tasks` `[]`, `contact_properties` and `contact_mark` `{}`). `queue` is the owner queue for `handoff` (and a resumed hand-off), the contact's `handoff_queue` for `appended`, and null otherwise.
- Produces helpers also exported: `handoffNoteBody(reply, earlierBody = "") -> string` (HTML-escaped, capped at `noteMax`), `replyLogLine(reply) -> string`, `knownReplyIds({ contact, tasks, notes }) -> string[]`, `handoffRecord(task) -> { handoff_id, campaign, label, received_at: number, outcome: string|null } | null` (parsed from the body lines; null when `Hand-off id:` is missing).

- [ ] **Step 1: Write the failing tests** (factories `contact(props)` = `{ id: "100", properties: { email: <the reply() factory's email>, ...props } }`, `company(props)` = `{ id: "500", properties: { domain: "brinemoor-shipping.outbound.example.com", ...props } }`, `hoTask(queue, id, extra)`, `note(id, body)`; `apply(state, plan)` writes a plan into `{contact, company, tasks, notes}` so the next `planReply` sees it, giving the created note id `"n1"`; `route` comes from `route.js`, `readCsv` from `replay.js`):

```js
test("positive and info_request open a hand-off: company, contact, note, one task due inside 4 h", () => {
  for (const label of ["positive", "info_request"]) {
    const r = validateReply(reply({ label }), NOW).reply;
    const p = planReply({ reply: r, ownerId: "77", now: NOW });
    assert.equal(p.status, "handoff"); assert.equal(p.queue, "enterprise_ae"); assert.equal(p.why, "size");
    assert.equal(p.company.action, "create"); assert.equal(p.company.properties.account_queue, "enterprise_ae");
    assert.equal(p.note.action, "create"); assert.equal(p.tasks.length, 1);
    const t = p.tasks[0];
    assert.equal(t.hs_task_subject, "[enterprise_ae] Hand-off: Ana Reyes, Brinemoor Shipping");
    assert.equal(t.hs_timestamp, new Date(r.received_at + 4 * 3600e3).toISOString());
    assert.equal(t.hs_task_priority, "MEDIUM", "not HIGH: the watchdog's raise to HIGH must be a real raise");
    assert.equal(t.hs_task_status, "NOT_STARTED"); assert.equal(t.hs_task_type, "TODO");
    assert.deepEqual(handoffRecord({ id: "1", properties: t }), { handoff_id: r.reply_id, campaign: r.campaign, label, received_at: r.received_at, outcome: null });
    assert.equal(p.contact_mark.handoff_source, "agency"); assert.equal(p.contact_mark.handoff_id, r.reply_id);
    assert.equal(p.contact_mark.handoff_status, "open"); assert.equal(p.contact_mark.handoff_queue, "enterprise_ae");
    assert.equal(p.contact_properties.routed_to, "enterprise_ae", "a new contact gets its first owner");
    // funnel guard: a new hand-off contact never gets the field the inbound funnel searches on, nor any inbound stage field
    for (const k of ["last_submission_id", "lead_score", "lifecyclestage", "hs_lead_status"]) assert.equal(k in { ...p.contact_properties, ...p.contact_mark }, false, k);
  }
});
test("first owner wins when outbound came first: a later form keeps an AE owner and the company's owner; an sdr owner is re-routed (documented gap)", () => {
  const p = planReply({ reply: validateReply(reply(), NOW).reply, now: NOW });               // new contact and company, enterprise_ae
  const leads = Object.fromEntries(readCsv(path.join(__dirname, "leads.csv")).map((l) => [l.id, l]));
  for (const q of HANDOFF.aeQueues) {
    const r = route(leads.L12, { existingContactQueue: q });                                  // L12 alone routes to smb_ae
    assert.equal(r.queue, q); assert.match(r.reasons.join("; "), /contact already owned, kept with the same queue/);
  }
  assert.equal(route(leads.L12, { existingContactQueue: p.contact_properties.routed_to }).queue, "enterprise_ae");
  const second = route({ ...leads.L19, source: "webinar", employees: "" }, { existingAccountQueue: p.company.properties.account_queue });
  assert.equal(second.queue, "enterprise_ae", "a second person at the hand-off's company goes to the company's owner");
  assert.equal(route(leads.L14, { existingContactQueue: "sdr" }).queue, "midmarket_ae", "known gap, RULES.md Not covered: the inbound router keeps only AE owners");
});
test("record guard: a real company or contact that HubSpot returns is never written", () => {
  const r = validateReply(reply(), NOW).reply;
  const empty = (p) => assert.deepEqual([p.status, p.changed, p.company.action, p.note.action, p.tasks.length, Object.keys(p.contact_properties).length, Object.keys(p.contact_mark).length], ["refused", false, "none", "none", 0, 0, 0]);
  empty(planReply({ reply: r, company: company({ domain: "real-company.com" }), now: NOW }));
  empty(planReply({ reply: r, contact: contact({ email: "someone@real-company.com" }), now: NOW }));
  empty(planReply({ reply: { ...r, email: "someone@real-company.com" }, now: NOW }));
});
test("neutral is a hand-off with 24 h and LOW priority", () => {
  const r = validateReply(reply({ label: "neutral" }), NOW).reply;
  const t = planReply({ reply: r, now: NOW }).tasks[0];
  assert.equal(t.hs_timestamp, new Date(r.received_at + 24 * 3600e3).toISOString()); assert.equal(t.hs_task_priority, "LOW");
  assert.notEqual(HANDOFF.priority.neutral, HANDOFF.priority.positive, "neutral is lower than positive");
  for (const l of HANDOFF.handoffLabels) assert.notEqual(HANDOFF.priority[l], HANDOFF.escalatedPriority, l);
});
test("wrong_person: note and a referral task for the agency, no rep task", () => {
  const p = planReply({ reply: validateReply(reply({ label: "wrong_person", reply_text: "Not me, try our COO Dana." }), NOW).reply, now: NOW });
  assert.equal(p.status, "referral"); assert.equal(p.tasks.length, 1);
  assert.match(p.tasks[0].hs_task_subject, HANDOFF.subjects.referral);
  assert.ok(p.tasks[0].hs_task_body.includes("Not me, try our COO Dana."));
  assert.equal(p.tasks[0].hs_timestamp, new Date(NOW + 48 * 3600e3).toISOString());
  assert.equal(p.contact_mark.handoff_id, undefined); assert.equal(p.contact_mark.handoff_queue, "agency"); assert.equal(p.contact_properties.routed_to, "agency");
});
test("negative and unsubscribe: note only, contact marked do-not-contact", () => {
  for (const label of ["negative", "unsubscribe"]) {
    const p = planReply({ reply: validateReply(reply({ label }), NOW).reply, now: NOW });
    assert.equal(p.status, "note_only"); assert.deepEqual(p.tasks, []); assert.equal(p.note.action, "create");
    assert.equal(p.contact_mark.agency_do_not_contact, "true"); assert.equal(p.contact_properties.routed_to, undefined);
  }
});
test("out_of_office writes nothing", () => {
  const p = planReply({ reply: validateReply(reply({ label: "out_of_office" }), NOW).reply, now: NOW });
  assert.equal(p.status, "ignored"); assert.equal(p.changed, false);
  assert.deepEqual([p.company.action, p.note.action, p.tasks.length, Object.keys(p.contact_properties).length, Object.keys(p.contact_mark).length], ["none", "none", 0, 0, 0]);
});
test("the same reply_id twice writes nothing the second time", () => {
  const r = validateReply(reply(), NOW).reply; const state = {};
  apply(state, planReply({ reply: r, now: NOW }));
  const again = planReply({ reply: r, ...state, now: NOW + 60000 });
  assert.equal(again.status, "duplicate"); assert.equal(again.changed, false); assert.deepEqual(again.tasks, []); assert.equal(again.note.action, "none");
});
test("a half-finished run is finished by the resend: no second note or task, and the contact gets its hand-off fields", () => {
  const r = validateReply(reply(), NOW).reply;
  const first = planReply({ reply: r, now: NOW });
  const storedNote = { id: "n1", properties: first.note.properties }; const storedTask = { id: "9", properties: first.tasks[0] };
  // died after the task, before Mark contact: the contact has no hand-off field and no log line
  const afterTask = { contact: contact({}), notes: [storedNote], tasks: [storedTask] };
  const p = planReply({ reply: r, ...afterTask, now: NOW + 60000 });
  assert.deepEqual([p.status, p.changed, p.note.action, p.tasks.length], ["resumed", true, "none", 0]);
  assert.deepEqual([p.contact_mark.handoff_source, p.contact_mark.handoff_id, p.contact_mark.handoff_status, p.contact_mark.handoff_note_id], ["agency", r.reply_id, "open", "n1"]);
  assert.ok(p.contact_mark.agency_reply_log.includes(r.reply_id));
  // died after the note, before the task: the task is still created, once
  const q = planReply({ reply: r, contact: contact({}), notes: [storedNote], tasks: [], now: NOW + 60000 });
  assert.deepEqual([q.status, q.note.action, q.tasks.length, q.contact_mark.handoff_note_id], ["resumed", "none", 1, "n1"]);
  // once the mark is written, a third send is a plain duplicate
  const done = { ...afterTask, contact: contact({ ...p.contact_properties, ...p.contact_mark }) };
  const third = planReply({ reply: r, ...done, now: NOW + 120000 });
  assert.deepEqual([third.status, third.changed, third.tasks.length, third.note.action, Object.keys(third.contact_mark).length], ["duplicate", false, 0, "none", 0]);
});
test("a new reply on an open hand-off is added to the thread note and opens no second task", () => {
  const r1 = validateReply(reply(), NOW).reply; const state = {};
  apply(state, planReply({ reply: r1, now: NOW }));
  const r2 = validateReply(reply({ reply_id: "kl-r-0002", label: "info_request", reply_text: "Also, do you support SSO?" }), NOW).reply;
  const p = planReply({ reply: r2, ...state, now: NOW });
  assert.equal(p.status, "appended"); assert.deepEqual(p.tasks, []); assert.equal(p.queue, "enterprise_ae");
  assert.deepEqual([p.note.action, p.note.id], ["append", "n1"]);
  assert.ok(p.note.properties.hs_note_body.includes("Also, do you support SSO?") && p.note.properties.hs_note_body.includes(r1.reply_text));
  assert.equal(p.contact_mark.handoff_id, undefined, "the open hand-off keeps its id");
  assert.equal(p.contact_mark.agency_reply_log.split("\n").length, 2);
});
test("inbound meets outbound: a form contact keeps every inbound field and its owner", () => {
  const c = contact({ routed_to: "midmarket_ae", lead_score: "82", last_submission_id: "abc", rep_decision: "accept", decision_queue: "midmarket_ae", lifecyclestage: "salesqualifiedlead", firstname: "Maya", company: "Northwind Freight" });
  const p = planReply({ reply: validateReply(reply({ email: c.properties.email, company_size: 9000, first_name: "M." }), NOW).reply, contact: c, company: company({ account_queue: "enterprise_ae" }), now: NOW });
  assert.deepEqual([p.queue, p.why], ["midmarket_ae", "contact"]);
  const written = { ...p.contact_properties, ...p.contact_mark };
  for (const k of ["routed_to", "lead_score", "routing_reason", "last_submission_id", "rep_decision", "rejection_reason", "decision_queue", "hs_lead_status", "lifecyclestage", "firstname", "company", "minutes_to_first_touch"])
    assert.equal(k in written, false, k);
  assert.equal(Object.keys(written).some((k) => /^(first|last)_touch_/.test(k)), false);
  assert.equal(p.company.action, "link", "an owned company is never re-owned");
});
test("a form contact outside the rep queues falls to the company owner, then size; routed_to stays", () => {
  const p = planReply({ reply: validateReply(reply({ company_size: 75 }), NOW).reply, contact: contact({ routed_to: "nurture", last_submission_id: "x" }), company: company({ numberofemployees: "75" }), now: NOW });
  assert.deepEqual([p.queue, p.why], ["smb_ae", "size"]); assert.equal("routed_to" in p.contact_properties, false);
  assert.deepEqual(p.company, { action: "update", id: "500", properties: { account_queue: "smb_ae" } });
});
test("size unknown goes to sdr and the company gets no owner; a personal email gets no company", () => {
  const p = planReply({ reply: validateReply(reply({ company_size: "" }), NOW).reply, now: NOW });
  assert.deepEqual([p.queue, p.why, p.company.properties.account_queue], ["sdr", "size unknown", undefined]);
  assert.equal(planReply({ reply: validateReply(reply({ email: "not.a.real.lead.r12@gmail.com", company_domain: "", company_name: "" }), NOW).reply, now: NOW }).company.action, "none");
});
test("note text is escaped and capped", () => {
  const r = validateReply(reply({ reply_text: `<b>No</b> & "stop"`, thread: Array.from({ length: 20 }, (_, i) => ({ from: "jo@wrenhollow.example.com", at: new Date(NOW - (30 - i) * 86400e3).toISOString(), text: "x".repeat(5000) })) }), NOW).reply;
  const body = planReply({ reply: r, now: NOW }).note.properties.hs_note_body;
  assert.ok(body.includes("&lt;b&gt;No&lt;/b&gt; &amp; &quot;stop&quot;")); assert.equal(body.includes("<b>No"), false);
  assert.ok(body.length <= HANDOFF.noteMax); assert.match(body, /earlier emails left out/);
});
test("a reply older than its answer time is accepted and lands overdue", () => {
  const r = validateReply(reply({ received_at: new Date(NOW - 5 * 3600e3).toISOString() }), NOW).reply;
  assert.ok(Date.parse(planReply({ reply: r, now: NOW }).tasks[0].hs_timestamp) < NOW);
});
```

- [ ] **Step 2: Run** `node --test handoff.test.js`. Expected: FAIL, `planReply is not a function`.
- [ ] **Step 3: Implement** `planReply` and the four helpers in `handoff.js`. Reply-log lines older than the newest `logMax` are dropped.
- [ ] **Step 4: Run** `npm test`. Expected: 0 fail.
- [ ] **Step 5: Commit** `handoff.js handoff.test.js`, message `handoff: plan the writes for one reply (labels, duplicates, resumed runs, record guard, inbound meets outbound)`.

### Task 4: The seeded reply set and the offline replay

**Files:**
- Create: `handoff-replies.csv`, `handoff_replay.js`
- Modify: `handoff.test.js`

**Interfaces:**
- Consumes: `planReply`, `validateReply`; `replay.js` `readCsv`, `replay`; `leads.csv`.
- Produces:
  - `handoff-replies.csv`, header `id,reply_id,age_min,campaign,label,email,first_name,last_name,title,company,domain,employees,reply_text,case,expect_status,expect_queue` (the `email` and `domain` column names are what `deploy.py` `demo_records()` reads).
  - `handoff_replay.js` exports `replyBody(row, now) -> object` (the webhook body: `received_at` = `now - age_min` minutes as ISO, `company_name` = `company`, `company_domain` = `domain`, `company_size` = `employees`, `thread` = two earlier emails from `jo@wrenhollow.example.com` built from the campaign id), `inboundState(leads) -> { contacts: {email: {id, properties}}, companies: {domain: {id, properties}}, tasks: {email: []}, notes: {email: []} }` (from `replay(leads)`: each routed lead's `email`, `routed_to`, a `last_submission_id`, and each company's `domain`, `account_queue` / `numberofemployees`; `planReply`'s record guard reads `email` and `domain`), and `replayReplies(rows, state, { now }) -> [{ id, reply_id, ok, status, queue, why, company_action, note_action, tasks: number, task_subjects: string[] }]` (applies each plan to `state`). `node handoff_replay.js` prints one line per reply.

The 24 rows (ids R01-R24; `reply_id` = `kl-r-00NN` except R24):

| id | label | who / case | expect_status | expect_queue |
|---|---|---|---|---|
| R01 | positive | new, Brinemoor Shipping, 2400, logistics-ops-q4, age 20 | handoff | enterprise_ae |
| R02 | positive | new, Vellacott Freight, 310, age 30 | handoff | midmarket_ae |
| R03 | positive | new, Pinecone Couriers, 40, age 45 | handoff | smb_ae |
| R04 | positive | new, Larkfield Transport, size blank, age 10 | handoff | sdr |
| R05 | positive | `maya@northwind-freight.example.com` (inbound L01, midmarket_ae), reply says 9000 staff, age 15 | handoff | midmarket_ae |
| R06 | positive | new person at `lumen-health.example.com` (owned by enterprise_ae through L03), reply says 50 staff | handoff | enterprise_ae |
| R07 | positive | `diego@rapido-delivery.example.com` (inbound L18, nurture, company has no owner, 75 staff) | handoff | smb_ae |
| R08 | positive | new, Ironbridge Haulage, 450, age 300 (already past 4 h) | handoff | midmarket_ae |
| R09 | info_request | new, Corrowdale Cargo, 5200, revops-leaders | handoff | enterprise_ae |
| R10 | info_request | second reply from R03's contact, new reply_id | appended | smb_ae |
| R11 | info_request | second person at Vellacott Freight (made by R02), size blank | handoff | midmarket_ae |
| R12 | info_request | `not.a.real.lead.r12@gmail.com`, no company | handoff | sdr |
| R13 | neutral | new, Quillstone Supply, 22, founder-led-sales | handoff | smb_ae |
| R14 | neutral | `sara@fjordsoft.example.com` (inbound L07, sdr) | handoff | sdr |
| R15 | neutral | new, Oakhollow Trading, size blank | handoff | sdr |
| R16 | wrong_person | new, Halden Parcel, 180 | referral | (blank) |
| R17 | wrong_person | `mark@evansconsulting.example.com` (inbound L16, partnerships) | referral | (blank) |
| R18 | negative | new, Brackenridge Lines, 600 | note_only | (blank) |
| R19 | negative | new, Pellridge Foods, 90; text holds `<b>`, `&` and quotes | note_only | (blank) |
| R20 | unsubscribe | new, Thornbury Goods, 35 | note_only | (blank) |
| R21 | unsubscribe | from R13's contact while its hand-off is open | appended | smb_ae |
| R22 | out_of_office | new, Wexcombe Freight | ignored | (blank) |
| R23 | out_of_office | from R01's contact | ignored | (blank) |
| R24 | positive | same `reply_id` as R01 (`kl-r-0001`) | duplicate | (blank) |

Campaigns: R01-R08 and R24 `logistics-ops-q4`; R09-R12 and R16-R19 `revops-leaders`; R13-R15 and R20-R23 `founder-led-sales`. `age_min` is 20 unless the table says otherwise. All new prospects are on `<slug>.outbound.example.com`. Missing key and malformed bodies are requests of the live script (Task 7) and unit tests (Task 2), not rows. Every company name in the CSV is on the list checked in Task 1 step 2.

- [ ] **Step 1: Write the failing tests**

```js
const rows = readCsv(path.join(__dirname, "handoff-replies.csv"));
const run = (state) => replayReplies(rows, state, { now: NOW });
test("every seeded reply does what its hand label says", () => {
  const got = run(inboundState(readCsv(path.join(__dirname, "leads.csv"))));
  assert.equal(rows.length, 24);
  assert.deepEqual(Object.fromEntries(got.map((g) => [g.id, [g.status, g.queue || ""]])), Object.fromEntries(rows.map((r) => [r.id, [r.expect_status, r.expect_queue]])));
  assert.deepEqual([...new Set(rows.map((r) => r.label))].sort(), [...HANDOFF.labels].sort(), "every label is in the set");
});
test("the seeded set, counted by hand", () => {
  const got = run(inboundState(readCsv(path.join(__dirname, "leads.csv"))));
  const n = (f) => got.filter(f).length;
  assert.equal(n((g) => g.status === "handoff"), 14);
  assert.equal(got.flatMap((g) => g.task_subjects).filter((s) => HANDOFF.subjects.handoff.test(s)).length, 14);
  assert.equal(got.flatMap((g) => g.task_subjects).filter((s) => HANDOFF.subjects.referral.test(s)).length, 2);
  assert.equal(n((g) => g.note_action === "create"), 19); assert.equal(n((g) => g.note_action === "append"), 2);
  assert.equal(n((g) => g.company_action === "create"), 12);
  assert.equal(n((g) => g.status === "ignored"), 2); assert.equal(n((g) => g.status === "duplicate"), 1);
});
test("pass 2 of the same replies writes nothing", () => {
  const state = inboundState(readCsv(path.join(__dirname, "leads.csv")));
  run(state);
  const again = run(state);
  assert.deepEqual([...new Set(again.map((g) => g.status))].sort(), ["duplicate", "ignored"]);
  assert.equal(again.reduce((s, g) => s + g.tasks, 0), 0);
});
test("the inbound contacts in the set keep their inbound queue", () => {
  const state = inboundState(readCsv(path.join(__dirname, "leads.csv")));
  const before = Object.fromEntries(Object.entries(state.contacts).map(([e, c]) => [e, c.properties.routed_to]));
  run(state);
  for (const [e, q] of Object.entries(before)) assert.equal(state.contacts[e].properties.routed_to, q, e);
});
test("every seeded reply is demo data", () => {
  for (const r of rows) assert.ok(HANDOFF.demoDomain.test(r.email.split("@")[1]) || HANDOFF.demoFreeMail.test(r.email), r.id);
});
```

If a hand count in the second test disagrees with the CSV as written, recount by hand from the table above before changing either; the table is the intent.

- [ ] **Step 2: Run** `node --test handoff.test.js`. Expected: FAIL (no CSV, no module).
- [ ] **Step 3: Write** `handoff-replies.csv` (24 rows as in the table, plain made-up reply texts of one or two sentences) and `handoff_replay.js`.
- [ ] **Step 4: Run** `npm test` and `node handoff_replay.js`. Expected: 0 fail; 24 lines.
- [ ] **Step 5: Commit** `handoff-replies.csv handoff_replay.js handoff.test.js`, message `handoff: 24 seeded replies and an offline replay (pass 2 writes nothing)`.

### Task 5: Fields, queue options, reset

**Files:**
- Modify: `deploy.py` (`QUEUES` :42-50, `PROPS` :552-760, `setup_nodes` :763, `DEMO_CSVS` :805, `FOUND_JS` / `PLAN_ARCHIVE_JS` :820-865), `fields.md`, `handoff.test.js`
- Regenerate: `setup-workflow.json`, `reset-workflow.json`

**Interfaces:**
- Produces: the 12 properties of "New contact fields" in `PROPS` (group `contactinformation`; enumeration options built from Python lists `HANDOFF_QUEUES = QUEUES[:4] + ["agency"]`, `HANDOFF_OUTCOMES`, in the order shown above); `QUEUES` ends `..., "sales_manager", "agency"`; setup workflow gains `Option updates` (Code: `return [{name:"routed_to"},{name:"decision_queue"}]` each with the full new option list) and `Update options` (`PATCH {API}/crm/v3/properties/contacts/{name}`, body `{ options }`, never-error), wired `Create property -> Option updates -> Update options`; `DEMO_CSVS` gains `"handoff-replies.csv"`; the reset reads and archives notes linked to demo contacts as well as deals and tasks (`link_reads` over `['deals','tasks','notes']`, `linked.notes`, archive `objectType` `notes`).

- [ ] **Step 1: Write the failing tests**

```js
const setupDefs = () => { const js = JSON.parse(fs.readFileSync(path.join(__dirname, "setup-workflow.json"), "utf8")).nodes.find((n) => n.name === "Property definitions").parameters.jsCode; return JSON.parse(js.slice("return ".length, js.lastIndexOf(".map("))); };
test("the setup workflow creates every hand-off field with the rule file's values, and fields.md lists them", () => {
  const defs = setupDefs(); const opts = (n) => defs.find((d) => d.def.name === n)?.def.options?.map((o) => o.value);
  assert.deepEqual(opts("handoff_source"), [HANDOFF.source]);
  assert.deepEqual(opts("handoff_status"), ["open", "closed"]);
  assert.deepEqual(opts("handoff_queue"), [...HANDOFF.repQueues, HANDOFF.agencyQueue]);
  assert.deepEqual(opts("handoff_outcome"), Object.keys(HANDOFF.outcomes));
  assert.deepEqual(opts("routed_to").slice(-2), [HANDOFF.managerQueue, HANDOFF.agencyQueue]);
  assert.deepEqual(opts("account_queue"), HANDOFF.aeQueues, "company owners are still the 3 AE queues");
  const doc = fs.readFileSync(path.join(__dirname, "fields.md"), "utf8");
  for (const n of ["handoff_source", "agency_reply_log", "handoff_id", "handoff_status", "handoff_queue", "handoff_campaign", "handoff_note_id", "minutes_to_first_answer", "handoff_outcome", "handoff_outcome_reason", "handoff_outcome_at", "agency_do_not_contact"]) {
    assert.ok(defs.some((d) => d.objectType === "contacts" && d.def.name === n), n); assert.ok(doc.includes("`" + n + "`"), n);
  }
  const cells = (name) => doc.split("\n").find((l) => l.startsWith("| `" + name + "` |")).split(/(?<!\\)\|/).length;
  assert.equal(cells("agency_reply_log"), cells("handoff_id"), "the pipes in the log format are escaped, so the row keeps 6 columns");
  assert.match(doc.split("\n").find((l) => l.startsWith("| `decision_queue` |")), /7 inbound queues/);
});
test("existing select fields get their new options by an update, not only a create", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "setup-workflow.json"), "utf8"));
  const u = w.nodes.find((n) => n.name === "Update options");
  assert.equal(u.parameters.method, "PATCH"); assert.match(u.parameters.url, /crm\/v3\/properties\/contacts/);
  assert.ok(w.nodes.find((n) => n.name === "Option updates").parameters.jsCode.includes('"sales_manager"'));
});
test("the reset workflow knows every seeded reply and archives notes", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "reset-workflow.json"), "utf8"));
  const recs = w.nodes.find((n) => n.name === "Demo records").parameters.jsCode;
  for (const r of rows) assert.ok(recs.includes(`"${r.email.toLowerCase()}"`), r.id);
  assert.ok(w.nodes.find((n) => n.name === "Found").parameters.jsCode.includes("'notes'"));
});
```

- [ ] **Step 2: Run** `node --test handoff.test.js`. Expected: the 3 new tests FAIL.
- [ ] **Step 3: Edit `deploy.py`** as in Interfaces, then run `python3 deploy.py --export`.
- [ ] **Step 4: Edit `fields.md`.** Line 5: add the hand-off workflow and what the watchdog, decision and funnel now also touch. `routed_to` section and row: allowed values are now 9; written also by hand-off "only on a contact that has none". `decision_queue` row (`fields.md:35`): allowed values become "the 7 inbound queues (the select also lists `sales_manager` and `agency`; decision never writes them)". Add these rows to the contact table (inside a table cell a pipe is written `\|`, or GitHub splits the row):

| Field | Type | Written by | Allowed values | Broken looks like | Check that catches it |
|---|---|---|---|---|---|
| `handoff_source` | select | hand-off (every stored reply) | `agency` | blank on a contact with a reply log | `handoff_live.js` read-back; outbound report `scope` |
| `agency_reply_log` | text | hand-off | lines `reply_id\|time\|campaign\|label` | a reply id missing after a 200; the same id twice | `handoff.test.js` (same reply twice writes nothing); live pass 2 |
| `handoff_id` | text | hand-off (opens), never cleared | a `reply_id` | set with no `[queue] Hand-off:` task carrying it | `handoff_live.js` (one task per hand-off) |
| `handoff_status` | select | hand-off (`open`), decision outcome branch (`closed`) | `open`, `closed` | `open` with a completed task and an outcome; `closed` with no outcome | `handoff.test.js` outcome tests; outbound report "answered, no outcome" |
| `handoff_queue` | select | hand-off, decision outcome branch (`agency` on `wrong_person`) | the 4 rep queues, `agency` | differs from the queue in the open task's subject | `handoff_live.js` read-back |
| `handoff_campaign` | text | hand-off | a campaign id | blank on an open hand-off | `handoff_live.js` read-back |
| `handoff_note_id` | text | hand-off | a HubSpot note id | blank on an open hand-off (a second reply would open a new note) | `handoff_live.js` (R10 lands in R03's note) |
| `minutes_to_first_answer` | number | watchdog | whole minutes ≥ 0 | blank a day after the hand-off task was completed | `handoff_live.js` (minutes = completed − received) |
| `handoff_outcome` | select | decision outcome branch | the 6 outcomes | set while the task is still open | `handoff.test.js`; `handoff_live.js` |
| `handoff_outcome_reason` | text | decision outcome branch | free text | blank on an outcome that needs a reason | `handoff.test.js` (400 without a reason) |
| `handoff_outcome_at` | datetime | decision outcome branch | time of the outcome | blank with an outcome set | `handoff_live.js` read-back |
| `agency_do_not_contact` | checkbox | hand-off | `true` | blank on a contact whose log holds `negative` or `unsubscribe` | `handoff_live.js` (R18-R21) |

And to "Not fields": the hand-off task (`[queue] Hand-off: <name>`, watched only by the hand-off part of the watchdog), the manager task, the referral task, the thread note.

- [ ] **Step 5: Run** `npm test && git status --short -- '*workflow.json'`. Expected: 0 fail; only `setup-workflow.json` and `reset-workflow.json` changed.
- [ ] **Step 6: Commit** `deploy.py fields.md handoff.test.js setup-workflow.json reset-workflow.json`, message `handoff: 12 contact fields, two queue options, reset covers the reply set and notes`.

### Task 6: The reply intake workflow (8th workflow)

**Files:**
- Create: `handoff_glue.js`
- Modify: `deploy.py` (`ID_KEYS`, new `handoff_code`, `handoff_nodes`, `WORKFLOWS`, `push()` guard, docstring "8"), `.env.example`, `exports.test.js:12-13`, `webhook_key.test.js:30`, `handoff.test.js`
- Generate: `handoff-workflow.json`

**Interfaces:**
- Consumes: `validateReply`, `planReply`, `key_nodes()`, `code()`, `hubspot()`, `if_true()`, `switch()`, `respond()`, `j()`.
- Produces:
  - `handoff_code(glue: str) -> str` in `deploy.py`: `handoff.js` cut at `\nif (typeof module` + `"\n"` + the named glue file.
  - `ID_KEYS["HANDOFF_ID"] = "INBOUND_WF_HANDOFF_ID"`; `WORKFLOWS` entry `("HANDOFF_ID", "Inbound CRM: outbound reply hand-off", "handoff_nodes", "handoff-workflow.json")` (last); `push()` treats `HANDOFF_ID` like `DECISION_ID` (no schedule, activate, assert active).
  - Nodes, in order: `Agency reply` (webhook, POST, path `outbound-reply-handoff`, responseMode `responseNode`) -> `Check key` -> `Key ok?` [false -> `Respond 401`] -> `Check reply` (Code: pure + `return [{ json: validateReply($('Agency reply').first().json.body || {}, Date.now()) }];`) -> `Valid?` [false -> `Respond 400` `{status:400, errors}`] -> `Ignored?` (label `out_of_office`) [true -> `Respond ignored` `{status:"ignored", reply_id, label}`, 200] -> `Read contact` (GET `contacts/{email}?idProperty=email&properties=<list>&associations=tasks,notes`, never-error; `<list>` = `email, firstname, lastname, jobtitle, company, routed_to, hubspot_owner_id, lead_score, last_submission_id, rep_decision, decision_queue` plus the 12 hand-off fields) -> `Read tasks` (tasks batch read, never-error) -> `Read notes` (notes batch read of `hs_note_body`, never-error) -> `Has a domain?` (IF: `{{ $('Check reply').first().json.reply.company_domain !== '' }}`) [false -> `Get owner`; a free-mail reply such as R12 has no domain, and a search for `domain EQ ""` is a request the inbound side never sends] -> `Find company` (companies search by `reply.company_domain`, properties `domain, name, account_queue, numberofemployees`, oldest first, limit 1, never-error) -> `Get owner` -> `Plan` (Code: `handoff_code("handoff_glue.js")`) -> `Write?` [false -> `Respond` with `$json`, response code `$json.http`] -> `Company action` (switch create / update / link / none) -> `Create company` / `Update company` -> `Upsert contact` (contacts batch upsert by email, `contact_properties`) -> `Has a company?` -> `Link contact to company` -> `Note action` (switch create / append / none) -> `Create note` (POST notes with association to the contact, type 202) / `Append note` (PATCH note) -> `Any tasks?` -> `Create tasks` (tasks batch create, each with association type 204 to the contact) -> `Mark contact` (PATCH contact with `contact_mark` plus `handoff_note_id` when a note was created; last write) -> `Build response` -> `Respond handed`.
  - `handoff_glue.js` output item: `{ ...plan, reply_id, email, dry_run, http: plan.status === "refused" ? 400 : 200, write: plan.changed && !dry_run, contact_id, stored }` where `stored = { contact: {id, ...properties} | null, tasks: [{id, ...properties}], notes: [{id, ...properties}] }` (the read-back a dry run returns). `write` is false for `ignored`, `refused`, `duplicate` and every dry run.
  - Read checks in `handoff_glue.js`, written the way `decision_glue.js:10-15` does it: `Read contact` must answer 200 or 404, else throw; 404 = `contact: null`. A batch read (`Read tasks`, `Read notes`) is looked at only when the contact exists and has associations of that kind, and then must answer 200 or 207, else throw; otherwise `tasks = []` / `notes = []` without reading the node's status (for a new contact those nodes ran with `inputs: []` and their status means nothing). `Find company` is read only when `$('Find company').isExecuted`, and then must answer 200, else throw; not executed = `company: null`. `company` = its first result or null.
  - Response of a write: the plan plus `written: { company_id, contact_id, note_id, task_ids }`. No other response carries `written`.

- [ ] **Step 1: Write the failing tests**

```js
const pureHandoff = () => fs.readFileSync(path.join(__dirname, "handoff.js"), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
const glueText = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/\r\n/g, "\n");
test("the hand-off workflow holds handoff.js + handoff_glue.js, has no schedule, and writes the contact's marks last", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "handoff-workflow.json"), "utf8"));
  const byName = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  assert.equal(byName.Plan.parameters.jsCode, pureHandoff() + "\n" + glueText("handoff_glue.js"), "run python3 deploy.py --export");
  assert.ok(byName["Check reply"].parameters.jsCode.startsWith(pureHandoff() + "\n"));
  assert.equal(w.nodes.some((n) => n.type.includes("scheduleTrigger")), false);
  assert.equal(byName["Agency reply"].parameters.path, "outbound-reply-handoff");
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  assert.deepEqual(next("Mark contact"), ["Build response"]);
  const reach = (from) => { const seen = new Set(); const walk = (n) => { if (seen.has(n)) return; seen.add(n); for (const o of w.connections[n]?.main || []) for (const c of o || []) walk(c.node); }; walk(from); return seen; };
  for (const writer of ["Create company", "Update company", "Upsert contact", "Create note", "Append note", "Create tasks"]) assert.ok(reach(writer).has("Mark contact"), writer);
  for (const n of [...next("Valid?", 1), ...next("Ignored?", 0), ...next("Write?", 1)].flatMap((x) => [...reach(x)])) assert.notEqual(byName[n].type, "n8n-nodes-base.httpRequest", `${n}: a refused, ignored or duplicate reply reaches no HubSpot write`);
  // the door: Valid? and Write? test exactly the flags the rule file sets, and a blank domain skips the company search
  assert.match(JSON.stringify(byName["Valid?"].parameters), /\$json\.ok/); assert.match(JSON.stringify(byName["Write?"].parameters), /\$json\.write/);
  assert.deepEqual([next("Has a domain?", 0), next("Has a domain?", 1)], [["Find company"], ["Get owner"]]);
  assert.deepEqual(next("Find company"), ["Get owner"]);
  assert.match(byName.Plan.parameters.jsCode, /\$\('Find company'\)\.isExecuted/);
  assert.match(JSON.stringify(byName["Respond ignored"].parameters), /reply_id/);
});
// non-goals (no sending tool, no AI step, no booking): the hand-off paths talk to HubSpot and nothing else
const onlyHubSpot = (file, names) => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, file), "utf8"));
  for (const n of w.nodes.filter((x) => x.type === "n8n-nodes-base.httpRequest" && (!names || names.includes(x.name))))
    assert.match(n.parameters.url, /^(=|=\{\{ ')?https:\/\/api\.hubapi\.com\//, `${file} / ${n.name}`);
  if (names) for (const name of names) assert.ok(w.nodes.some((x) => x.name === name), `${file}: no node ${name}`);
};
test("the hand-off workflow calls HubSpot only", () => onlyHubSpot("handoff-workflow.json"));
```

In `exports.test.js` change the title and count to 8, and add inside the per-file loop the node-type allowlist (every type the 7 exports use today, checked 1 Dec, and nothing else: no LLM, mail, calendar or other-service node can be added to any workflow without this failing):

```js
const TYPES = ["webhook", "manualTrigger", "scheduleTrigger", "code", "if", "switch", "httpRequest", "respondToWebhook"].map((t) => "n8n-nodes-base." + t);
for (const n of wf.nodes) assert.ok(TYPES.includes(n.type), `${f} / ${n.name}: node type ${n.type}`);
```

In `webhook_key.test.js:30` add `["handoff-workflow.json", "Agency reply"]` to the list, and change its line-2 comment from "the two webhooks" to three.

- [ ] **Step 2: Run** `npm test`. Expected: the two new tests, the exports test and the new key test FAIL (no file).
- [ ] **Step 3: Write** `handoff_glue.js`, `handoff_nodes()` and the `deploy.py` wiring; add `INBOUND_WF_HANDOFF_ID=` to `.env.example` and change its "two listening webhooks" comment to three (same for the comment at `deploy.py:106` and the docstring's "7 n8n workflows" / "7 workflow ids"); run `python3 deploy.py --export`.
- [ ] **Step 4: Run** `npm test && git status --short -- '*workflow.json'`. Expected: 0 fail; only `handoff-workflow.json` is new.
- [ ] **Step 5: Commit** `handoff_glue.js deploy.py .env.example exports.test.js webhook_key.test.js handoff.test.js handoff-workflow.json`, message `handoff: reply intake workflow behind the shared key`.

### Live runs: how to run a workflow by hand, and how to go back (Tasks 7, 12, 13)

**Manual executions.** Never read a workflow id out of `.env`. Find the workflow with the n8n MCP `search_workflows` by its exact name from `deploy.py` `WORKFLOWS`, confirm it sits in the folder "Inbound routing (portfolio demo)", then `execute_workflow` in manual mode on its trigger, with the body the script printed as the webhook body:

| Workflow (exact name) | Trigger node | Body |
|---|---|---|
| `Inbound lead routing: setup properties (run once)` | `Run once` (manual trigger) | none |
| `Inbound routing: reset demo data (archive only)` | `Run reset` (manual trigger) | none |
| `Inbound CRM: SLA watchdog` | `Test run` (webhook) | the printed `complete` / `w1` / `w2` / `read` body |
| `Inbound CRM: funnel report` | `Test run` (webhook) | the printed `r1` / `r2` body |

Never execute a workflow whose name is not in this table (Task 13 adds only `Inbound CRM: data hygiene`, as README step 5 says), and never open, edit or run anything outside that folder. Note each execution id; ids may be printed, the n8n URL may not.

**Rollback.** Each line is a live action and needs Manveen's go. Nothing in a rollback deletes a record.
1. Data: run the reset workflow. It archives only the exact demo emails and domains from the demo CSVs (recycle bin, restorable 90 days).
2. Code in the 7 older workflows (two of them active webhooks): `git stash -u` if the tree is dirty, `git switch main && python3 deploy.py` (re-pushes the 7 workflows as committed on `main`; on `main` every argument still deploys, so type exactly that), then `git switch outbound-reply-handoff` and `git stash pop`.
3. The hand-off workflow: `main`'s `deploy.py` does not know it, so unpublish it in n8n (Manveen, or the n8n MCP `unpublish_workflow` after `search_workflows` by the name `Inbound CRM: outbound reply hand-off`); its webhook then stops listening.
4. Fields: the 12 new contact properties and the 2 new options on `routed_to` / `decision_queue` stay by default (blank on every non-demo contact, read by nothing on `main`). To remove them Manveen archives the 12 properties in HubSpot's property settings.

### Task 7: LIVE A: deploy, create the fields, replay the replies twice

**LIVE: needs Manveen's go.** Park it with the commands below and carry on with Tasks 8-11 (all offline). The deploy pushes whatever the branch holds when it runs, so step 2 says which of two cases applies.

**Files:**
- Create: `handoff_live.js` (subcommands `plan`, `smoke` and `run` only in this task), `handoff-live-<date>.json` (written by the run)

**Interfaces:**
- Consumes: `env.js` `loadEnv`/`need`, `handoff_replay.js`, `replay.js`, the `x-demo-key` header, `.env` keys `N8N_URL`, `INBOUND_DEMO_WEBHOOK_KEY`. `.env` is read inside the subcommands that need it, never at require time.
- Produces:
  - `node handoff_live.js plan` (offline: prints the 24 expected lines, the 6 bad inputs and the write counts of a run; reads no `.env`).
  - `node handoff_live.js smoke`: posts one inbound `{ email: <L03's email>, decision: "accept", dry_run: true }` to `/webhook/inbound-rep-decision` with the key. PASS when the answer is 200 or 404 (`no contact with that email or id`) and has the inbound keys `decision` and `deal_updates` and no `outcome` key: the old path still answers. Writes nothing.
  - `node handoff_live.js run` posts, in this order:
    1. The 6 bad requests, every one with `dry_run: true` so a wrong `Key ok?` / `Valid?` wiring still writes nothing: R01's body with no key (401); R01's body with a wrong key (401); R01's body without `reply_id` (400); R01's body with `label: "interested"` (400); `email: "probe@not-a-demo.invalid"`, `company_domain: "not-a-demo.invalid"` (400; the reserved `.invalid` domain is the repo's convention for a planted non-demo record, `funnel_live.js:23`, and the reset could not remove a record on any other real-looking domain); R01's body with `thread: "x"` (400).
    2. `before`: one `dry_run: true` post for each of the four inbound emails (rows R05, R07, R14, R17, with `reply_id: "kl-r-before-<id>"` and `label: "positive"`), keeping `stored.contact`.
    3. Pass 1: the 24 replies one at a time. 4. Pass 2: the same 24 again.
    5. Read-back: for each distinct email, its first row in `handoff-replies.csv` with the row's own `reply_id`, `label: "positive"` and `dry_run: true`. Expected answer: `duplicate` with `stored` filled, for every email that has a stored reply; for R22's email (its only reply was `out_of_office`) `handoff` with `write: false` and `stored.contact === null`.
  - It prints `PASS|FAIL  <label>` lines, writes `handoff-live-<YYYY-MM-DD>.json` `{ ran_at, replay_file, checks, bad, before, pass1, pass2, back }`, exits 0/1/2, and never prints the URL or key.
  - Checks (each one line): the 6 bad requests got 401/401/400/400/400/400 and none of the 6 answers carries `written`; status and queue of all 24 equal the offline replay; R22 and R23 answered `ignored`, each answer carrying its `reply_id` and `label`; 14 hand-off tasks with the expected subjects, due = received + answer time, priority MEDIUM (LOW for the 3 neutral); 2 referral tasks; 19 notes created, 2 appended (R10's text is in R03's note); 12 companies created, 0 for the gmail reply (R12 answered `handoff`, queue `sdr`); R05/R07/R14/R17: `routed_to`, `lead_score` and `last_submission_id` in the read-back equal `before`; the 15 new contacts have no `last_submission_id`; R18-R21 have `agency_do_not_contact = true`; R22: no contact exists; pass 2: every answer is `duplicate` or `ignored` and the read-back shows the same task, note and log-line counts as after pass 1.

- [ ] **Step 1 (offline): Write `handoff_live.js`** with `plan`, `smoke` and `run`; run `node handoff_live.js plan`. Expected: 24 lines, 6 bad inputs, exit 0, no network. Commit `handoff_live.js`, message `handoff: live replay script (plan, smoke and run)`.
- [ ] **Step 2 (LIVE): Deploy.** Tell Manveen which case this is before he says go (`git log --oneline main..HEAD` shows which tasks are committed):
  - (a) Run at the Task 6 or Task 7-step-1 commit: creates one new n8n workflow (inactive) and stops; after the id is in `.env`, re-pushes all 8 workflows. The 7 existing ones get the same code, except setup and reset (Task 5's changes); the hand-off workflow's webhook is activated.
  - (b) Run after any of Tasks 8-10 is committed: all of (a), and the same push also changes the ACTIVE rep-decision webhook (new `Hand-off outcome?` branch, Task 8), adds write nodes to the inactive watchdog (Task 9) and read nodes to the inactive funnel report (Task 10). Task 12 step 1 is then a no-op.

```bash
python3 deploy.py            # prints: created 'Inbound CRM: outbound reply hand-off' (inactive): add INBOUND_WF_HANDOFF_ID=... to .env
# Manveen adds the id to .env and moves the workflow into his folder in n8n
python3 deploy.py            # expect 8 lines "... nodes pushed, live code matches, exported ..."
git status --short -- '*workflow.json'   # expect nothing: the live exports equal the offline ones
node handoff_live.js smoke   # expect PASS: the inbound decision path still answers (matters most in case (b))
```

If `smoke` fails in case (b), stop and roll back the code (Rollback 2) before anything else. Do not run `node decision_live.js run` here; the inbound live checks are Task 13.

- [ ] **Step 3 (LIVE): Run the setup workflow once** (manual execution, see "Live runs"). Writes to HubSpot: 12 new contact properties; `routed_to` and `decision_queue` gain the options `sales_manager` and `agency`. Expected: `Create property` answers 201 for the 12 new names and 409 for the existing ones; `Update options` answers 200 twice. If a PATCH is refused, stop and report the status (the fallback is adding the two options by hand in HubSpot's property settings).
- [ ] **Step 4 (LIVE): Reset, inbound replay, hand-off replay.** Writes: the reset archives the demo records (recycle bin, restorable 90 days); `replay_live.js` posts 20 leads three times; `handoff_live.js run` creates 15 contacts, 12 companies, 19 notes and 16 tasks, and its 6 bad requests and all its read-backs write nothing.

```bash
# run the reset workflow (manual execution); expect "Reset: archived ..." and no FAILED
node replay_live.js          # expect 14 PASS, exit 0
node handoff_live.js run     # expect every line PASS, exit 0
```

If `Create note` fails on the association type, read HubSpot's answer in the execution, correct the type id in `handoff_nodes()`, `python3 deploy.py`, reset and rerun. If R12 fails at `Find company`, the `Has a domain?` branch is wired wrong (Task 6). To undo: see Rollback above (1 for the data, 2-4 for the rest).

- [ ] **Step 5: Commit** `handoff-live-<date>.json` and any re-exported `*workflow.json`, message `handoff: live replay, pass 2 creates nothing`.

### Task 8: Rep outcomes: rule and decision-webhook branch

**Files:**
- Create: `handoff_outcome_glue.js`
- Modify: `handoff.js`, `handoff.test.js`, `deploy.py` (`decision_nodes` :1249-1390, edges :1365-1368)
- Regenerate: `decision-workflow.json`

**Interfaces:**
- Produces:
  - `validateOutcome(body = {}) -> { ok, errors: string[], email, contact_id: string|null, handoff_id, outcome, reason, dry_run }`. Errors: `contact_id must be a HubSpot id (digits)`, `email or contact_id required`, `handoff_id required`, `outcome must be one of worked, meeting_booked, not_a_fit, wrong_person, already_in_pipeline, no_response_from_prospect`, `reason required for <outcome>`. `reason` trimmed, cut to `reasonMax`.
  - `planOutcome({ input, contact, tasks = [], now }) -> { status: 200|404|409, changed: boolean, message, outcome, reason, contact_update: { id, properties } | null, task_updates: [{ id, properties }], new_task: object | null }`. 404 `no contact with that email or id`; 409 `no hand-off <id> on this contact` when `contact.properties.handoff_id !== input.handoff_id`; 200 unchanged `already recorded: <outcome> at <time>; nothing changed` when the same outcome is already stored for that hand-off. Otherwise: `contact_update.properties` = exactly `handoff_outcome`, `handoff_outcome_reason`, `handoff_outcome_at`, `handoff_status: "closed"` (plus `handoff_queue: "agency"` for `wrong_person`); the open rep task whose `handoffRecord().handoff_id` matches is completed (`hs_task_status: "COMPLETED"`) and gets the `Outcome:` line (an already completed task only gets the line); `wrong_person` adds one `[agency] Referral:` task (due `now` + 48 h, body with the hand-off lines, the reason and the reply text from the rep task) unless a referral task with that hand-off id exists.
  - Decision workflow: `Key ok?` true now goes to `Hand-off outcome?` (IF: the body has `handoff_id` or `outcome`); false -> the existing `Check decision` (inbound path unchanged); true -> `Check outcome` -> `Outcome valid?` [false -> `Respond 400 outcome`] -> `Read hand-off contact` (GET by id or email, `associations=tasks`, never-error) -> `Read hand-off tasks` -> `Decide outcome` (Code: `handoff_code("handoff_outcome_glue.js")`) -> `Write outcome?` [false -> `Respond outcome` with code `$json.status`] -> `Outcome task updates?` -> `Complete hand-off tasks` -> `Referral?` -> `Create referral task` -> `Update hand-off contact` (last) -> `Build outcome response` -> `Respond outcome recorded`. A `dry_run` returns `stored` and writes nothing.
  - `handoff_outcome_glue.js` read checks, the same wording as `handoff_glue.js` (Task 6): `Read hand-off contact` must answer 200 or 404, else throw; `Read hand-off tasks` is looked at (200/207, else throw) only when the contact exists and has task associations, otherwise `tasks = []` without reading the node's status. Output: `{ ...plan, dry_run, write: plan.status === 200 && plan.changed && !dry_run, contact_id, stored: { contact, tasks } | null }`.

- [ ] **Step 1: Write the failing tests**

```js
test("an outcome needs a hand-off id, a known code, and a reason for all but worked and meeting_booked", () => {
  assert.equal(validateOutcome({ email: "a@x.example.com", handoff_id: "kl-r-0001", outcome: "worked" }).ok, true);
  assert.equal(validateOutcome({ email: "a@x.example.com", handoff_id: "kl-r-0001", outcome: "meeting_booked" }).ok, true);
  for (const o of ["not_a_fit", "wrong_person", "already_in_pipeline", "no_response_from_prospect"]) {
    assert.deepEqual(validateOutcome({ email: "a@x.example.com", handoff_id: "kl-r-0001", outcome: o }).errors, [`reason required for ${o}`]);
    assert.equal(validateOutcome({ email: "a@x.example.com", handoff_id: "kl-r-0001", outcome: o, reason: "x" }).ok, true);
  }
  assert.deepEqual(validateOutcome({ email: "a@x.example.com", outcome: "accept" }).errors, ["handoff_id required", "outcome must be one of worked, meeting_booked, not_a_fit, wrong_person, already_in_pipeline, no_response_from_prospect"]);
});
test("an outcome closes the hand-off, completes its task, and touches no inbound decision field", () => {
  const { c, tasks } = openHandoff({ rep_decision: "accept", decision_queue: "midmarket_ae", routed_to: "midmarket_ae" });
  const p = planOutcome({ input: validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "meeting_booked" }), contact: c, tasks, now: NOW });
  assert.deepEqual(p.contact_update.properties, { handoff_outcome: "meeting_booked", handoff_outcome_reason: "", handoff_outcome_at: new Date(NOW).toISOString(), handoff_status: "closed" });
  assert.equal(p.task_updates.length, 1); assert.equal(p.task_updates[0].properties.hs_task_status, "COMPLETED");
  assert.match(p.task_updates[0].properties.hs_task_body, /\nOutcome: meeting_booked /); assert.equal(p.new_task, null);
});
test("the other direction: an inbound accept on a contact with an open hand-off leaves the hand-off task and every handoff_ field alone", () => {
  const { c, tasks } = openHandoff({ routed_to: "midmarket_ae", last_submission_id: "abc", lead_score: "82" });
  const d = decisionPlan({ input: decisionValidate({ email: c.properties.email, decision: "accept" }), contact: c, deals: [], tasks: [ftTask("midmarket_ae", "70"), ...tasks], now: NOW });
  assert.equal(d.status, 200);
  assert.deepEqual(d.task_updates.map((t) => t.id), ["70"], "only the inbound first-touch task is completed");
  assert.equal(Object.keys(d.contact_update.properties).some((k) => k.startsWith("handoff_") || k.startsWith("agency_")), false);
});
test("wrong_person goes back to the agency as a referral carrying the reply text, once", () => {
  const { c, tasks } = openHandoff();
  const input = validateOutcome({ email: c.properties.email, handoff_id: "kl-r-0001", outcome: "wrong_person", reason: "ask for the COO" });
  const p = planOutcome({ input, contact: c, tasks, now: NOW });
  assert.match(p.new_task.hs_task_subject, HANDOFF.subjects.referral);
  assert.ok(p.new_task.hs_task_body.includes("ask for the COO") && p.new_task.hs_task_body.includes(REPLY_TEXT));
  assert.equal(p.contact_update.properties.handoff_queue, "agency");
  const after = applyOutcome({ c, tasks }, p);
  const again = planOutcome({ input, contact: after.c, tasks: after.tasks, now: NOW + 60000 });
  assert.deepEqual([again.status, again.changed, again.new_task, again.task_updates.length], [200, false, null, 0]);
});
test("an outcome for a hand-off that is not the contact's current one is refused; an unknown contact is 404", () => {
  const { c, tasks } = openHandoff();
  assert.equal(planOutcome({ input: validateOutcome({ email: c.properties.email, handoff_id: "kl-r-9999", outcome: "worked" }), contact: c, tasks, now: NOW }).status, 409);
  assert.equal(planOutcome({ input: validateOutcome({ email: "x@y.example.com", handoff_id: "kl-r-0001", outcome: "worked" }), contact: null, now: NOW }).status, 404);
});
test("outcome codes never collide with reject reasons, and the decision workflow holds both branches", () => {
  assert.deepEqual(Object.keys(HANDOFF.outcomes).filter((o) => o in DECISION.reasons), []);
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "decision-workflow.json"), "utf8"));
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  assert.deepEqual(next("Key ok?"), ["Hand-off outcome?"]);
  assert.deepEqual(next("Hand-off outcome?", 1), ["Check decision"], "the inbound path is untouched");
  assert.equal(w.nodes.find((n) => n.name === "Decide outcome").parameters.jsCode, pureHandoff() + "\n" + glueText("handoff_outcome_glue.js"));
  assert.deepEqual(next("Update hand-off contact"), ["Build outcome response"]);
  onlyHubSpot("decision-workflow.json", ["Read hand-off contact", "Read hand-off tasks", "Complete hand-off tasks", "Create referral task", "Update hand-off contact"]);
});
```

(`openHandoff(extra)` builds a contact with `handoff_id: "kl-r-0001"`, `handoff_status: "open"` and its rep task from `planReply`; `applyOutcome` applies a plan; `decisionPlan` / `decisionValidate` are `plan` / `validate` from `decision.js`; `ftTask(queue, id)` builds an open, overdue inbound `[queue] First touch: A` task with that id, also used in Task 9. The live side of the inbound-accept test is not run on a hand-off contact: a real accept would complete Maya's first-touch task and move the watchdog counts of Task 12; `RULES.md` says "unit-tested, not run live".)

- [ ] **Step 2: Run** `node --test handoff.test.js`. Expected: 6 new tests FAIL.
- [ ] **Step 3: Implement** `validateOutcome`, `planOutcome`, `handoff_outcome_glue.js`, the `decision_nodes()` branch; `python3 deploy.py --export`.
- [ ] **Step 4: Run** `npm test && git status --short -- '*workflow.json'`. Expected: 0 fail (the 18 `decision.test.js` tests and both key tests included); only `decision-workflow.json` changed.
- [ ] **Step 5: Commit** `handoff.js handoff.test.js handoff_outcome_glue.js deploy.py decision-workflow.json`, message `handoff: rep outcomes as their own branch of the decision webhook`.

### Task 9: Watchdog: escalate a late hand-off once, record the first answer

**Files:**
- Create: `handoff_sla_glue.js`
- Modify: `handoff.js`, `handoff.test.js`, `deploy.py` (`watchdog_nodes` :1011-1183, `WATCH_SUMMARY_JS` :999)
- Regenerate: `sla-workflow.json`

**Interfaces:**
- Consumes: `handoffRecord`, `HANDOFF.subjects`, markers; node outputs `Run settings`, `Read tasks`, `Contacts of tasks`, `Read contacts` (unchanged names).
- Produces:
  - `watchHandoffs({ tasks = [], contactOf = {}, contacts = {}, now }) -> { overdue_ids, escalated_ids, already_escalated_ids, answered_ids, unreadable_ids, answer_records: [{ taskId, contactId, handoffId, minutes, completedAt }], task_creates: [{ contact_id, properties }], task_updates: [{ id, properties }], contact_updates: [{ id, properties: { minutes_to_first_answer } }] }`. Only tasks matching `HANDOFF.subjects.handoff` are looked at. Overdue = not completed and due `<` now. Escalation (once, by `escalatedMarker`): priority `HANDOFF.escalatedPriority` (`HIGH`, a raise from the MEDIUM or LOW every hand-off starts at), the marker line naming the old priority, and one manager task (`[sales_manager] Escalated hand-off: ...`, due `now` + 4 h, HIGH, body = the hand-off lines plus `Rep queue: <q>` and `Late: N min`). First answer (once, by `measuredMarker`): minutes = round((completion - `Received:`) / 60000), never below 0; the task gets the marker line; the contact gets `minutes_to_first_answer` only when the task's hand-off id equals `contacts[contactId].properties.handoff_id`. A task with no readable `Hand-off id:` or `Received:` line goes to `unreadable_ids` and gets no write.
  - `handoffSummaryLine(p, run) -> string`: `Hand-off watchdog <now_iso>[ (test clock)]: N overdue hand-offs, N escalated now (N manager tasks), N already escalated; N answered, N first answers recorded[ (median N min)]; N unreadable.`
  - Watchdog workflow: `Read contacts` also reads `handoff_id` and `minutes_to_first_answer`; after the existing chain (`Contact updates?` false and `Update contacts`) comes `Plan hand-offs` (Code: `handoff_code("handoff_sla_glue.js")`) -> `Manager tasks?` -> `Create manager tasks` (tasks batch create, association type 204 to `contact_id`) -> `Hand-off task updates?` -> `Update hand-off tasks` -> `Hand-off contact updates?` -> `Update hand-off contacts` -> `Summary`. The manager task is created before the source task gets its marker (a failed run repeats an escalation rather than losing one). `Summary` keeps every existing key and adds `handoff: <Plan hand-offs output>`; in `read` mode the glue returns `{ mode: "read", readback: [...], task_creates: [], task_updates: [], contact_updates: [] }`.
  - `sla.js`, `sla_glue.js` and the `Plan` and `Run settings` nodes do not change.

- [ ] **Step 1: Write the failing tests**

```js
test("an overdue hand-off is escalated once: priority raised to HIGH, one line, one task for the sales manager", () => {
  const t = hoTask("smb_ae", "41", { received: NOW - 5 * H, dueHours: 4 });
  assert.equal(t.properties.hs_task_priority, "MEDIUM");
  const p = watchHandoffs({ tasks: [t], contactOf: { 41: "7" }, contacts: { 7: contact({ handoff_id: "kl-r-0041" }) }, now: NOW });
  assert.deepEqual([p.overdue_ids, p.escalated_ids], [["41"], ["41"]]);
  assert.equal(p.task_updates[0].properties.hs_task_priority, "HIGH");
  assert.match(p.task_updates[0].properties.hs_task_body, /\nHand-off late: escalated .* 60 min late; priority was MEDIUM\)\.$/);
  const low = watchHandoffs({ tasks: [hoTask("sdr", "42", { received: NOW - 25 * H, dueHours: 24, priority: "LOW" })], contactOf: { 42: "7" }, contacts: {}, now: NOW });
  assert.equal(low.task_updates[0].properties.hs_task_priority, "HIGH");
  assert.match(low.task_updates[0].properties.hs_task_body, /60 min late; priority was LOW\)\.$/, "a late neutral hand-off is raised from LOW");
  assert.equal(p.task_creates.length, 1); assert.equal(p.task_creates[0].contact_id, "7");
  assert.match(p.task_creates[0].properties.hs_task_subject, /^\[sales_manager\] Escalated hand-off: /);
  assert.equal(p.task_creates[0].properties.hs_timestamp, new Date(NOW + 4 * H).toISOString());
  const t2 = { ...t, properties: { ...t.properties, ...p.task_updates[0].properties } };
  const again = watchHandoffs({ tasks: [t2], contactOf: { 41: "7" }, contacts: {}, now: NOW + H });
  assert.deepEqual([again.escalated_ids, again.already_escalated_ids, again.task_creates, again.task_updates], [[], ["41"], [], []]);
});
test("due exactly now is not late; neutral has 24 h", () => {
  assert.deepEqual(watchHandoffs({ tasks: [hoTask("sdr", "1", { received: NOW - 4 * H, dueHours: 4 })], now: NOW }).overdue_ids, []);
  assert.deepEqual(watchHandoffs({ tasks: [hoTask("sdr", "2", { received: NOW - 5 * H, dueHours: 24 })], now: NOW }).overdue_ids, []);
});
test("first answer = received to task completed, recorded once on the task and on the contact", () => {
  const t = hoTask("enterprise_ae", "51", { received: NOW - 90 * 60000, dueHours: 4, completedAt: NOW - 30 * 60000 });
  const p = watchHandoffs({ tasks: [t], contactOf: { 51: "8" }, contacts: { 8: contact({ handoff_id: "kl-r-0051" }) }, now: NOW });
  assert.deepEqual(p.answer_records.map((r) => [r.taskId, r.minutes]), [["51", 60]]);
  assert.deepEqual(p.contact_updates, [{ id: "8", properties: { minutes_to_first_answer: "60" } }]);
  assert.match(p.task_updates[0].properties.hs_task_body, /\nFirst answer: 60 min /);
  const older = watchHandoffs({ tasks: [t], contactOf: { 51: "8" }, contacts: { 8: contact({ handoff_id: "kl-r-0099" }) }, now: NOW });
  assert.deepEqual([older.answer_records.length, older.contact_updates], [1, []], "an older hand-off is measured on its task but does not overwrite the contact");
});
test("inbound first-touch tasks, manager tasks, referral tasks and a rep's own tasks are left alone; an edited task is listed, not escalated", () => {
  const others = [ftTask("sdr", "60"), { id: "61", properties: { hs_task_subject: "[sales_manager] Escalated hand-off: A", hs_task_status: "NOT_STARTED", hs_timestamp: new Date(NOW - 9 * H).toISOString(), hs_task_body: "" } },
    { id: "62", properties: { hs_task_subject: "[agency] Referral: A", hs_task_status: "NOT_STARTED", hs_timestamp: new Date(NOW - 9 * H).toISOString(), hs_task_body: "" } },
    { id: "63", properties: { hs_task_subject: "Call the plumber", hs_task_status: "NOT_STARTED", hs_timestamp: new Date(NOW - 9 * H).toISOString() } }];
  const edited = hoTask("sdr", "64", { received: NOW - 9 * H, dueHours: 4, body: "rewritten by the rep" });
  const p = watchHandoffs({ tasks: [...others, edited], now: NOW });
  assert.deepEqual([p.overdue_ids, p.task_updates, p.task_creates, p.unreadable_ids], [[], [], [], ["64"]]);
  assert.deepEqual(slaPlan({ tasks: [hoTask("sdr", "65", { received: NOW - 9 * H, dueHours: 4 })], contactOf: {}, now: NOW }).overdue_ids, [], "sla.js ignores hand-off tasks");
});
test("the watchdog workflow runs the hand-off plan after the inbound one and keeps its schedule node", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "sla-workflow.json"), "utf8"));
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  assert.equal(w.nodes.find((n) => n.name === "Plan hand-offs").parameters.jsCode, pureHandoff() + "\n" + glueText("handoff_sla_glue.js"));
  assert.deepEqual([next("Update contacts"), next("Contact updates?", 1)], [["Plan hand-offs"], ["Plan hand-offs"]]);
  assert.deepEqual(next("Create manager tasks"), ["Hand-off task updates?"], "manager task first, marker second");
  assert.ok(w.nodes.some((n) => n.type.includes("scheduleTrigger")));
  onlyHubSpot("sla-workflow.json", ["Create manager tasks", "Update hand-off tasks", "Update hand-off contacts"]);
});
```

(`hoTask(queue, id, { received, dueHours, completedAt, body, priority = "MEDIUM" })` builds the rep task with `Hand-off id: kl-r-00<id>`; `ftTask(queue, id)` is the helper from Task 8; `H = 3600e3`; `slaPlan` is `require("./sla.js").plan`.)

- [ ] **Step 2: Run** `node --test handoff.test.js`. Expected: 5 new tests FAIL.
- [ ] **Step 3: Implement** `watchHandoffs`, `handoffSummaryLine`, `handoff_sla_glue.js`, the `watchdog_nodes()` additions and the `WATCH_SUMMARY_JS` line; `python3 deploy.py --export`.
- [ ] **Step 4: Run** `npm test && git status --short -- '*workflow.json'`. Expected: 0 fail (the 10 `sla.test.js` tests included: `Plan` and `Run settings` are byte-identical); only `sla-workflow.json` changed.
- [ ] **Step 5: Commit** `handoff.js handoff.test.js handoff_sla_glue.js deploy.py sla-workflow.json`, message `handoff: watchdog escalates a late hand-off once and records minutes to first answer`.

### Task 10: Report: the outbound section and the comparison line

**Files:**
- Create: `handoff_report_glue.js`
- Modify: `handoff.js`, `handoff.test.js`, `deploy.py` (`funnel_nodes` :1894-2074), `funnel_live.js:20` (`READ_NODES`)
- Regenerate: `funnel-workflow.json`

**Interfaces:**
- Produces:
  - `outboundReport({ contacts = [], tasks = [], contactTasks = {}, now, since }) -> { window: { since, now }, scope: { read, counted, excluded_non_demo, not_stored: ["out_of_office"] }, campaigns: [C], totals: C }` where `C = { campaign, replies: { positive, info_request, neutral, wrong_person, negative, unsubscribe }, replies_total, handoffs, answered, answered_in_time, answered_late, open_overdue, pending, in_time_rate: number|null, median_minutes_to_first_answer: number|null, outcomes: { worked, meeting_booked, not_a_fit, wrong_person, already_in_pipeline, no_response_from_prospect }, answered_no_outcome, referrals }`. Counted contacts: `handoff_source === "agency"` and `isDemoReplyEmail(email)` (an `example.com` address, or the `not.a.real.lead.*@gmail.com` pattern: R12 is counted); an agency contact that fails it is left out and counted in `scope.excluded_non_demo`. This code check is the only demo guard of the outbound section (the search below has no email filter). Replies: `agency_reply_log` lines with `since <= received <= now`. Hand-offs: rep tasks whose `Received:` is in the window; answered = completed; in time = completion `<=` due; `median_minutes_to_first_answer` = the median over the answered hand-off tasks in the window of round((`hs_task_completion_date` - `Received:`) / 60000), the mean of the middle two for an even count, null when none are answered (computed from the tasks, never from the contact field or the `First answer:` marker, so it does not depend on a watchdog run); `open_overdue` = open and due `<` now; `in_time_rate` = in time / (in time + late + open overdue); outcome = the task's `Outcome:` line; `answered_no_outcome` = completed with none; referrals = `[agency] Referral:` tasks whose `Received:` is in the window, by their `Campaign:` line. Campaigns sorted by `replies_total` descending, then name; `totals.campaign === "all"`.
  - `comparisonLine(inbound, outbound) -> string`: `Inbound vs outbound, same window: inbound <lead> leads, <mql> MQL, first touch inside the SLA <pct> (median <m> min); outbound <replies_total> replies, <handoffs> hand-offs, first answer inside the deadline <pct> (median <m> min).` (`inbound` is the `funnel.js` `build()` result: `<lead>` / `<mql>` = `inbound.stages.counts.lead` / `.mql`, the inbound rate and median = `inbound.sla.overall.hit_rate` / `.median_minutes`; the outbound rate and median = `outbound.totals.in_time_rate` / `.median_minutes_to_first_answer`; rates as whole percents; `n/a` for a null rate or median).
  - `outboundMarkdown(o, comparison = "") -> string`: starts `## Outbound replies handed over`, the synthetic-data line, one table row per campaign plus `all` (columns Campaign, Replies, Positive, Info request, Neutral, Wrong person, Negative, Unsubscribe, Hand-offs, Answered in time, Median min to first answer, Referrals), an outcomes table, the sentence `out_of_office replies are ignored at the door and not stored, so they are not counted.`, then the comparison line.
  - `outboundSummaryLine(o) -> string` (one line, starts `Outbound `).
  - Funnel workflow: `Report` now feeds `Find outbound contacts` (contacts search with the single filter `handoff_source` EQ `agency`, limit 100, never-error; no email filter: the inbound search's `*example.com` token would drop R12's gmail contact, and `outboundReport` does the demo check in code) -> `Outbound ids` -> `Any outbound?` [false -> `Outbound section`] -> `Read outbound contacts` (batch read `email`, `handoff_source`, `agency_reply_log`, `handoff_id`, `handoff_status`, `handoff_campaign`, `handoff_outcome`, `minutes_to_first_answer`) -> `Outbound task links` (v4 contacts->tasks batch read) -> `Read outbound tasks` (tasks batch read, first 100 ids) -> `Outbound section` (Code: `handoff_code("handoff_report_glue.js")`; returns `{ ...$('Report').first().json, outbound, outbound_summary, comparison, markdown: <inbound markdown> + "\n\n" + outboundMarkdown(...) }`; `summary` and every inbound key unchanged; `outbound.scope.truncated` true when the search total is above 100). All new HTTP nodes are searches or batch reads.
  - `funnel_live.js` `READ_NODES` gains `"Find outbound contacts"`, `"Read outbound contacts"`, `"Outbound task links"`, `"Read outbound tasks"`.

- [ ] **Step 1: Write the failing tests**

```js
test("the outbound section of the seeded set equals a recount by hand", () => {
  // state after the offline replay, then: R01 meeting_booked, R02 worked, R03 not_a_fit, R09 wrong_person, R05 already_in_pipeline,
  // R13 no_response_from_prospect (each completed 1 min after NOW by its outcome), R08 completed 1 min after NOW with no outcome, everything else open; clock NOW + 5 h
  const w = seededWorld({ clockHours: 5 });
  assert.ok(w.contacts.some((c) => c.properties.email === "not.a.real.lead.r12@gmail.com" && c.properties.handoff_source === "agency"), "R12's gmail contact is in the world");
  const o = outboundReport(w);
  assert.deepEqual([o.scope.counted, o.scope.excluded_non_demo], [19, 0], "15 new contacts + the 4 inbound contacts that got a reply (R05, R07, R14, R17)");
  const t = o.totals;
  assert.deepEqual(t.replies, { positive: 8, info_request: 4, neutral: 3, wrong_person: 2, negative: 2, unsubscribe: 2 });
  assert.equal(t.replies_total, 21, "24 posted: 2 out_of_office not stored, 1 duplicate");
  assert.equal(t.handoffs, 14); assert.equal(t.answered, 7);
  assert.deepEqual([t.answered_in_time, t.answered_late, t.open_overdue, t.pending], [6, 1, 5, 2]);
  assert.equal(t.in_time_rate, 6 / 12);
  assert.deepEqual(t.outcomes, { worked: 1, meeting_booked: 1, not_a_fit: 1, wrong_person: 1, already_in_pipeline: 1, no_response_from_prospect: 1 });
  assert.equal(t.answered_no_outcome, 1); assert.equal(t.referrals, 3, "R16, R17 and R09's outcome");
  assert.equal(t.median_minutes_to_first_answer, 21, "answer minutes 16, 21, 21, 21, 31, 46, 301 (R05, R01, R09, R13, R02, R03, R08)");
  assert.equal(o.campaigns.reduce((s, c) => s + c.handoffs, 0), 14);
  assert.deepEqual(o.campaigns.map((c) => c.campaign), ["logistics-ops-q4", "revops-leaders", "founder-led-sales"], "8, 8 and 5 replies; a tie is broken by name");
  // one whole campaign row by hand: R01-R08 (R24 is R01's duplicate)
  assert.deepEqual(o.campaigns[0], { campaign: "logistics-ops-q4",
    replies: { positive: 8, info_request: 0, neutral: 0, wrong_person: 0, negative: 0, unsubscribe: 0 }, replies_total: 8, handoffs: 8,
    answered: 5, answered_in_time: 4, answered_late: 1, open_overdue: 3, pending: 0, in_time_rate: 4 / 8, median_minutes_to_first_answer: 31,
    outcomes: { worked: 1, meeting_booked: 1, not_a_fit: 1, wrong_person: 0, already_in_pipeline: 1, no_response_from_prospect: 0 }, answered_no_outcome: 1, referrals: 0 });
  const rev = o.campaigns[1];   // R09-R12, R16-R19: R10 is a second reply (no hand-off), R12 is the gmail hand-off
  assert.deepEqual([rev.replies.info_request, rev.replies.wrong_person, rev.replies.negative, rev.replies_total, rev.handoffs, rev.referrals, rev.open_overdue, rev.median_minutes_to_first_answer], [4, 2, 2, 8, 3, 3, 2, 21]);
  assert.deepEqual([o.campaigns[2].replies.neutral, o.campaigns[2].replies.unsubscribe, o.campaigns[2].handoffs, o.campaigns[2].pending], [3, 2, 3, 2]);
});
test("a second build of the same world is identical; a contact with both histories is in both sections and an outbound-only contact is in one", () => {
  const w = seededWorld({ clockHours: 5 });
  assert.deepEqual(outboundReport(w), outboundReport(w));
  const maya = (c) => c.properties.email === "maya@northwind-freight.example.com";
  // outbound side: Maya's hand-off (R05) is counted; without her contact it is gone
  assert.equal(outboundReport({ ...w, contacts: w.contacts.filter((c) => !maya(c)) }).totals.handoffs, outboundReport(w).totals.handoffs - 1);
  // inbound side: the inbound search is "last_submission_id is set" (deploy.py FUNNEL_FILTERS); the hand-off added nobody to it
  const inboundSeen = w.contacts.filter((c) => c.properties.last_submission_id);
  const before = Object.values(inboundState(readCsv(path.join(__dirname, "leads.csv"))).contacts);
  assert.ok(inboundSeen.some(maya));
  assert.deepEqual(inboundSeen.map((c) => c.properties.email).sort(), before.map((c) => c.properties.email).sort());
  assert.equal(w.contacts.length - inboundSeen.length, 15, "the 15 outbound-only contacts");
  const funnel = (contacts) => build({ contacts, deals: [], tasks: [], contactDeals: {}, contactTasks: {}, now: w.now, since: w.since }).stages.counts.lead;
  assert.equal(funnel(inboundSeen), funnel(before), "the inbound funnel counts the same leads with the hand-off data present");
  assert.ok(funnel(inboundSeen) > 0);
});
test("non-demo and non-agency contacts are left out; replies outside the window are not counted", () => {
  const w = seededWorld({ clockHours: 5 });
  const planted = { id: "999", properties: { email: "someone@real-company.com", handoff_source: "agency", agency_reply_log: `x|${new Date(NOW).toISOString()}|c|positive` } };
  const o = outboundReport({ ...w, contacts: [...w.contacts, planted] });
  assert.equal(o.scope.excluded_non_demo, 1); assert.equal(o.totals.replies_total, 21);
  assert.equal(outboundReport({ ...w, since: w.now + 1 }).totals.replies_total, 0);
});
test("the comparison line and the markdown name both sides and say what is not counted", () => {
  const o = outboundReport(seededWorld({ clockHours: 5 }));
  const line = comparisonLine(build(inboundInput()), o);
  assert.match(line, /^Inbound vs outbound, same window: inbound \d+ leads, \d+ MQL, .*; outbound 21 replies, 14 hand-offs, first answer inside the deadline 50% /);
  const md = outboundMarkdown(o, line);
  assert.match(md, /^## Outbound replies handed over/); assert.match(md, /\| all \| 21 \|/); assert.match(md, /out_of_office replies are ignored/); assert.ok(md.endsWith(line));
});
test("the funnel workflow adds the outbound section after Report with reads only", () => {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "funnel-workflow.json"), "utf8"));
  const next = (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);
  assert.deepEqual(next("Report"), ["Find outbound contacts"]);
  assert.equal(w.nodes.find((n) => n.name === "Outbound section").parameters.jsCode, pureHandoff() + "\n" + glueText("handoff_report_glue.js"));
  const live = fs.readFileSync(path.join(__dirname, "funnel_live.js"), "utf8");
  for (const n of ["Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks"]) assert.ok(live.includes(`"${n}"`), `${n} must be in funnel_live.js READ_NODES`);
  const find = w.nodes.find((n) => n.name === "Find outbound contacts");
  assert.equal(JSON.stringify(find.parameters).includes("example.com"), false, "no email filter: it would drop R12's gmail contact; outboundReport does the demo check");
  assert.match(JSON.stringify(find.parameters), /handoff_source/);
  onlyHubSpot("funnel-workflow.json", ["Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks"]);
  for (const n of ["Find outbound contacts", "Read outbound contacts", "Outbound task links", "Read outbound tasks"]) assert.equal(w.nodes.find((x) => x.name === n).parameters.method, "POST", `${n}: a search or batch read`);
});
```

Helpers for these tests:
- `seededWorld({ clockHours })` runs `replayReplies` on `inboundState`, turns the whole state (every inbound contact, replied to or not, plus the 15 new ones) into `{ contacts, tasks, contactTasks, now, since }`, applies the 6 outcomes with `planOutcome` at `NOW + 1 min` and completes R08's task at `NOW + 1 min` (`hs_task_status: "COMPLETED"`, `hs_task_completion_date`), sets `now = NOW + clockHours h`, `since = NOW - 7 d`.
- `inboundInput()` returns `{ contacts: [two contacts with an email on example.com, `routed_to: "sdr"` and a `last_submission_id`], deals: [], tasks: [], contactDeals: {}, contactTasks: {}, now: NOW + 5 * H, since: NOW - 7 * 24 * H }`, the input `funnel.js` `build()` takes (`funnel.js:233`).
- `build` comes from `funnel.js`; `inboundState`, `readCsv` as in Task 4.

Hand count behind the numbers: open after the outcomes = 14 - 7 = 7; of those the 4 h ones are R04, R06, R07, R11, R12 (overdue at +5 h) and the 24 h ones R14, R15 (pending); R08 was 300 min old when it landed, so it is late. Answer minutes = age + 1: R05 16, R01 21, R09 21, R13 21, R02 31, R03 46, R08 301. If the numbers disagree with the CSV as written, recount by hand before changing either.

- [ ] **Step 2: Run** `node --test handoff.test.js`. Expected: 5 new tests FAIL.
- [ ] **Step 3: Implement** the four functions, `handoff_report_glue.js`, the `funnel_nodes()` additions and the `READ_NODES` edit; `python3 deploy.py --export`.
- [ ] **Step 4: Run** `npm test && git status --short -- '*workflow.json'`. Expected: 0 fail (the 14 `funnel.test.js` tests included: `Report` is byte-identical and every node on the report path is a read); only `funnel-workflow.json` changed.
- [ ] **Step 5: Commit** `handoff.js handoff.test.js handoff_report_glue.js deploy.py funnel_live.js funnel-workflow.json`, message `handoff: outbound section and inbound-vs-outbound line in the funnel report`.

### Task 11: The rest of the live script, the SQL recount, and the rules in plain words

**Files:**
- Create: `handoff_recount.sql`, `HANDOFF-NOTES.md`
- Modify: `handoff_live.js` (add `outcomes` and `check`), `RULES.md` (new section after "Funnel report"), `DECISION-NOTES.md`, `SLA-NOTES.md`, `FUNNEL-NOTES.md` (one line each: what the hand-off added)

**Interfaces:**
- Produces:
  - `node handoff_live.js outcomes`: reads the newest `handoff-live-*.json`; posts to `/webhook/inbound-rep-decision` (with `x-demo-key`) the 6 outcomes of Task 10's scenario (R01 `meeting_booked`, R02 `worked`, R03 `not_a_fit`, R09 `wrong_person`, R05 `already_in_pipeline`, R13 `no_response_from_prospect`, each with `email` + `handoff_id`), then bad ones (unknown outcome 400, missing reason 400, wrong `handoff_id` 409, unknown contact 404, no key 401; all five with `dry_run: true` on R04's email, the unknown contact on `nobody@not-a-demo.invalid`), then all 6 again (each `changed: false`), then a plain inbound `accept` for L03 as a dry run (expect 200 and the inbound shape, proving the old path answers). Prints the four manual-run bodies: `complete = { complete_task_ids: [R08's task] }`, `w1 = w2 = { now: <run time + 5 h> }`, `read = { read_task_ids: [the 14 rep tasks] }`, `r1 = r2 = { now: <same clock> }`; saves them in the JSON.
  - `node handoff_live.js check complete=<id> w1=<id> w2=<id> read=<id> r1=<id> r2=<id>`: reads those executions from `/api/v1/executions/<id>?includeData=true`, recounts through `handoff_recount.sql` with `node:sqlite`, prints PASS/FAIL, appends to the JSON. Checks:
    - Outcomes: 6 stored, 6 tasks completed by them, 1 referral task from R09, resends changed nothing, the 5 bad requests got their codes; `rep_decision`, `decision_queue`, `routed_to` of R05 unchanged by its outcome.
    - Watchdog: w1 escalated exactly the 5 open 4-hour hand-offs (R04, R06, R07, R11, R12) and created 5 manager tasks; the read-back shows those 5 at priority HIGH with one marker ending `priority was MEDIUM).`, and R14, R15 still LOW with no marker; w2 escalated 0 and created 0; 7 first answers recorded and each `minutes_to_first_answer` = completed − received; the inbound part of both watchdog summaries still starts `SLA watchdog `.
    - `non-demo hand-off tasks touched: none`: every task id in w1's and w2's hand-off `escalated_ids`, `answer_records` and `task_updates` is one of the 14 rep task ids in `handoff-live-*.json`. Printed as the inbound script prints its info line (`watchdog_live.js:103,116`), but here a non-empty list is a FAIL.
    - Report: r1's `outbound.totals` and every campaign row equal the SQL recount, `median_minutes_to_first_answer` included; R12's hand-off is in r1's `revops-leaders` row (3 hand-offs there) and `outbound.scope` is `counted: 19, excluded_non_demo: 0`; r1 = r2 for the outbound section and the inbound keys; r1 and r2 made 0 writes.
    - Funnel guard: the contact ids of R05, R07, R14 and R17 are in r1's inbound `rows` (both sections count them); none of the 15 outbound-only contact ids is (the hand-off run added 0 leads to the inbound funnel); none of the 15 has a `last_submission_id` in the Task 7 read-back.
    - Both the watchdog and the funnel workflow are inactive.
  - `handoff_recount.sql`: `-- name:` blocks `setup`, `replies`, `handoffs`, `outcomes`, `referrals`, `totals` over a table `truth(id, reply_id, campaign, label, stored, handoff, queue, due_min, received_min, completed_min, outcome, referral)` that the script fills from `handoff-replies.csv` and its own scenario (not from `handoff.js`), plus `settings(now_min, since_min)`. `handoffs` and `totals` each return `median_minutes` (per campaign and overall: the middle value of `completed_min - received_min` over answered hand-offs by `ROW_NUMBER()` / `COUNT()`, the mean of the middle two for an even count, NULL for none). It restates the counting rules in SQL on purpose.
  - `recount({ clockHours }) -> { replies_total, handoffs, answered_in_time, answered_late, open_overdue, pending, referrals, answered_no_outcome, median_minutes, campaigns: [{ campaign, replies_total, handoffs, median_minutes, referrals }] }`, exported from `handoff_live.js` (offline: fills `truth` and runs the SQL; no `.env`).
  - `RULES.md` section "Outbound reply hand-off (feature 9, <date>)": the label table (with, for `out_of_office`: "the log is the n8n execution of the webhook, which holds the reply id and label, for as long as n8n keeps executions; nothing is kept in HubSpot"), owner order, answer times and starting priorities, duplicates, resumed runs and second replies, the two-layer demo guard, inbound meets outbound, outcomes, watchdog, report definitions (the median's formula as in Task 10), test paths, and a "Not covered" paragraph: no business hours; an `sdr`-owned hand-off contact who later fills a form is re-routed by the inbound rules, as an inbound `sdr` contact is today (the inbound router keeps only AE owners), so "first owner wins" holds for AE owners and company owners only; an inbound accept or reject on a contact with an open hand-off leaves the hand-off alone, which is unit-tested and not run live; one open hand-off per contact; a contact's fields hold only its latest hand-off; `out_of_office` is not stored; two first replies from one new company seconds apart can make two companies (HubSpot search lag, same as inbound; hygiene merges them); a rep who rewrites a task body takes it out of the watchdog (listed as unreadable); a failed watchdog run can create a second manager task; the watchdog reads 50 open and 50 completed tasks per run, shared with inbound; an inbound accept/reject can still be sent for an outbound-only contact in a rep queue.
  - `HANDOFF-NOTES.md`: the 5-line note in the style of the other `*-NOTES.md` files (how it works, what breaks, how I'd know, how tested); the "how tested" line states the unit-test count from `node --test handoff.test.js` and leaves live results to Task 14.

- [ ] **Step 1:** Extend `handoff_live.js`; write `handoff_recount.sql`. Add to `handoff.test.js`:

```js
test("the SQL recount of the seeded scenario equals the report (two independent counts)", () => {
  const { recount } = require("./handoff_live.js");           // exported for this test; main runs only under require.main === module
  const sql = recount({ clockHours: 5 });
  const o = outboundReport(seededWorld({ clockHours: 5 })); const t = o.totals;
  assert.deepEqual([sql.replies_total, sql.handoffs, sql.answered_in_time, sql.answered_late, sql.open_overdue, sql.pending, sql.referrals, sql.answered_no_outcome, sql.median_minutes],
    [t.replies_total, t.handoffs, t.answered_in_time, t.answered_late, t.open_overdue, t.pending, t.referrals, t.answered_no_outcome, t.median_minutes_to_first_answer]);
  const row = (c) => [c.campaign, c.replies_total, c.handoffs, c.median_minutes ?? c.median_minutes_to_first_answer, c.referrals];
  assert.deepEqual(sql.campaigns.map(row).sort(), o.campaigns.map(row).sort(), "every campaign row, not only the totals");
});
```

- [ ] **Step 2: Run** `node --test handoff.test.js`. Expected: FAIL (`recount` not exported), then PASS after step 1's code is complete. `handoff_live.js` must not read `.env` at require time.
- [ ] **Step 3:** Write the `RULES.md` section, `HANDOFF-NOTES.md` and the three one-line notes.
- [ ] **Step 4: Run** `npm test && node handoff_live.js plan`. Expected: 0 fail; the plan prints, no network.
- [ ] **Step 5: Commit** `handoff_live.js handoff_recount.sql handoff.test.js RULES.md HANDOFF-NOTES.md DECISION-NOTES.md SLA-NOTES.md FUNNEL-NOTES.md`, message `handoff: outcome and watchdog live checks, SQL recount, rules in plain words`.

### Task 12: LIVE B: outcomes, watchdog and report on the test portal

**LIVE: needs Manveen's go.**

**Files:**
- Modify: `handoff-live-<date>.json` (appended by the script), any re-exported `*workflow.json`

- [ ] **Step 1: Deploy.** Re-pushes all 8 workflows; the decision webhook (active) gets its new branch, the watchdog and funnel (inactive) get their new nodes. A no-op for the code if Task 7 step 2 ran as case (b), after Task 10 was committed; run it anyway, it then only confirms "live code matches".

```bash
python3 deploy.py && git status --short -- '*workflow.json' && npm test && node handoff_live.js smoke
```

Expected: 8 "pushed, live code matches" lines; no export changed; 0 fail; `smoke` PASS (the inbound decision path still answers). If `smoke` fails: Rollback 2, then fix offline.

- [ ] **Step 2: Fresh data.** Run the reset workflow (manual execution), then `node replay_live.js` (14 PASS) and `node handoff_live.js run` (all PASS). Writes: as in Task 7 step 4.
- [ ] **Step 3: Outcomes.** `node handoff_live.js outcomes`. Writes: 6 contacts get outcome fields, 6 tasks completed, 1 referral task. Expected: every line PASS; it prints the manual-run bodies.
- [ ] **Step 4: Manual executions** (see "Live runs"; workflows stay inactive, schedules stay off), in this order, noting each execution id: watchdog `complete`, watchdog `w1`, watchdog `w2`, watchdog `read`, funnel `r1`, funnel `r2`. Writes:
  - `complete` marks 1 task done (R08's).
  - `w1`, hand-off part: updates 5 + 7 tasks (5 escalated to HIGH with one marker line, 7 answered ones get the `First answer:` line), creates 5 manager tasks, updates up to 7 contacts (`minutes_to_first_answer`).
  - `w1`, inbound part: the unchanged inbound `Plan` runs first on the same test clock, so it also escalates the open 1 h / 4 h inbound first-touch tasks that step 2's `replay_live.js` made (enterprise, midmarket and smb queues; 12 by the offline replay; priority HIGH and one marker line each), exactly as `watchdog_live.js` `w1` does. Demo records only; Task 13 starts from a reset.
  - `w2`, `read`, `r1`, `r2` write nothing.
- [ ] **Step 5: Check.** `node handoff_live.js check complete=<id> w1=<id> w2=<id> read=<id> r1=<id> r2=<id>`. Expected: every line PASS (the list is in Task 11), `non-demo hand-off tasks touched: none`, exit 0. A FAIL is fixed in the rule file or node list, never in the check; after a fix: `npm test`, `python3 deploy.py`, reset, and steps 2-5 again.
- [ ] **Step 6: Commit** the live JSON and any export, message `handoff: live outcomes, watchdog and report checks`. To undo: Rollback, before Task 7 (1 for the data; 2-4 if the deploy itself has to go back).

### Task 13: LIVE C: the whole inbound side again after a reset

**LIVE: needs Manveen's go.** Spec test 5: every existing inbound live check passes after this lands.

- [ ] **Step 1:** Run the reset workflow (manual execution, see "Live runs"). Expected: its summary lists contacts, companies, deals, tasks and notes archived, 0 FAILED, and no "more demo records remain".
- [ ] **Step 2:** Run the inbound live checks exactly as README "live check" steps 1-7 describe (`replay_live.js`, `watchdog_live.js plan` / manual runs / `check`, `decision_live.js run` and `watchdog <id>`, `hygiene_live.js prep` / `check` / `lifted`, `funnel_live.js seed` / `simulate` / manual runs / `check`). Expected: the same pass counts README states today (14 of 14, 13 of 13, 16 of 16 then 5 of 5, 20 of 20, 15 of 15) and the funnel line `300 leads -> 214 MQL -> 66 SQL -> 54 deals -> 16 won`. The inbound funnel run now also returns an `outbound` section with 0 replies (no hand-off data after the reset).
- [ ] **Step 3:** If an inbound check fails because a live script counts nodes or HTTP calls (for example `funnel_live.js` call counts, `watchdog_live.js` reading `Summary`), fix the script's constant and say so in RESULTS; if it fails because behaviour changed, that is a bug in this feature: fix it, rerun Tasks 12 and 13.
- [ ] **Step 4: Commit** the new `*-live-<date>.json` files, message `inbound live checks pass again with the hand-off deployed`.

### Task 14: README, RESULTS, PLAN, and the push gate

**Files:**
- Modify: `README.md`, `RESULTS.md`, `PLAN.md`, `HANDOFF-NOTES.md`, and whichever of `deploy.py` (comments and docstring only), `.env.example`, `webhook_key.test.js`, `exports.test.js` step 4's grep still flags

- [ ] **Step 1: RESULTS.md.** New section "Feature 9: outbound reply hand-off (<date of the run>)": the PASS/FAIL lines exactly as `handoff_live.js run`, `outcomes` and `check` printed them, the outbound table from r1's `markdown`, then what failed on the way and the fix. A second short section for Task 13's rerun with its counts. Nothing that a run did not print.
- [ ] **Step 2: README.md.** Unit-test count (`npm test`'s `tests` line), "8 workflows", "three webhooks that listen", a 9th item in "What it does" (two or three sentences, with the pass counts from RESULTS), the reply set in the data line (`handoff-replies.csv`, 24 made-up replies), the new files in the file table, the hand-off steps in the live-check list, `INBOUND_WF_HANDOFF_ID` in setup, and in Known limits the "Not covered" items from `RULES.md`. Keep the framing: built and live-tested on synthetic data, never "ran in production", no real agency.
- [ ] **Step 3: PLAN.md.** A row for the hand-off (why: the spec's Intent; proof: the counts from RESULTS; status with the date); "Failure alerts" stays "next" under the next number. `HANDOFF-NOTES.md` "how tested" line gets the live counts.
- [ ] **Step 4: Verify.** `npm test` (0 fail). Stale counts: `grep -n "7 n8n\|7 exported\|7 workflow\|7 .INBOUND\|Seven n8n\|two webhooks\|two listening\|88 unit" README.md PLAN.md deploy.py .env.example webhook_key.test.js exports.test.js` must print nothing (run on 1 Dec it hits README.md:5, 13, 33, 34, 55, 84, 89, 99, deploy.py:1, 8, 106, `.env.example`:13, webhook_key.test.js:2, exports.test.js:12; it does not match README.md:15 "one of 7 queues" or README.md:59 "the 7 test bodies", which stay). Read every changed doc once against the Global Constraints (no real name, no key, no URL). Re-read the names against the list checked in Task 1 step 2: every company and agency name in the repo's new files is on it.
- [ ] **Step 5: Commit** the docs, message `docs: outbound reply hand-off, with only what the runs showed`.
- [ ] **Step 6: Stop before pushing.** The repo is public. Run the pre-push secret scan on the branch and report its exit code, then hand Manveen: the branch name, the commit list, the RESULTS section, and the open choice (merge to `main` and push, or changes first). Nothing is pushed until he says so. The walkthrough Loom is his (canvas only, no server address, no other workflows, no credentials panel).
