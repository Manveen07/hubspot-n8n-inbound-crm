# Live test results

Every live check, run by run, with the output as printed. All data is synthetic (see `README.md`). Each run used the scripts in this folder against a free HubSpot portal and a self-hosted n8n; `*-live-<date>.json` holds the raw read-backs of each run.

## Result, 22 Nov 2026

8 of 8 checks passed:

```
PASS  all 40 posts answered 200
PASS  live queue, score, company action = offline for 20/20
PASS  pass 1: 20 contacts, 15 companies, 12 deals, 14 tasks
PASS  pass 2: 0 new contacts
PASS  pass 2: 0 companies, 0 deals, 0 tasks created
PASS  pass 2: 20/20 flagged duplicate
PASS  pass 2: exactly 1 company per business domain
PASS  bad input gets 400
info  HubSpot auto-made a company for: L06, L08, L20
```

The first live run failed one check: HubSpot's default "create a company for every new email domain" setting made a second company for every domain, because the workflow saved the contact before its company. Fix: company first, contact second (see `RULES.md`).

## Result, 23 Nov 2026 (feature 4: UTM attribution)

13 of 13 checks passed, after a reset to a clean portal. The replay now posts the 20 leads three times: pass 1 with the UTMs in `leads.csv`, pass 2 with 5 leads back from a new channel (L01 "LinkedIn " / "Paid Social", L05 fb, L09 direct, L12 Bing, L14 tiktok), pass 3 with pass 2's payloads again so the workflow's own contact search reads back what HubSpot stored.

```
PASS  all 60 posts answered 200
PASS  live queue, score, company action = offline for 20/20
PASS  pass 1: 20 contacts, 15 companies, 12 deals, 14 tasks
PASS  pass 2: 0 new contacts
PASS  pass 2: 0 companies, 0 deals, 0 tasks created
PASS  pass 2: 20/20 flagged duplicate
PASS  pass 2: exactly 1 company per business domain
PASS  bad input gets 400
PASS  pass 3: 0 new contacts, nothing created, 20/20 duplicate
PASS  attribution: first + last touch in HubSpot after pass 1 = offline for 20/20
PASS  attribution: pass 2 sent no first-touch write for 20/20
PASS  attribution: first touch in HubSpot unchanged after pass 2 for 20/20
PASS  attribution: last touch in HubSpot = pass 2's normalised UTMs for 20/20 (5 changed channel)
info  HubSpot auto-made a company for: L06, L08, L20
```

Read back from HubSpot: L01 first touch `google / cpc / routing_q4`, last touch `linkedin / paid_social / retarget_q1`; L09 last touch `direct` with medium and campaign cleared. HubSpot returns a cleared field as `""` and a never-set one as `null`, so anything reading these fields treats both as blank.

## Result, 23 Nov 2026 (feature 5: SLA watchdog + speed to lead)

After a reset and a live replay (13 of 13 checks passed again, 15 tasks), 13 of 13 watchdog checks passed. The workflow is inactive, so its webhook doesn't listen and n8n's REST API has no "run" call: each run was a manual execution of its "Test run" trigger through n8n's MCP server, and `watchdog_live.js` read the 7 executions back from the n8n REST API by id. To test the SLA without waiting hours, a test run can pass `now` (the watchdog acts as if it were that time); the hourly schedule always uses the real clock. Completing tasks used the same test trigger (`complete_task_ids`), which sets the task status to COMPLETED the way a rep's click does; HubSpot filled in the completion time itself.

```
run   real SLA watchdog 2026-11-23T17:56:48.809Z: 0 overdue first-touch tasks, 0 escalated now, 0 already escalated; 0 completed, 0 speed-to-lead recorded.
run   w1  SLA watchdog 2026-11-23T22:56:39.197Z (test clock): 12 overdue first-touch tasks, 12 escalated now, 0 already escalated; 0 completed, 0 speed-to-lead recorded.
run   w2  SLA watchdog 2026-11-23T22:56:39.197Z (test clock): 12 overdue first-touch tasks, 0 escalated now, 12 already escalated; 0 completed, 0 speed-to-lead recorded.
run   w3  SLA watchdog 2026-11-23T22:56:39.197Z (test clock): 11 overdue first-touch tasks, 0 escalated now, 11 already escalated; 2 completed, 2 speed-to-lead recorded (median 4 min).
run   w4  SLA watchdog 2026-11-23T22:56:39.197Z (test clock): 11 overdue first-touch tasks, 0 escalated now, 11 already escalated; 2 completed, 0 speed-to-lead recorded.
PASS  7 watchdog runs: manual executions of the watchdog workflow, all succeeded
PASS  watchdog workflow is inactive (hourly schedule off)
PASS  real clock: 0 of the demo tasks overdue, 0 escalated
PASS  test clock +5h: 12 tasks with a 1h/4h SLA escalated, 3 with 24h/48h not
PASS  run again: 0 new escalations, 12 already escalated
PASS  read-back: the 12 are HIGH with exactly 1 escalation marker
PASS  read-back: the 3 not due keep the routing priority and have no marker
PASS  complete: L09 + L07 tasks marked done
PASS  speed to lead: 2 recorded, on the 2 completed tasks
PASS  speed to lead: minutes_to_first_touch in HubSpot = task completed - task created, for 2/2
PASS  speed to lead: the other 13 contacts have no minutes_to_first_touch
PASS  run again: 0 new speed-to-lead records, 0 new escalations
PASS  every watch run left one summary line
info  minutes to first touch: L09 4 min, L07 4 min
info  non-demo tasks escalated: none
```

The 4 minutes are test time (the tasks were completed about 4 minutes after the replay made them), not a claim about any rep.

**The hourly schedule is off.** Turning it on means the watchdog changes task priorities in HubSpot every hour without anyone watching, which is the owner's call. To switch it on: publish "Inbound CRM: SLA watchdog" in n8n and remove the inactive check in `deploy.py`'s `push()`.

## Result, 23 Nov 2026 (feature 6: rep accept / reject)

After a reset and a live replay (13 of 13 checks passed again), 15 of 15 decision checks passed, then 5 of 5 after one watchdog run. The rep decision workflow is active (webhook only, no schedule), so `decision_live.js` posts to it directly; the read-back is a `dry_run` decision, which reads the contact, its deals and its tasks from HubSpot by id and writes nothing.

```
run   L03  accept: enterprise_ae -> enterprise_ae
run   L09  accept: enterprise_ae -> enterprise_ae
run   L01  reject (not_the_buyer): midmarket_ae -> sdr
run   L07  reject (bad_timing): sdr -> nurture
run   L04  reject (no_budget): smb_ae -> nurture
run   L12  reject (spam_or_competitor): smb_ae -> disqualified
run   no_reason       400 reason required on reject: one of not_the_buyer, no_budget, bad_timing, too_small, duplicate, spam_or_competitor
run   unknown_reason  400 unknown reason "too_expensive": one of not_the_buyer, no_budget, bad_timing, too_small, duplicate, spam_or_competitor
run   unknown_contact 404 no contact with that email or id
run   nurture         409 contact is routed to nurture, not to a rep: nothing to accept or reject
PASS  accept L03 + L09: 200, first-touch task completed, deal left open
PASS  reject L01 not_the_buyer: 200, midmarket_ae -> sdr, deal closed lost, new SDR task
PASS  reject L07 bad_timing: 200, sdr -> nurture, recycle date +90 days
PASS  reject L04 no_budget: 200, smb_ae -> nurture, recycle date +180 days, deal closed lost
PASS  reject L12 spam_or_competitor: 200, smb_ae -> disqualified, deal closed lost
PASS  reject with no reason -> 400, unknown reason -> 400
PASS  contact that doesn't exist -> 404; nurture contact (L02, never with a rep) -> 409
PASS  resend 3 decisions (L03, L01, L07 by contact id): 200, nothing changed, nothing written
PASS  read-back L03 + L09: accept, accepted_at, IN_PROGRESS, SQL or later, decision_queue, task COMPLETED, deal still open
PASS  read-back L01: reject not_the_buyer, routed_to sdr, OPEN, note, deal closedlost with reason, AE task done, 1 open SDR task
PASS  read-back L07: reject bad_timing, nurture, BAD_TIMING, recycle date, note, SDR task done
PASS  read-back L04: reject no_budget, nurture, BAD_TIMING, recycle date, deal closedlost
PASS  read-back L12: reject spam_or_competitor, disqualified, UNQUALIFIED, no recycle date, deal closedlost
PASS  read-back L05 after the two 400s: no decision fields, still smb_ae / NEW, deal open, task open
PASS  read-back: lifecycle never moved backward (6/6: accept = forward to SQL or kept if past it, reject = unchanged)
info  lifecycle before -> after: L03 opportunity -> opportunity, L09 opportunity -> opportunity, L01 opportunity -> opportunity, L07 lead -> lead, L04 opportunity -> opportunity, L12 opportunity -> opportunity
info  recycle dates: L07 2027-02-21, L04 2027-05-22; L01's new SDR task 430111787769

run   SLA watchdog 2026-11-23T18:39:25.993Z: 0 overdue first-touch tasks, 0 escalated now, 0 already escalated; 6 completed, 6 speed-to-lead recorded (median 3 min).
PASS  watchdog: one manual execution of the watchdog workflow, succeeded; workflow still inactive
PASS  speed to lead: recorded for the tasks of the 2 accepted leads (L03, L09)
PASS  speed to lead: recorded for the 4 rejected leads' completed tasks too (a reject is a first touch)
PASS  speed to lead: minutes_to_first_touch in HubSpot = the watchdog's minutes, for L03 and L09
PASS  L01's new SDR task: watched, not overdue, not escalated
info  minutes to first touch: L03 3, L09 3, L01 4, L07 3, L04 4, L12 3
```

The first live run failed 2 checks, and the check was wrong, not the workflow: it expected an accepted AE lead to read `salesqualifiedlead`, but HubSpot's default setting had already moved every contact with a linked deal to `opportunity`, which is past SQL, so accept rightly sent no lifecycle. The check now compares against what the contact held before the decision, and `RULES.md` says to count handoffs with `rep_decision`, not lifecycle. The minutes are test time (decisions sent about 3 minutes after the replay), not a claim about any rep.

## Result, 24 Nov 2026 (feature 7: data hygiene + routing respects a rejection)

20 of 20 hygiene checks passed after a reset and a live replay (13 of 13 again). The hygiene workflow is inactive, so each run was a manual execution of its "Test run" trigger through n8n's MCP server, read back by `hygiene_live.js` from the n8n REST API. The test data: the 20 leads, 7 messy ones (`hygiene-leads.csv`; H01 and H02 from one new company posted at the same moment), 5 rep rejects and 5 new forms from the rejected leads; a seed run then planted what HubSpot's auto-create and a CSV import leave behind (2 bare copies of existing companies, 3 country names, a lost first touch, one recycle date moved to yesterday).

```
run   seed Data hygiene test seed: 2 duplicate companies made, 5 contacts set
run   h1   Data hygiene 2026-11-23T19:51:18.658Z: 27 contacts, 27 companies checked; 27 titles mapped, 3 countries fixed (1 unknown: EUROPE); 3 duplicate domains (3 merged, 0 report only); 1 recycled to sdr; missing: first_touch_source 1, jobtitle 2, country 1.
run   h2   Data hygiene 2026-11-23T19:51:37.069Z: 27 contacts, 24 companies checked; 0 titles mapped, 0 countries fixed (1 unknown: EUROPE); 0 duplicate domains (0 merged, 0 report only); 0 recycled to sdr; missing: first_touch_source 1, jobtitle 2, country 1.
PASS  prep: 7 messy leads posted, all 200, queue + score = offline route()
PASS  prep: country cleaned at the door (United Kingdom, uk -> GB; usa -> US; Deutschland -> DE); Europe left for the report
PASS  prep: 5 rejects answered 200 and moved the lead (bad_timing, no_budget, too_small -> nurture; spam -> disqualified; not_the_buyer -> sdr)
PASS  rejected lead + high-intent form: L05_calm, L12, L14, L15 stay where the reject put them; 0 AE queues, 0 tasks, 0 deals
PASS  bad_timing + a buying signal: L05 back to smb_ae (its company's owner) with a first-touch task
PASS  3 hygiene runs: manual executions of the hygiene workflow, all succeeded; workflow inactive (nightly schedule off)
PASS  seed: 2 HubSpot-style copies made, 5 contacts set
PASS  titles: seniority + function in HubSpot = my labels for 27/27
PASS  countries: usa -> US, sweden -> SE, Nigeria -> NG; the other 24 unchanged
PASS  countries: Europe is not written, and is listed as unknown
PASS  duplicates found = kestrel-analytics.example.com, lumen-health.example.com, northwind-freight.example.com (L06, L08, L20's HubSpot-made companies are one per domain, not duplicates)
PASS  merge: all safe, kept the oldest, archived the copies; 1 company per demo domain remains
PASS  merge: 26/26 contacts with a company still linked, to the kept one; 1 deals moved
PASS  missing-field report (demo contacts): first_touch_source 1, jobtitle 2, country 1, every other field 0
PASS  missing-field report: the run's counts = my recount of what HubSpot holds
PASS  recycle: L10 (too_small, recycle date yesterday) -> sdr, OPEN, recycle date cleared, recycled_at set, 1 open [sdr] first-touch task
PASS  recycle: L12 (no_budget, recycle date not reached) left in nurture with its date
PASS  held leads after the runs: L12 nurture, L14 disqualified, L15 sdr, L05 smb_ae
PASS  run again: 0 changes (0 contact or company writes, 0 merges, 0 recycles, 0 tasks)
PASS  every hygiene run left one summary line
info  race: H01 + H02 made 2 companies for one domain (both searches missed the other's write)
```

The race in the known limits below happened live: H01 and H02, posted at the same moment, each made a Kestrel Analytics company, and the hygiene run merged them (1 contact and 1 deal moved to the kept one). After this run, a fresh reset and replay passed 13 of 13, and `decision_live.js` passed 15 of 15 and then 5 of 5 after a watchdog run, so features 1-6 still hold with the new routing check.

**The first live run failed, and it wrote where it shouldn't have.** The company search read the oldest 100 companies in the portal, and this test portal holds more than 100 real ones from outside the project. So the demo companies fell outside the batch, the run found 0 duplicates, and it rewrote the country on 44 real companies ("United States" → "US"). All 44 were put back to their exact old values the same hour (a one-off restore node, checked 44/44, then removed). The fix has two layers: the job now looks only at companies linked to routed contacts plus their same-domain copies, and `plan()` never writes a company outside example.com, with a unit test that plants a real company and checks it is left alone.

**The nightly schedule is off.** Switching it on means the job edits contacts and archives companies in HubSpot every night without anyone watching, which is the owner's call. To switch it on: publish "Inbound CRM: data hygiene" in n8n and remove the hygiene inactive check in `deploy.py`'s `push()`.

## Result, 24 Nov 2026 (feature 8: funnel report)

15 of 15 checks passed, after a reset. 300 synthetic leads (`funnel-leads.csv`, seed 20261124) went through the live routing webhook, 134 rep decisions through the live decision webhook, 38 first touches through the watchdog's test path and 36 deal outcomes through the report's test path; then the report ran twice as manual executions. Its numbers equal an independent recount written in SQL (`funnel_recount.sql`) from the generator's ground truth.

```
run   Funnel report 2026-11-25T10:02:56.280Z (since 2026-11-18T10:02:56.280Z): 300 leads -> 214 MQL -> 66 SQL -> 54 deals -> 16 won; SLA hit rate 74% (167/225); score predicts MQL->SQL: higher; excluded non-demo: 0.
run   Funnel report 2026-11-25T10:02:56.280Z (since 2026-11-18T10:02:56.280Z): 300 leads -> 214 MQL -> 66 SQL -> 54 deals -> 16 won; SLA hit rate 74% (167/225); score predicts MQL->SQL: higher; excluded non-demo: 1.
run   Funnel test path: 36 demo deals moved, 0 already there, 0 refused; SLA watchdog test: marked 38 tasks completed
PASS  seed: 300 posts answered 200
PASS  seed: live queue + score = offline route() for 300/300; company action too (2 found HubSpot's auto-made company)
PASS  seed: 141 deals, 233 first-touch tasks = offline
PASS  seed: 300 new contacts, 0 flagged duplicate
PASS  simulate: 134 rep decisions answered 200 and moved each lead where RULES.md says
PASS  test runs: complete (watchdog) + close (funnel test path) + 2 reports, manual executions, all succeeded; both workflows inactive (schedules off)
PASS  first touches: 38 tasks completed through the watchdog's test path
PASS  deals: 36 demo deals moved to closed won / lost, 0 refused
PASS  scope: the search found the 300 synthetic leads, read all 300, none truncated
PASS  report = independent SQL recount of the ground truth (stages, sources, SLA per queue, score bands, rejections, recycle queue, queues)
PASS  per lead: score, first-touch source, SQL and won in HubSpot = the plan for 300/300
PASS  SLA assumption holds: every completed first touch was done inside its SLA (the live run took minutes)
PASS  planted non-demo record: not counted (r2 excluded 1; r1 excluded 0)
PASS  second run: identical numbers
PASS  report runs made 0 writes (only search and batch-read nodes ran)
info  score: MQL->SQL Yes: 70+ 52% (31/60) vs 0-44 7% (3/43), one-sided Fisher p < 0.001.
info  score: win rate Not enough data: 70+ n=22, 0-44 n=2 (need 10 in each).
info  HubSpot calls: {"complete":1,"close":4,"r1":18,"r2":18,"seed":2107,"decisions":710,"total":2858}
```

Headline (synthetic data): 300 leads → 214 MQL (71%) → 66 SQL (31% of MQL) → 54 deals → 16 won (30% of deals). SLA hit rate 74% overall (167 of 225 decided; 8 partnership tasks still pending). **Does the score predict anything?** For rep acceptance, yes on this data: 52% of 70+ MQLs were accepted against 7% of 0-44 (one-sided Fisher p < 0.001). For win rate, not enough data: the bottom band closed 2 deals. The simulated reps were made likelier to accept high scores, so this shows the report can see an effect, not that the score works on real leads. The SLA misses are tasks left open: the report's test clock was 30 hours after the last lead, and every completion happened minutes after its form.

The planted record is a fake contact passed to the report's test path and injected into the read (never written anywhere); the guard dropped it and every number stayed the same. The second report run made the same numbers and ran only search and batch-read nodes.

Same day, after resets, the earlier live checks still pass with this build: replay 13 of 13 (three times), watchdog 13 of 13, decisions 15 of 15 then 5 of 5, hygiene 20 of 20. Two fixes from feature 7 went in: a lifted or recycled lead rejected for the same reason again is a new decision (live: L05 lifted, re-rejected `bad_timing`, moved to nurture with its new deal closed lost, and the resend answered "already recorded"), and a lifted lead opens a new deal whenever it has no open deal, read by association (live: L05 got one). `hygiene_live.js`'s missing-field comparison depended on the order HubSpot returns contacts; it now ignores key order (the run's counts were right both times).

The first run of the rewritten reset stopped itself: its guard expected every contact on example.com, but L02's made-up address is `not.a.real.lead.l02@gmail.com`. Nothing was archived. Contacts are now matched against the exact demo email list, and companies against the exact domain list plus example.com.

**The weekly schedule is off.** Switching it on only reads HubSpot, but it is still the owner's call. To switch it on: publish "Inbound CRM: funnel report" in n8n and remove the funnel inactive check in `deploy.py`'s `push()`.

## Blind review of the routing (23 Nov 2026)

A fresh Claude reviewer that never saw `RULES.md` or the code routed the 20 leads from the table alone, given only one-line queue meanings (no size cut-offs): `reviewer-labels.csv`. The rules agreed with it on 18 of 20; after the L13 fix they agree on **19 of 20**. These are AI labels, not hand labels; `routed_to_by_hand` stays empty for a human labeller.

- L08 (student, thesis): reviewer disqualified, rules nurture. Kept: nurture costs nothing (no task) and students become buyers.
- L13 (office manager at 40 staff, "my boss asked me to find out more"): reviewer sdr, rules nurture. The reviewer was right: someone gathering facts for a decision-maker is a buyer signal, so a person should follow up. **Fixed 23 Nov**: a small, low-intent lead whose message says they are researching for a decision-maker now goes to SDR (`RULES.md` check 11). It is not a buying signal, so it never reaches an AE queue. Live replay after the fix (23 Nov, clean portal): 13 of 13 checks passed; pass 1 now makes 15 tasks (L13's SDR task) and L13 routes to `sdr` live.
