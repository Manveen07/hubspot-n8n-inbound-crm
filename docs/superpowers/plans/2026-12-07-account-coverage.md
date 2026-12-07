# Account Coverage Implementation Plan

> **For agentic workers:** steps use checkbox (`- [ ]`) syntax. Build task by task with TDD (failing test first) on branch `account-coverage`.

**Goal:** Feature 11. Every target account gets three seats (economic buyer, operational owner, compliance owner), each shown as filled, unverified, requested, left or gap. A nightly job fills gaps from a people provider (a fixture here), adds the people it finds to HubSpot with their seat and buying role, adds them to targeting, marks people who left, and rechecks old emails. An AE gets one page of their accounts and can ask for a seat to be filled. The weekly report counts it, checked against an SQL recount.

**Architecture:** one new pure rule file, `coverage.js`, holds every coverage rule (seat rule, email status, seat status, reporting lines, fill plan, job change, recheck, targeting, fill request, report section). It runs after `hygiene.js`'s and `committee.js`'s pure parts (it uses `seniorityOf`, `functionOf`, `titleRole`, `parseRoles`, `isDemoDomain`) in four Code-node groups: the `Plan` node of a 10th workflow ("Inbound CRM: account coverage"), two new branches of the rep decision workflow (`Seat?`, `Fill request?`), and a `Coverage section` node after the funnel report's `Committee section`. An 11th workflow ("Inbound CRM: targeting capture") is a webhook that stores targeting events, deduped by contact id and seat. The provider and verifier are one function each in `coverage_provider.js`, reading `people-fixture.csv`; a real provider replaces that file.

**Spec:** `docs/specs/2026-12-05-account-coverage-design.md`. Design approved by Manveen 7 Dec ("no worries we have time", in reply to: build feature 11 first, record the walkthrough after).

## Global Constraints (copied from feature 10's plan, adjusted)

- Nothing real. No real agency, client, prospect, campaign or company name, domain, screenshot or copy. Every company domain is a reserved `example.com` subdomain. The repo is public.
- No word that points at the plan's real source, anywhere in the repo, data, commit messages or page text. The list lives outside the repo: `C:\Users\Manveen\.config\hubspot-crm\banned-words.txt` (`/mnt/c/Users/Manveen/.config/hubspot-crm/banned-words.txt`), one word or phrase per line, matched case-insensitively on word boundaries. Never copy the list into the repo, a test, a log line or a commit message. `words_check.js` (Task 1) runs it over every tracked file plus new files, and `npm test` runs it; with no list file it prints "banned-word list not found, check skipped" and passes, so a clone elsewhere still tests green.
- Never print, echo, log or commit a secret: the n8n URL, the n8n API key, the webhook key or its hash, a credential id, or any other `.env` value. Key names only. n8n workflow ids and execution ids may appear.
- **LIVE work is NOT green-lit for this feature.** No `python3 deploy.py` (it pushes), no setup or reset runs, no `*_live.js` run against the portal, no n8n MCP execution. `python3 deploy.py --export` (offline) is fine. Task 11 waits for Manveen's go (tracker key in the run's status line).
- Do not `git push`, do not merge to main. Commit per task; every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Stage only the files the task names (never `git add -A`); use `git.exe ... </dev/null`.
- Rule files are pasted into n8n Code nodes: no top-level side effects; the last statement is `if (typeof module !== "undefined") module.exports = {...}` (deploy.py cuts there). `coverage.js` loads `hygiene.js` and `committee.js` only when `titleRole` is not already defined (Node tests), the same guarded pattern as `committee.js:9`. Never edit a workflow in the n8n UI or a `*workflow.json` by hand.
- New config lives in `COVERAGE` in `coverage.js`; seat definitions in `seats.json` (pasted into the Code node by `deploy.py`, like the other rule files). Helper names must not clash with `hygiene.js` or `committee.js` (same Code node): prefix private helpers `cv`.
- The coverage job writes only `committee_seat`, `committee_seat_source`, `email_status`, `email_checked_at`, `reports_to_email`, `job_change`, `former_seat`, `targeting`, `targeting_event_at` on existing contacts, and `coverage_requested` on companies (to clear a filled request). It writes `hs_buying_role`, `buying_role_source = enrichment`, `buying_role_reason` only on contacts it creates. It never writes a seat whose source is `rep`.
- After every task: `npm test` shows 0 fail; `python3 deploy.py --export && git status --short -- '*workflow.json'` shows only the exports that task changes.
- Tests normalise CRLF before comparing file text; new files LF.
- README and RESULTS state only what a run printed. Write `Result: held | missed | partly` lines for predictions before each live run.

## Builder calls (made in this plan; Manveen's to overrule)

1. **Which role a seat reads.** A contact's roles for the seat rule are its stored `hs_buying_role` when it has one (any source), else `titleRole(title)`. So a rep's role change moves the seat too, and the 40 hand labels still score the one title rule.
2. **Role written on a created contact.** `titleRole`'s role plus each seat's mapped role. A founder at a 60-person company is `DECISION_MAKER` by feature 10's rule and economic buyer by the seat rule, so they get `BUDGET_HOLDER;DECISION_MAKER`. Undo: drop the union in `newContactProps`.
3. **Target-account field.** `COVERAGE.targetField` is `abm_target` (a custom checkbox the setup creates) until the portal check in Task 11 reads whether `hs_is_target_account` exists; if it does, Task 11 switches the one config line and drops the custom field from setup.
4. **Seat values per contact.** `committee_seat` is a multi-select of seat ids; `committee_seat_source` is one value for the whole field (the newest writer). A rep who sets any seat owns the field.

## Tasks

### Task 1: banned-word check
Files: create `words_check.js`, `words_check.test.js`; `package.json` unchanged (`node --test` picks up the test).
Produces: `scan(files, words) -> [{ file, line, word }]`, `loadWords(path) -> string[] | null`, CLI `node words_check.js` (exit 1 on any hit, prints file:line and "banned word" only, never the word itself).
Tests: word-boundary match (a list word inside a longer word is not a hit), case-insensitive, phrase match, binary files skipped, the printed line never contains the word, missing list = skip message and pass. The real repo scan passes today.

### Task 2: seats, seat rule, email status, seat status
Files: create `seats.json`, `coverage.js`, `coverage.test.js`.
Produces: `COVERAGE` (`targetField: "abm_target"`, `verifiedDays: 90`, `maxCreates: 20`, `maxRechecks: 50`, `smallCompany: 200`, `statusOrder: ["filled","unverified","requested","left","gap"]`, `emailStatuses`, `seatSources: ["title_rule","enrichment","rep"]`, `targets: ["abm","sequence","signals"]`, `jobPrefix: "Set by the coverage job: "`), `SEATS` (from `seats.json`), `seatsOf(contact, company) -> { seats, why }`, `isVerified(contact, now)`, `emailState(contact, now) -> "verified"|"stale"|"catch_all"|"invalid"|"unknown"`, `seatStatus(holders, { requested, left, now })`, `accountCoverage(company, contacts, now) -> { seats: { [id]: { status, holders, left } } }`.
Tests: every row of the spec's seat table (finance VP = economic buyer; founder under 200 staff = economic buyer, at 200+ not; CRO / VP Sales / VP RevOps / COO = operational owner; general counsel = compliance owner); stored role beats title; a rep seat is kept as is; 89 vs 91 days; catch-all unverified; precedence with two holders (one filled, one unverified = filled); a seat with only a `left` person = left.

### Task 3: reporting lines
Produces: `orgChart(contacts) -> { roots, edges, manager_unknown, loops_broken }`, `cleanReportsTo(contact, byEmail) -> string|""`.
Tests: manager at another company cleared and counted; manager not a contact counted; a 2-person loop and a 3-person loop each broken once and counted, chart still finite; a person reporting to themselves.

### Task 4: fill plan, job change, recheck, targeting
Files: create `coverage_provider.js` (fixture `findPeople(domain, now)`, `verifyEmail(email, now)`, `currentCompany(email, now)`, all reading `people-fixture.csv`; pure, takes the CSV text), extend `coverage.js`.
Produces: `planCoverage({ companies, contacts, provider, captured, now, dry_run }) -> { accounts, creates, updates, company_updates, events, skipped, counts }`, `newContactProps(person, seats, now)`, `coverageSummary(p, iso)`, `coverageSettings(body, now)` (`{}`, `{ dry_run }`, `{ now }`).
Rules under test: requested seats fill before gaps; first valid person wins, else the best other one as unverified; no create when any contact (any company) has the email; company link company first then contact (the plan lists the association step after the create); 20-create cap counted when cut; verified holder gets `abm;sequence;signals`, unverified gets `signals` only and never `sequence`; an event per first add, deduped against `captured` by contact id + seat; job change marks `left`, sets `former_seat`, clears seat and targeting, never moves or deletes the contact, and the seat is refilled on the same run when the provider has someone; a mover whose new company is a target account and fits a seat there is created there with the new email; a new hire in the "later" pass fills an empty seat; recheck takes the 50 oldest past 90 days, oldest first; a non-demo company or contact is never read into a write and is counted in `skipped`; a second plan on the first plan's output writes nothing; `{ now: +91 days }` triggers rechecks.

### Task 5: fill request and seat override rules, one change per call
Produces: `validateFillRequest(body)`, `planFillRequest(v, company) -> { status, changed, properties, message }`, `validateSeatOverride(body)`, `planSeatOverride(v, contact, now)`, `decisionKind(body) -> "decision"|"buying_role"|"seat"|"fill_request"|{ error }`.
Tests: fill request 400 unknown seat / no company, 404, 409 non-demo, 200 `changed: false` when already requested or already filled; seat override sets source `rep`, `auto` clears to the job's rule; any body carrying two kinds is 400; feature 10's existing decision and buying-role bodies still classify as before (run `decision.test.js` and `committee.test.js` unchanged).

### Task 6: feature 10 treats `enrichment` as protected
Files: `committee.js` (`COMMITTEE.sources` gains `enrichment`; `planContactRole` keeps an `enrichment` role exactly as it keeps `rep`), `committee.test.js`.
Tests: an enrichment contact on an open deal keeps its roles and source through `planCommittee`; it still counts toward deal coverage; every existing committee test passes unchanged.

### Task 7: report section and SQL recount
Produces: `coverageReport(reads) -> { target_accounts, seats: { filled, unverified, requested, left, gap }, fully_covered, added_by_enrichment, left_people, rechecked, skipped_non_demo }`, `coverageMarkdown(r)`, `coverage_recount.sql`, `recountCoverage(stored)` in `coverage_live.js` (sqlite, as `committee_live.js` does).
Tests: by hand on the fixture world; equals the SQL recount; the report reads stored fields only (no seat guessing beyond `seatsOf` on stored roles).

### Task 8: fields, setup, reset, synthetic data
Files: `deploy.py` (`PROPS`: contact `committee_seat`, `committee_seat_source`, `email_status`, `email_checked_at`, `reports_to_email`, `job_change`, `former_seat`, `targeting`, `targeting_event_at`, `buying_role_source` gains `enrichment`; company `abm_target`, `coverage_requested`; setup portal check reads `hs_is_target_account` (read only); `DEMO_CSVS` + `coverage-leads.csv`), `fields.md`, `coverage-leads.csv` (the 6 coverage companies' existing contacts: feature 10's 4 plus 2 new made-up companies on `<slug>.coverage.example.com`, names searched before use), `people-fixture.csv` (per company: people per seat, valid / one catch-all / one invalid, one mover to another target account, one new hire visible only after a `later` date, manager links with one loop and one manager who is not a contact); regenerate setup and reset exports.
Tests: setup creates each field with the rule file's values; fields.md lists them; the reset knows every coverage lead and every fixture person who can be created; offline routing (`replay.js`) of `coverage-leads.csv` gives the expected queues; the fixture has every case the spec lists (a test counts them); `words_check.js` passes on both CSVs.

### Task 9: the 10th and 11th workflows
Files: `coverage_glue.js`, `capture_glue.js`, `deploy.py` (`coverage_code`, `coverage_nodes`, `capture_nodes`, `ID_KEYS`, `WORKFLOWS`, `push()` keeps the schedule off, docstring), `.env.example` (`INBOUND_WF_COVERAGE_ID`, `INBOUND_WF_CAPTURE_ID`, names only), `exports.test.js` (11); generate `coverage-workflow.json`, `capture-workflow.json`.
Tests: Plan node = hygiene pure + committee pure + coverage pure + provider + glue; schedule (04:00) and test webhook; every write node sits behind a `write` gate; only HubSpot URLs plus the capture webhook; a dry run reaches no write node; event post comes before the targeting write and a failed post skips it; the capture stores by contact id + seat and a repeat is counted once; the capture rejects non-demo emails.

### Task 10: decision branches, report wiring, AE page, live script
Files: `coverage_seat_glue.js`, `coverage_request_glue.js`, `coverage_report_glue.js`, `coverage_page.js`, `coverage_live.js`, `deploy.py` (`decision_nodes`: `Seat?` and `Fill request?` after `Buying role?`, one-kind check first; `funnel_nodes`: `Coverage section` after `Committee section`), `handoff.test.js` / `committee.test.js` path assertions as needed, `handoff_live.js` / `funnel_live.js` / `committee_live.js` read-node lists; regenerate decision and funnel exports.
Produces: `coverage_page.js` renders one HTML page per AE queue from a dry-run read (rows = accounts, cells = seats with status and name, org chart under each account; reads only); `coverage_live.js` `plan` (offline expected numbers from the fixture), `seed`, `request`, `check j1=<id> j2=<id> j3=<id> j4=<id> r1=<id> r2=<id>`.
Tests: branch order and 400/404/409 paths reach no write; the report's coverage nodes are reads only; the AE page renders offline from the fixture world for every queue, shows every status at least once, and passes `words_check.js`; `coverage_live.js plan` prints run 1's expected seat outcomes and "run 2 writes nothing".

### Task 11 (LIVE, waits for Manveen's go): deploy, setup, demo state, checks
1. Portal check through setup (reads `hs_is_target_account`); apply builder call 3.
2. `python3 deploy.py` (creates the 10th and 11th workflows inactive; add their ids to `.env`; move them into the folder "Inbound routing (portfolio demo)"; deploy again). Setup run (new fields).
3. Demo state: reset → `replay_live.js` → `handoff_live.js run` → `outcomes` → manual runs → `check` → `committee_live.js seed` → committee j1..j3 → `coverage_live.js seed` → coverage j1 → j2 (writes nothing) → `request` → j3 (fills it) → j4 with `now` + 91 days (rechecks, catches the mover) → report r1, r2 → `coverage_live.js check`.
4. Earlier live checks the change touches pass again: replay, rep decisions, hand-off, committee.
5. RESULTS.md: every printed line and the rebuild commands.

### Task 12: docs
README (feature list, files, run steps, known limits), RULES.md section, fields.md, PLAN.md row 11, `COVERAGE-NOTES.md` (5 lines), RESULTS.md (offline results now, live after Task 11). Each states only what a run printed.
