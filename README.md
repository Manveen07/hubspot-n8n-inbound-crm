# HubSpot + n8n inbound CRM

An inbound lead CRM on HubSpot + n8n, built and live-tested on synthetic data.

- **88 unit tests** on the pure rule files (`node --test`, no dependencies).
- **Live checks, all passing** against a free HubSpot portal and a self-hosted n8n: routing, companies, deals and attribution 14 of 14 (live replay of 20 leads, three passes); SLA watchdog 13 of 13; rep accept / reject 16 of 16, then 5 of 5 after a watchdog run; data hygiene 20 of 20; funnel report 15 of 15.
- **Funnel run on 300 synthetic leads:** 300 leads → 214 MQL → 66 SQL → 54 deals → 16 won; SLA hit rate 74% (167 of 225). Does the lead score predict anything? 52% of 70+ MQLs were accepted by a rep against 7% of 0-44 (31/60 vs 3/43, one-sided Fisher p < 0.001). Caveat: the simulated reps were made likelier to accept high scores, so this shows the report can see an effect, not that the score works on real leads. For win rate there was not enough data (the bottom band closed 2 deals).

All data is made up (`leads.csv`, `hygiene-leads.csv`, and the 300 seeded leads in `funnel-leads.csv`; every company domain is on a reserved `example.com` subdomain). It has never handled real leads.

## What it does

A form lead comes in through an n8n webhook. Seven n8n workflows, all built from the code in this folder by `deploy.py`:

1. **Inbound routing, scoring, SLA tasks, dedupe.** The workflow scores the lead, picks one of 7 queues, and writes the contact to HubSpot with a first-touch task due by the queue's SLA. A resubmission is flagged as a duplicate and creates nothing new.
2. **Companies + account ownership.** One company per domain, one owning queue: a second person from an owned company lands with the same owner, linked to its company (company first, contact second, so HubSpot's auto-create doesn't make a second one).
3. **Deals pipeline.** An AE-queue lead opens one deal with an amount by segment, linked to contact and company; a replay creates no second deal.
4. **UTM capture + first/last-touch attribution.** First touch is never overwritten, last touch updates, bad UTMs are normalised (case, spaces, unknown source → `other`).
5. **SLA watchdog + speed to lead** (hourly; schedule off). Escalates first-touch tasks past their SLA once, and records minutes to first touch when a task is completed.
6. **Rep accept / reject with a reason** (webhook). A reject needs a reason and sends the lead back to SDR or nurture (with a recycle date) or disqualifies it, closing its open deal as lost. Same decision twice changes nothing.
7. **Data hygiene + data dictionary** (nightly; schedule off). Maps job titles to seniority and function, cleans country codes, merges duplicate companies, recycles nurture leads on their date, reports missing fields. Every field, who writes it and how you'd know it broke: `fields.md`.
8. **Funnel report** (weekly; schedule off). Reads the leads back and reports lead → MQL → SQL → deal → won by source, SLA hit rate per queue and conversion by score band. It writes nothing; its numbers were checked against an independent SQL recount (`funnel_recount.sql`). `funnel-report.html` is one run as a page.

Plus a setup workflow (creates the custom HubSpot fields) and a reset workflow (archives only the demo records, and stops before archiving anything if a search returns a record that is not on its list).

Rules in plain words: `RULES.md`. Feature plan: `PLAN.md`. Every live run, with its output: `RESULTS.md`. Each feature also has a 5-line note (how it works, what breaks, how I'd know): `*-NOTES.md`.

## Run it

Needs Node (tested on 24) and Python 3 (tested on 3.14; `deploy.py` uses the standard library only), an n8n instance with its API on, and a HubSpot portal (a free one works).

1. Unit tests, no setup: `npm test` (or `node --test`).
2. `cp .env.example .env` and fill it in: `N8N_URL`, `N8N_API_KEY`, a webhook key, and the id and name of an n8n "HubSpot App Token" credential (a HubSpot private app token with CRM read and write scopes). Leave the 7 workflow ids empty. The scripts also accept `INBOUND_ENV_FILE=/path/to/.env`.
3. `python3 deploy.py`. The first run creates the 7 workflows (inactive) and prints the 7 `INBOUND_WF_*_ID=...` lines to add to `.env`. Run it again: it pushes the code, checks the live code matches, keeps the watchdog, hygiene and funnel report inactive, activates the rep decision workflow, and rewrites the exported `*workflow.json` files (with a placeholder credential, no instance ids).
4. Then follow the steps below: setup once, then the live checks.

### Live checks, step by step

After `python3 deploy.py` (above). The workflows that don't listen on a webhook run as manual executions (from the n8n editor, or through n8n's MCP server as here); the `*_live.js` scripts read them back through the n8n API.

1. Run the setup workflow once (creates the custom fields `routed_to`, `lead_score`, `routing_reason`, `last_submission_id`, `account_queue`, `minutes_to_first_touch`, the 8 `first_touch_*` / `last_touch_*` fields, and the rep decision fields `rep_decision`, `rejection_reason`, `accepted_at`, `rejected_at`, `recycle_date`, `decision_queue`, `decision_note`, and the hygiene fields `title_seniority`, `title_function`, `recycled_at`).
2. Publish the routing workflow, then `node replay_live.js`.
3. Watchdog: `node watchdog_live.js plan`, run each printed body in order as a manual execution of the watchdog's "Test run" trigger, then `node watchdog_live.js check real=<id> w1=<id> ...` with the execution ids.
4. Rep decisions: `node decision_live.js run`, then one manual watchdog run (body `{}`) and `node decision_live.js watchdog <execution id>`.
5. Data hygiene: `node hygiene_live.js prep`, then three manual executions of the hygiene workflow's "Test run" trigger (the printed seed body, then `{}`, then `{}` again), then `node hygiene_live.js check seed=<id> h1=<id> h2=<id>`.
6. Funnel report: after a reset, `node funnel_live.js seed` (300 leads, about 8 minutes), `node funnel_live.js simulate` (134 rep decisions; writes the four bodies to `/tmp/funnel-bodies.json`), then four manual executions: the watchdog's "Test run" with `complete`, the funnel report's "Test run" with `close`, `r1`, and `r2`; then `node funnel_live.js check complete=<id> close=<id> r1=<id> r2=<id>` and `node funnel_page.js`.
7. To start again from clean, run the reset workflow: it archives only the demo emails and domains from `leads.csv`, `hygiene-leads.csv` and `funnel-leads.csv`, 100 emails and 30 domains per search, and stops before archiving anything if a search returns a record that is not on its list (HubSpot keeps archived records restorable for 90 days).

## Files

| File | What it is |
|---|---|
| `route.js` | the routing, scoring, company, deal and UTM attribution rules: pure functions, no I/O |
| `glue.js` | n8n glue: reads the form and HubSpot lookups, calls `route.js`, shapes every write |
| `deploy.py` | builds the 7 n8n workflows from this folder and pushes them (ids, credential and keys from `.env`; creates a missing workflow and prints its id); checks the live code matches, that the watchdog, the hygiene job and the funnel report are still inactive and that the rep decision workflow is active with no schedule |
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
| `route.test.js` | 21 offline tests for routing, including the rejection hold and the open-deal rule (`node --test` runs all seven test files: 88) |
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
| `funnel-report.html` | the 24 Nov run as a page: one screen first, detail behind "read more" |
| `FUNNEL-NOTES.md` | feature 8 in 5 lines: how it works, what breaks, how I'd know |
| `webhook_key.js` | the shared-secret check on the two webhooks that listen (a pure-JS SHA-256 and `keyOk`) |
| `webhook_key.test.js` | 4 offline tests: SHA-256 = node:crypto, right / missing / wrong key, and in both workflows a keyless request reaches only a 401 |
| `replay.js` | offline replay: predicts queues, companies, deals, tasks and first/last touch for `leads.csv` |
| `replay_live.js` | live replay: posts all 20 leads three times to the webhook (pass 2 with new UTMs for 5 of them) and checks HubSpot's answers against the offline prediction |
| `ATTRIBUTION-NOTES.md` | feature 4 in 5 lines: how it works, what breaks, how I'd know |
| `exports.test.js` | 1 offline test: the 7 exported workflows carry the placeholder credential and no n8n node or webhook ids |
| `env.js` | where the live scripts find `.env` (`$INBOUND_ENV_FILE`, then this folder, then `../../.env`) |
| `.env.example` | every key name the project reads, no values |
| `*-live-<date>.json` | the raw read-backs each live check wrote (HubSpot record ids, made-up leads) |
| `RESULTS.md` | every live run, with its printed output |
| `score.js` | agreement between the rules and hand labels (`routed_to_by_hand` in `leads.csv`) |
| `*-workflow.json`, `workflow.json` | exported copies of the live workflows (`sla-workflow.json` = the watchdog, `decision-workflow.json` = rep decisions, `hygiene-workflow.json` = data hygiene, `funnel-workflow.json` = the funnel report) |

## Webhook key

The two webhooks that listen (routing `inbound-lead-demo`, rep decision `inbound-rep-decision`) need a shared secret in an `x-demo-key` header. The key lives in `.env` as **`INBOUND_DEMO_WEBHOOK_KEY`** (64 hex characters; never printed or committed). `deploy.py` puts only its SHA-256 into a "Check key" node right after each webhook; a missing or wrong key gets `401 { error: "missing or wrong x-demo-key header" }` and no HubSpot node runs. The exported `workflow.json` / `decision-workflow.json` hold a placeholder instead of the hash, and a test fails if a 64-hex string ever shows up in them. The `*_live.js` scripts send the header. To rotate it: change the value in `.env`, run `python3 deploy.py`.

Live, 24 Nov: a lead posted with no key and with a wrong key got 401 both times and was not written (a dry-run decision on its email answered 404), and a reject with no key and with a wrong key got 401 and left L05 unchanged (`replay_live.js` 14 of 14, `decision_live.js` 16 of 16 then 5 of 5).

The three test webhooks (watchdog, hygiene, funnel report) belong to inactive workflows, so they don't listen; they run only as manual executions.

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

## License

MIT (`LICENSE`).
