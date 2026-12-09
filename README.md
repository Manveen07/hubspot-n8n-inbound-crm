# HubSpot + n8n inbound CRM

An inbound lead CRM on HubSpot + n8n, built and live-tested on synthetic data.

- **206 unit tests** on the pure rule files and the workflow exports (`node --test`, no dependencies). GitHub Actions runs them on every pull request and every push to main, on Node 22 and 24 (`.github/workflows/test.yml`).
- **Live checks, all passing** against a free HubSpot portal and a self-hosted n8n: routing, companies, deals and attribution 14 of 14 (live replay of 20 leads, three passes); SLA watchdog 13 of 13; rep accept / reject 16 of 16, then 5 of 5 after a watchdog run; data hygiene 20 of 20; funnel report 15 of 15; outbound reply hand-off 13 of 13 (24 replies, twice), then 24 of 24 for outcomes, watchdog and report; buying committee 23 of 23 (3 Dec, on the full demo portal: 16 open deals, the report = an independent SQL recount). The inbound checks all passed again on 1-2 Dec with the hand-off deployed, and replay, rep decisions, funnel report and hand-off passed again on 3 Dec with the committee deployed (the funnel seed's "at most 2 retries" line failed once on HubSpot's rate limit; RESULTS.md).
- **Buying committee on the demo portal:** of 16 open deals, 12 hang on one person and 10 had no decision maker before a rep stepped in (9 after one rep override); 15 `Multi-thread` tasks opened once, and a second run wrote nothing. The title rule's guesses wait for Manveen's own labels: not yet scored.
- **Funnel run on 300 synthetic leads:** 300 leads → 214 MQL → 66 SQL → 54 deals → 16 won; SLA hit rate 74% (167 of 225). Does the lead score predict anything? 52% of 70+ MQLs were accepted by a rep against 7% of 0-44 (31/60 vs 3/43, one-sided Fisher p < 0.001). Caveat: the simulated reps were made likelier to accept high scores, so this shows the report can see an effect, not that the score works on real leads. For win rate there was not enough data (the bottom band closed 2 deals).

All data is made up (`leads.csv`, `hygiene-leads.csv`, the 300 seeded leads in `funnel-leads.csv`, the 10 people at 4 made-up companies in `committee-leads.csv`, and `handoff-replies.csv`, 24 made-up replies from a made-up agency, "Wrenhollow Outbound"; every company domain is on a reserved `example.com` subdomain, and the two personal addresses (L02, R12) are made-up `not.a.real.lead.<id>@gmail.com`). It has never handled real leads or real replies.

## What it does

A form lead comes in through an n8n webhook; a reply that an outbound agency hands over comes in through another. Nine n8n workflows, all built from the code in this folder by `deploy.py`:

1. **Inbound routing, scoring, SLA tasks, dedupe.** The workflow scores the lead, picks one of 7 queues, and writes the contact to HubSpot with a first-touch task due by the queue's SLA. A resubmission is flagged as a duplicate and creates nothing new.
2. **Companies + account ownership.** One company per domain, one owning queue: a second person from an owned company lands with the same owner, linked to its company (company first, contact second, so HubSpot's auto-create doesn't make a second one).
3. **Deals pipeline.** An AE-queue lead opens one deal with an amount by segment, linked to contact and company; a replay creates no second deal.
4. **UTM capture + first/last-touch attribution.** First touch is never overwritten, last touch updates, bad UTMs are normalised (case, spaces, unknown source → `other`).
5. **SLA watchdog + speed to lead** (hourly; schedule off). Escalates first-touch tasks past their SLA once, and records minutes to first touch when a task is completed.
6. **Rep accept / reject with a reason** (webhook). A reject needs a reason and sends the lead back to SDR or nurture (with a recycle date) or disqualifies it, closing its open deal as lost. Same decision twice changes nothing.
7. **Data hygiene + data dictionary** (nightly; schedule off). Maps job titles to seniority and function, cleans country codes, merges duplicate companies, recycles nurture leads on their date, reports missing fields. Every field, who writes it and how you'd know it broke: `fields.md`.
8. **Funnel report** (weekly; schedule off). Reads the leads back and reports lead → MQL → SQL → deal → won by source, SLA hit rate per queue and conversion by score band. It writes nothing; its numbers were checked against an independent SQL recount (`funnel_recount.sql`). `funnel-report.html` is one run as a page.
9. **Outbound reply hand-off** (webhook). An agency posts one reply at a time: an interested reply becomes a thread note and a rep task due in 4 h (24 h for neutral) to the contact's or company's owner, else by company size; wrong person goes back to the agency as a referral task, no thanks sets do-not-contact, out-of-office writes nothing, and a resend writes nothing. The rep closes it with an outcome, the watchdog escalates a late hand-off once and records minutes to first answer, and the funnel report gains an outbound section. Live: 13 of 13 on 24 replies sent twice, then 24 of 24 for outcomes, watchdog and report, whose numbers equal an independent SQL recount (`handoff_recount.sql`).

10. **Buying committee** (nightly; schedule off). For every open deal, the people at its company and their part in the deal, in HubSpot's own "Buying role" field (`hs_buying_role`): the person who asked for the demo or replied with interest is the champion, everyone else gets a guess from their job title (decision maker, budget holder, influencer, end user, legal), and a rep can set or correct a role through the rep decision webhook, which the job then never overwrites. A deal that hangs on one person or has no decision maker gets one rep task, "Multi-thread: find the decision maker at <company>" (or "find a second contact"), once. The weekly funnel report counts it. Salesforce calls the same thing Opportunity Contact Roles. Live: 23 of 23 on the demo portal, the report = an independent SQL recount (`committee_recount.sql`).

Plus a setup workflow (creates the custom HubSpot fields and a reset workflow (archives only the demo records, and stops before archiving anything if a search returns a record that is not on its list).

Rules in plain words: `RULES.md`. Feature plan: `PLAN.md`. Every live run, with its output: `RESULTS.md`. Each feature also has a 5-line note (how it works, what breaks, how I'd know): `*-NOTES.md`.

## Run it

Needs Node (tested on 24) and Python 3 (tested on 3.14; `deploy.py` uses the standard library only), an n8n instance with its API on, and a HubSpot portal (a free one works).

1. Unit tests, no setup: `npm test` (or `node --test`).
2. `cp .env.example .env` and fill it in: `N8N_URL`, `N8N_API_KEY`, a webhook key, and the id and name of an n8n "HubSpot App Token" credential (a HubSpot private app token with CRM read and write scopes). Leave the 9 workflow ids empty (`INBOUND_WF_ROUTING_ID` ... `INBOUND_WF_COMMITTEE_ID`). The scripts also accept `INBOUND_ENV_FILE=/path/to/.env`.
3. `python3 deploy.py`. The first run creates the 9 workflows (inactive) and prints the 9 `INBOUND_WF_*_ID=...` lines to add to `.env` (the committee's is `INBOUND_WF_COMMITTEE_ID`). Run it again: it pushes the code, checks the live code matches, keeps the watchdog, hygiene, funnel report and buying committee inactive, activates the rep decision and outbound hand-off workflows (webhook only, no schedule), and rewrites the exported `*workflow.json` files (with a placeholder credential, no instance ids).
4. Then follow the steps below: setup once, then the live checks.

### Live checks, step by step

After `python3 deploy.py` (above). The workflows that don't listen on a webhook run as manual executions (from the n8n editor, or through n8n's MCP server as here); the `*_live.js` scripts read them back through the n8n API.

1. Run the setup workflow once (creates the custom fields `routed_to`, `lead_score`, `routing_reason`, `last_submission_id`, `account_queue`, `minutes_to_first_touch`, the 8 `first_touch_*` / `last_touch_*` fields, and the rep decision fields `rep_decision`, `rejection_reason`, `accepted_at`, `rejected_at`, `recycle_date`, `decision_queue`, `decision_note`, the hygiene fields `title_seniority`, `title_function`, `recycled_at`, and the 12 hand-off fields `handoff_source`, `agency_reply_log`, `handoff_id`, `handoff_status`, `handoff_queue`, `handoff_campaign`, `handoff_note_id`, `minutes_to_first_answer`, `handoff_outcome`, `handoff_outcome_reason`, `handoff_outcome_at`, `agency_do_not_contact`, and the committee's `buying_role_source` and `buying_role_reason`; it also adds `sales_manager` and `agency` to the options of `routed_to` and `decision_queue`, and its read-only "Portal check" reads HubSpot's `hs_buying_role` field and the association labels).
2. Publish the routing workflow, then `node replay_live.js`.
3. Watchdog: `node watchdog_live.js plan`, run each printed body in order as a manual execution of the watchdog's "Test run" trigger, then `node watchdog_live.js check real=<id> w1=<id> ...` with the execution ids.
4. Rep decisions: `node decision_live.js run`, then one manual watchdog run (body `{}`) and `node decision_live.js watchdog <execution id>`.
5. Data hygiene: `node hygiene_live.js prep`, then three manual executions of the hygiene workflow's "Test run" trigger (the printed seed body, then `{}`, then `{}` again), then `node hygiene_live.js check seed=<id> h1=<id> h2=<id>`.
6. Funnel report: after a reset, `node funnel_live.js seed` (300 leads, about 8 minutes), `node funnel_live.js simulate` (134 rep decisions; writes the four bodies to `/tmp/funnel-bodies.json`), then four manual executions: the watchdog's "Test run" with `complete`, the funnel report's "Test run" with `close`, `r1`, and `r2`; then `node funnel_live.js check complete=<id> close=<id> r1=<id> r2=<id>` and `node funnel_page.js`.
7. Outbound hand-off: after a reset and `node replay_live.js` (the inbound leads must be there), `node handoff_live.js run` (6 bad requests, the 24 replies twice, a read-back), then `node handoff_live.js outcomes` (it prints six bodies), then six manual executions with those bodies, in order: the watchdog's "Test run" with `complete`, `w1`, `w2` and `read`, the funnel report's "Test run" with `r1` and `r2`; then `node handoff_live.js check complete=<id> w1=<id> w2=<id> read=<id> r1=<id> r2=<id>`. Offline first, no `.env` needed: `node handoff_live.js plan` and `node handoff_replay.js` print what the run should give.
8. Buying committee: after step 7 (the inbound deals and the agency contacts must be there), `node committee_live.js seed` (the 10 leads twice, bad overrides, a rep's role before the first run), a manual execution of the committee workflow's "Test run" with `{}` (j1), `node committee_live.js override`, the "Test run" again with `{}` (j2) and with `{ "dry_run": true }` (j3), the funnel report's "Test run" with `{}` twice (r1, r2), then `node committee_live.js check j1=<id> j2=<id> j3=<id> r1=<id> r2=<id>`. Offline first: `node committee_live.js plan` prints every open deal's committee, flags and task the run should give. This is also how the demo portal is rebuilt for a walkthrough (RESULTS.md, 3 Dec, has the exact list). To set a role by hand: `POST /webhook/inbound-rep-decision` with `{ "email": "...", "buying_role": "BLOCKER" }` (or a list, or `"auto"` to hand it back to the job).
9. To start again from clean, run the reset workflow: it archives only the demo emails and domains from `leads.csv`, `hygiene-leads.csv`, `funnel-leads.csv`, `handoff-replies.csv` and `committee-leads.csv` (the hand-off notes, hand-off tasks and committee tasks go with their contacts), 100 emails and 30 domains per search, and stops before archiving anything if a search returns a record that is not on its list (HubSpot keeps archived records restorable for 90 days).

## Files

| File | What it is |
|---|---|
| `route.js` | the routing, scoring, company, deal and UTM attribution rules: pure functions, no I/O |
| `glue.js` | n8n glue: reads the form and HubSpot lookups, calls `route.js`, shapes every write |
| `deploy.py` | builds the 8 n8n workflows from this folder and pushes them (ids, credential and keys from `.env`; creates a missing workflow and prints its id); checks the live code matches, that the watchdog, the hygiene job and the funnel report are still inactive and that the rep decision and hand-off workflows are active with no schedule |
| `sla.js` | the SLA watchdog rules (overdue, escalate once, minutes to first touch): pure functions, no I/O |
| `sla_glue.js` | n8n glue for the watchdog: reads the fresh task and contact reads, calls `sla.js`, shapes the writes |
| `sla.test.js` | 10 offline tests for the watchdog (`node --test sla.test.js`) |
| `watchdog_live.js` | live check for the watchdog: `plan` prints the 7 test bodies, `check` reads the executions back from n8n |
| `SLA-NOTES.md` | feature 5 in 5 lines: how it works, what breaks, how I'd know |
| `decision.js` | the rep accept / reject rules (validation, reason → outcome, recycle date, same decision twice = no change): pure functions, no I/O |
| `decision_glue.js` | n8n glue for the rep decision workflow: reads the contact, deals and tasks by id, calls `decision.js`, shapes the writes |
| `decision.test.js` | 19 offline tests for rep decisions |
| `decision_live.js` | live check for rep decisions: `run` posts accepts, rejects, bad input and resends and reads every field back; `watchdog <id>` checks speed to lead after one watchdog run |
| `DECISION-NOTES.md` | feature 6 in 5 lines: how it works, what breaks, how I'd know |
| `route.test.js` | 21 offline tests for routing, including the rejection hold and the open-deal rule (`node --test` runs all nine test files: 206) |
| `hygiene.js` | the nightly hygiene rules (title → seniority/function, country codes, duplicate companies and merge plan, recycle, missing fields): pure functions, no I/O |
| `hygiene_glue.js` | n8n glue for the hygiene workflow: reads contacts, companies, same-domain companies and tasks by id, calls `hygiene.js`, shapes the writes |
| `hygiene.test.js` | 19 offline tests for the hygiene job |
| `hygiene_live.js` | live check for feature 7: `prep` posts messy leads, rejects and re-submits and prints the seed body; `check` reads the seed and two hygiene executions back from n8n |
| `hygiene-leads.csv` | 7 extra messy leads (odd titles, country names, two from one new company) for the hygiene check; `leads.csv` and its 20 leads are unchanged |
| `fields.md` | the data dictionary: every custom field, who writes it, allowed values, what broken looks like, the check that catches it |
| `HYGIENE-NOTES.md` | feature 7 in 5 lines: how it works, what breaks, how I'd know |
| `funnel.js` | the funnel report rules (who counts, stages, SLA hit, score bands, the Fisher test, the demo guard, the deal-move test path): pure functions, no I/O |
| `funnel_glue.js` | n8n glue for the report: reads the paged search and the batch reads, calls `funnel.js`, returns the JSON summary and a Markdown report |
| `funnel.test.js` | 14 offline tests for the funnel report and the synthetic data |
| `funnel_data.js` | the seeded generator: 300 made-up leads (`node funnel_data.js` rewrites `funnel-leads.csv`) and the seeded downstream plan (decisions, first touches, deal outcomes) |
| `funnel-leads.csv` | the 300 synthetic leads, committed; the reset archives exactly these |
| `funnel_recount.sql` | the independent recount: the same numbers in SQL, from the generator's ground truth, run on `node:sqlite` |
| `funnel_live.js` | live check for feature 8: `seed`, `simulate`, then `check` with the four manual execution ids |
| `funnel_page.js` | builds `funnel-report.html` from the newest live run |
| `funnel-report.html` | the 2 Dec run as a page: one screen first, detail behind "read more" |
| `FUNNEL-NOTES.md` | feature 8 in 5 lines: how it works, what breaks, how I'd know |
| `webhook_key.js` | the shared-secret check on the three webhooks that listen (a pure-JS SHA-256 and `keyOk`) |
| `webhook_key.test.js` | 5 offline tests: SHA-256 = node:crypto, right / missing / wrong key, and in all three listening workflows a keyless request reaches only a 401 |
| `replay.js` | offline replay: predicts queues, companies, deals, tasks and first/last touch for `leads.csv` |
| `replay_live.js` | live replay: posts all 20 leads three times to the webhook (pass 2 with new UTMs for 5 of them) and checks HubSpot's answers against the offline prediction |
| `ATTRIBUTION-NOTES.md` | feature 4 in 5 lines: how it works, what breaks, how I'd know |
| `exports.test.js` | 1 offline test: the 9 exported workflows carry the placeholder credential and no n8n node or webhook ids |
| `handoff.js` | the outbound hand-off rules (reply check, owner order, what each label writes, duplicates and resumed runs, the demo guard, outcomes, the watchdog's hand-off part, the report's outbound section): pure functions, no I/O |
| `handoff_glue.js`, `handoff_outcome_glue.js`, `handoff_sla_glue.js`, `handoff_report_glue.js` | n8n glue for the hand-off workflow, the outcome branch of the rep decision workflow, the watchdog's "Plan hand-offs" node and the report's "Outbound section" node |
| `handoff.test.js` | 89 offline tests for the hand-off (every label, owner order, duplicates, a half-finished run resent, the demo guard, inbound meets outbound, outcomes, the watchdog, the report by hand and against the SQL recount, code in sync with the exports) |
| `handoff-replies.csv` | the 24 made-up agency replies (3 campaigns, every label, a resend, a personal address, two out-of-office) with the answer each should get |
| `handoff_replay.js` | offline replay of the 24 replies against the inbound leads: one line per reply, and pass 2 = all duplicate or ignored |
| `handoff_live.js` | live check for feature 9: `plan` (offline), `smoke`, `run`, `outcomes`, then `check` with the six manual execution ids |
| `handoff_recount.sql` | the independent recount of the report's outbound section, from the CSV and the live check's scenario, run on `node:sqlite` |
| `HANDOFF-NOTES.md` | feature 9 in 5 lines: how it works, what breaks, how I'd know |
| `committee.js` | the buying committee rules (title rule, champion by behaviour, rep wins, coverage, the task once per deal, the rep override, the report section): pure functions, no I/O; runs after `hygiene.js`'s rules for the title mapping |
| `committee_reads_glue.js`, `committee_glue.js`, `committee_role_glue.js`, `committee_report_glue.js` | n8n glue for the committee workflow's reads and "Plan" node, the role branch of the rep decision workflow, and the report's "Committee section" node |
| `committee.test.js` | 28 offline tests for the committee (every title row, champion, rep wins and hand edits, once per deal, the demo guard, the override's answers, the glue run against a fake n8n, the report by hand and against the SQL recount, code in sync with the exports) |
| `committee-leads.csv` | the 10 made-up people at 4 made-up companies (one covered, one with no decision maker, two single-threaded), with the queue and roles each should get |
| `committee-titles.csv` | 40 made-up job titles, the rule's guess, and an empty `role_by_hand` for Manveen's labels |
| `committee_score.js` | agreement between the title rule and those labels (prints "not yet scored" until they are filled) |
| `committee_live.js` | live check for feature 10: `plan` (offline), `seed`, `override`, then `check` with the five manual execution ids |
| `committee_recount.sql` | the independent recount of the report's committee section, run on `node:sqlite` |
| `COMMITTEE-NOTES.md` | feature 10 in 5 lines: how it works, what breaks, how I'd know |
| `env.js` | where the live scripts find `.env` (`$INBOUND_ENV_FILE`, then this folder, then `../../.env`) |
| `.env.example` | every key name the project reads, no values |
| `*-live-<date>.json` | the raw read-backs each live check wrote (HubSpot record ids, made-up leads) |
| `RESULTS.md` | every live run, with its printed output |
| `score.js` | agreement between the rules and hand labels (`routed_to_by_hand` in `leads.csv`) |
| `*-workflow.json`, `workflow.json` | exported copies of the live workflows (`sla-workflow.json` = the watchdog, `decision-workflow.json` = rep decisions, `hygiene-workflow.json` = data hygiene, `funnel-workflow.json` = the funnel report, `handoff-workflow.json` = the outbound hand-off, `committee-workflow.json` = the buying committee) |

## Webhook key

The three webhooks that listen (routing `inbound-lead-demo`, rep decision `inbound-rep-decision`, outbound hand-off `outbound-reply-handoff`) need a shared secret in an `x-demo-key` header. The key lives in `.env` as **`INBOUND_DEMO_WEBHOOK_KEY`** (64 hex characters; never printed or committed). `deploy.py` puts only its SHA-256 into a "Check key" node right after each webhook; a missing or wrong key gets `401 { error: "missing or wrong x-demo-key header" }` and no HubSpot node runs. The exported `workflow.json`, `decision-workflow.json` and `handoff-workflow.json` hold a placeholder instead of the hash, and a test fails if a 64-hex string ever shows up in them. The `*_live.js` scripts send the header. To rotate it: change the value in `.env`, run `python3 deploy.py`.

Live, 24 Nov: a lead posted with no key and with a wrong key got 401 both times and was not written (a dry-run decision on its email answered 404), and a reject with no key and with a wrong key got 401 and left L05 unchanged (`replay_live.js` 14 of 14, `decision_live.js` 16 of 16 then 5 of 5). Live, 1 Dec: a reply with no key and with a wrong key got 401, and an outcome with no key got 401; none wrote (`handoff_live.js`).

The four test webhooks (watchdog, hygiene, funnel report, buying committee) belong to inactive workflows, so they don't listen; they run only as manual executions.

## Known limits

- The webhook key is one shared secret for every caller (no per-form keys, no rate limit), and a browser form can't hide it: a real site would post through its own server.
- SLA due times ignore business hours and weekends, so the watchdog escalates a Friday-evening lead an hour later.
- The watchdog reads at most 50 overdue and 50 recently completed tasks per run (newest due first), so a portal with more than 50 overdue tasks in one hour catches up over the next runs.
- The escalation and speed-to-lead markers are lines in the task body: a rep who deletes the line gets the task escalated again on the next run.
- Two people from a brand-new company submitting in the same second can still race to create two companies; `company_matches` reports it when it happens.
- HubSpot still auto-makes companies for competitor, student and junk domains while its setting is on. A team that lets automation own companies switches that setting off.
- Free portal, one user: queues are a field, not separate reps.
- The hygiene job reads at most 100 routed contacts and 100 companies per run, and on this portal it writes only to example.com companies (the portal also holds real ones).
- The funnel report reads at most 1,000 leads per run (10 search pages; it says `TRUNCATED`), and SLA hours are wall-clock.
- `route.js` does not treat "intern" as a student (the hygiene job does), so an intern with no company size goes to sdr; seen in the funnel data (F106, F178).
- First touch is "read, then write": two forms from the same new person within HubSpot's few-second search lag can both write it (`ATTRIBUTION-NOTES.md`).
- Outbound hand-off (`RULES.md`, "Not covered"): answer times are wall-clock, like the watchdog. One open hand-off per contact, and a contact's fields hold only its latest hand-off (the report reads the tasks for that reason). An `sdr`-owned hand-off contact who later fills a form is re-routed by the inbound rules, as an inbound `sdr` contact is today, so "first owner wins" holds for AE owners and company owners only. An inbound accept or reject on a contact with an open hand-off leaves the hand-off alone (unit-tested, not run live), and an inbound accept / reject can still be sent for an outbound-only contact in a rep queue.
- Buying committee (`RULES.md`, "Not covered"): roles are per contact, not per deal (HubSpot's free portal has no custom deal-contact label), so someone who champions one deal and blocks another holds both. The next step is the "wrong person" link: a hand-off reply that says "talk to Sam" should add Sam to the committee; today it only goes back to the agency. 100 open deals per run. The title rule knows only the hygiene job's words, an executive sponsor does not count as a decision maker, and the task marker is a line in the task body. The routing opens a deal per AE-queue form lead, so two people from one company who both ask for a demo make two deals (and two committee tasks). The title rule is not yet scored against hand labels.
- Hand-off: `out_of_office` replies are not stored (only the n8n execution shows them), so the report cannot count them. Two first replies from one new company seconds apart can make two companies (HubSpot search lag; the hygiene job merges them only when one of their contacts also came in by form, because it reads form contacts only; two outbound-only copies stay until someone merges them). A rep who rewrites a hand-off task's body takes it out of the watchdog (listed as unreadable); a failed watchdog run can create a second manager task; the watchdog's 50 open + 50 completed task reads per run are shared with the inbound side. A corrected outcome does not undo a `wrong_person` referral, and an outcome does not close the manager's escalation task.
- The routing workflow does not retry a HubSpot 429: in the three funnel seeds of 2 Dec, one post in 300 failed each time at 3 posts at once (the seed script now retries it once and fails the check above 2 retries). A real form post that hit the limit would get a 500 and be lost.
- Final review fixes of 2 Dec (a hand-off answered with no outcome no longer blocks the next reply; demo-only guards on outcomes and the watchdog; an appended reply no longer repeats the thread; stricter `received_at`) are unit-tested, and the hand-off live checks passed again with them on 2 Dec (13 of 13, then 24 of 24). The printed output in `RESULTS.md` is from 1 Dec, before them, and the inbound live checks were not run again after them (the inbound rule files did not change).

## License

MIT (`LICENSE`).
