# Buying Committee Implementation Plan

> **For agentic workers:** steps use checkbox (`- [ ]`) syntax. Build task by task with TDD (failing test first) on branch `buying-committee`.

**Goal:** Feature 10. Every contact at a company with an open deal gets a buying role (HubSpot's `hs_buying_role`) with its source and reason; a rep can override it through the rep decision webhook; each open deal gets a coverage check, and a single-threaded or decision-maker-less deal gets one rep task, once; the weekly report counts it.

**Architecture:** one new pure rule file, `committee.js`, holds every committee rule (title rule, champion, source precedence, coverage, task, override, report section). It runs after `hygiene.js`'s pure part (for `seniorityOf` / `functionOf`) in three Code-node groups: the `Plan` node of a new 9th workflow ("Inbound CRM: buying committee"), a new `Buying role?` branch of the rep decision workflow, and a `Committee section` node after the funnel report's `Outbound section`. The read chain (open deals → their companies, contacts, tasks → company contacts → contact batch reads) is one builder in `deploy.py` used by the committee workflow and the funnel report. No other rule file changes.

**Spec:** `docs/specs/2026-12-03-buying-committee-design.md` (HubSpot facts verified live 3 Dec are in it).

## Global Constraints (copied from feature 9's plan, adjusted)

- Nothing real. No real agency, client, prospect, campaign or company name, domain, screenshot or copy. Every company domain is a reserved `example.com` subdomain. The repo is public.
- Never print, echo, log or commit a secret: the n8n URL, the n8n API key, the webhook key or its hash, a credential id, or any other `.env` value. Key names only. n8n workflow ids and execution ids may appear.
- LIVE work is green-lit for this feature (Manveen, 3 Dec) on the CRM's own test portal and its own n8n workflows only: `python3 deploy.py`, setup runs, the reset, `replay_live.js`, `decision_live.js`, `handoff_live.js`, `committee_live.js`, manual executions through the n8n MCP. Never another workflow, never a client credential. Schedules stay off.
- Do not `git push`, do not merge to main. Commit per task; every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Stage only the files the task names (never `git add -A`); use `git.exe ... </dev/null`.
- Rule files are pasted into n8n Code nodes: no top-level side effects; the last statement is `if (typeof module !== "undefined") module.exports = {...}` (deploy.py cuts there). One guarded exception in `committee.js`: when `seniorityOf` is not already defined (Node tests), it loads `hygiene.js`; in n8n `hygiene.js`'s rules are pasted above it, so that line never runs. Never edit a workflow in the n8n UI or a `*workflow.json` by hand.
- New config lives in `COMMITTEE` in `committee.js`. Helper names must not clash with `hygiene.js` (same Code node).
- The committee writes only `hs_buying_role`, `buying_role_source`, `buying_role_reason` on contacts, and creates tasks. Task subjects never start `[queue] First touch: ` or `[queue] Hand-off: `.
- After every task: `npm test` shows 0 fail; `python3 deploy.py --export && git status --short -- '*workflow.json'` shows only the exports that task changes.
- Tests normalise CRLF before comparing file text; new files LF.
- README and RESULTS state only what a run printed. Write `Result: held | missed | partly` lines for predictions before each live run.

## Tasks

### Task 1: portal check (done before the spec)
- [x] `deploy.py` setup gains `Read buying role field`, `Read deal-contact labels`, `Read task-deal labels`, `Portal check` (reads only). Deployed, setup run 373042: facts in the spec.
- [ ] Test: the setup export holds the 3 GETs and no write after them. Commit with the spec and this plan.

### Task 2: `committee.js` title rule, champion, roles
Files: create `committee.js`, `committee.test.js`.
Produces: `COMMITTEE` (roles = the 9 HubSpot values, `ruleRoles`, `sources`, `buyingFunctions: ["sales","revops-ops"]`, `legal` regex, `taskDueHours: 72`, `taskPriority: "MEDIUM"`, `marker: "Committee check: deal "`, `jobPrefix: "Set by the committee job: "`, `demoDomain`, `demoFreeMail`, `repQueues`, `aeQueues`, `maxDeals: 100`), `titleRole(title) -> { role|null, why }`, `isDemoEmail`, `parseRoles(v) -> string[]` (sorted, unique, `;`-joined input), `isChampion(contact, { onOpenDeal })`, `planContactRole(contact, { onOpenDeal, now }) -> { roles, source, reason, update|null, kept }`.
Tests: every table row of the spec's title rule; behaviour champion by form and by hand-off; outcome exclusions; source precedence; rep never written; a hand edit is noticed (marked rep once, roles kept); no usable title and no behaviour = no role; rerun with the job's own output = no update.

### Task 3: coverage, task, plan
Produces: `coverage(members)`, `taskFor(deal, ...)`, `planCommittee({ deals, dealCompanies, dealContacts, dealTasks, companies, companyContacts, contacts, tasks, now }) -> { deals: [...], role_updates, new_tasks, skipped, counts }`, `committeeSummary(p)`.
Tests: the four seeded companies end to end (flags, subjects, queue); once per deal (a marker task, open or completed, blocks a second); a planted real company / real contact never written or listed; deal with no company; coverage uses roles after this run's writes and a rep's stored roles; a second plan on the first plan's output writes nothing.

### Task 4: rep override rule
Produces: `validateRoleOverride(body) -> { ok, errors, email, contact_id, roles|"auto", dry_run }`, `planRoleOverride(v, contact, now) -> { status, changed, write, contact_id, properties, message }`.
Tests: 400 cases, 404, 409 non-demo, same twice = changed false, `auto` clears, any case / spaces accepted.

### Task 5: report section rule and SQL recount
Produces: `committeeReport(same reads) -> { open_deals, single_threaded, no_decision_maker, no_champion, covered, contacts, by_role, by_source, skipped_non_demo, truncated }`, `committeeMarkdown(r)`, `committee_recount.sql`, `recountCommittee(stored)` in `committee_live.js` (sqlite).
Tests: by hand on the seeded world; equals the SQL recount; the report reads stored roles only (no guessing).

### Task 6: fields, setup, reset, synthetic data, title CSV
Files: `deploy.py` (`PROPS` + `buying_role_source` select, `buying_role_reason` textarea; `DEMO_CSVS` + `committee-leads.csv`), `fields.md`, `committee-leads.csv`, `committee-titles.csv`, `committee_score.js`; regenerate setup and reset exports.
Tests: setup creates both fields with the rule file's values; fields.md lists them and `hs_buying_role`; the reset knows every committee lead; `committee-leads.csv` offline routing (replay.js) gives the expected queues and exactly 4 deals; the CSV `rule_guess` column = `titleRole` today; `role_by_hand` empty on all 40 (until Manveen fills it); the scorer prints "not yet scored".

### Task 7: the 9th workflow
Files: `committee_glue.js`, `deploy.py` (`committee_code`, `committee_read_nodes`, `committee_nodes`, `ID_KEYS`, `WORKFLOWS`, `push()` keeps it inactive, docstring), `.env.example`, `exports.test.js` (9), `committee.test.js`; generate `committee-workflow.json`.
Tests: Plan node = hygiene pure + committee pure + glue; schedule and test webhook; every write node is behind `$json.write`-style gates; only HubSpot URLs; a dry run reaches no write node.

### Task 8: decision branch and report section wiring
Files: `committee_role_glue.js`, `committee_report_glue.js`, `deploy.py` (`decision_nodes`, `funnel_nodes`), `handoff.test.js:665` (the inbound path now passes `Buying role?`), `handoff_live.js` / `funnel_live.js` read-node lists; regenerate decision and funnel exports.
Tests: `Buying role?` sits on the false branch of `Hand-off outcome?`; its false branch reaches `Check decision`; 400/404/409 paths reach no write; the report's committee nodes are reads only; the funnel export holds the same code.

### Task 9: live script
File: `committee_live.js`: `plan` (offline), `seed` (10 leads twice, override before run 1, bad overrides), `override` (after run 1), `check j1=<id> j2=<id> j3=<id> r1=<id> r2=<id>`.

### Task 10 (LIVE): deploy, setup, demo state, checks
1. `python3 deploy.py` (creates the 9th workflow inactive; add `INBOUND_WF_COMMITTEE_ID` to `.env`; move it into the folder "Inbound routing (portfolio demo)"; deploy again).
2. Setup run (2 new fields).
3. Rep decisions on their own (they change inbound data, so the demo state is rebuilt after): reset → `replay_live.js` → `decision_live.js run` → watchdog run → `decision_live.js watchdog <id>`.
4. Demo state: reset → `replay_live.js` → `handoff_live.js run` → `outcomes` → 6 manual runs → `check` → `committee_live.js seed` → j1 → `override` → j2 → j3 (dry run) → r1, r2 → `committee_live.js check`.
5. RESULTS.md: every printed line, and the rebuild commands.

### Task 11: docs
README (counts, feature list, files, run steps, known limits, "not yet scored"), RULES.md section, fields.md, PLAN.md row, `COMMITTEE-NOTES.md` (5 lines), RESULTS.md.
