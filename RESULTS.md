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

## Result, 1 Dec 2026 (feature 9: outbound reply hand-off)

13 of 13 reply checks passed, then 24 of 24 outcome, watchdog and report checks. The agency is made up ("Wrenhollow Outbound"), and so are its 24 replies (`handoff-replies.csv`: 3 campaigns, every label, a resend of R01's reply, one personal gmail address, two out-of-office).

Two runs, both on 1 Dec. **Live A:** `deploy.py` created the 8th workflow, "Inbound CRM: outbound reply hand-off", and pushed all 8 (live code matches, no export drift). The setup run (execution 339617) answered 201 for the 12 new contact fields, 409 for the 24 that already existed, and 200 twice for the two option lists it extends (`routed_to`, `decision_queue` gain `sales_manager` and `agency`); no record file keeps the setup run, so these counts are from its n8n execution. Then a reset, `replay_live.js` 14 of 14, and `handoff_live.js run` 13 of 13. **Live B:** a reset, `replay_live.js` 14 of 14, `handoff_live.js run` 13 of 13 again (the same lines as Live A, so the record holds this one), then `handoff_live.js outcomes`, six manual executions (watchdog `complete` 340993, `w1` 340994, `w2` 340995, `read` 340998; funnel report `r1` 341008, `r2` 341035) and `handoff_live.js check`. The hand-off workflow is active (webhook only, no schedule); the watchdog and the funnel report stayed inactive. The test clock for the watchdog and the report was 5 hours after the run's clock; each reply's made-up `received_at` is 10 to 300 minutes before that clock. Record: `handoff-live-2026-12-01.json`.

`handoff_live.js run` (6 bad requests, the 24 replies twice, then a dry-run read-back per email):

```
run   no key             401 missing or wrong x-demo-key header
run   wrong key          401 missing or wrong x-demo-key header
run   no reply_id        400 reply_id required
run   unknown label      400 label must be one of positive, info_request, wrong_person, neutral, negative, unsubscribe, out_of_office
run   not a demo record  400 demo portal: email must be on example.com
run   thread not a list  400 thread must be a list
run   R01  200 kl-r-0001: hand-off to enterprise_ae (size)
run   R02  200 kl-r-0002: hand-off to midmarket_ae (size)
run   R03  200 kl-r-0003: hand-off to smb_ae (size)
run   R04  200 kl-r-0004: hand-off to sdr (size unknown)
run   R05  200 kl-r-0005: hand-off to midmarket_ae (contact)
run   R06  200 kl-r-0006: hand-off to enterprise_ae (company)
run   R07  200 kl-r-0007: hand-off to smb_ae (size)
run   R08  200 kl-r-0008: hand-off to midmarket_ae (size)
run   R09  200 kl-r-0009: hand-off to enterprise_ae (size)
run   R10  200 kl-r-0010: added to the open hand-off of smb_ae
run   R11  200 kl-r-0011: hand-off to midmarket_ae (company)
run   R12  200 kl-r-0012: hand-off to sdr (size unknown)
run   R13  200 kl-r-0013: hand-off to smb_ae (size)
run   R14  200 kl-r-0014: hand-off to sdr (contact)
run   R15  200 kl-r-0015: hand-off to sdr (size unknown)
run   R16  200 kl-r-0016: wrong person, referral task for the agency
run   R17  200 kl-r-0017: wrong person, referral task for the agency
run   R18  200 kl-r-0018: negative, note only, agency do-not-contact
run   R19  200 kl-r-0019: negative, note only, agency do-not-contact
run   R20  200 kl-r-0020: unsubscribe, note only, agency do-not-contact
run   R21  200 kl-r-0021: added to the open hand-off of smb_ae
run   R22  200 ignored
run   R23  200 ignored
run   R24  200 kl-r-0001 already stored; nothing written
PASS  6 bad requests: 401, 401, 400, 400, 400, 400, and no answer carries written
PASS  pass 1: 24/24 answered 200, status and queue = offline replay
PASS  R22 and R23 answered ignored, each with its reply_id and label (pass 1 and 2)
PASS  14 hand-off tasks: expected subjects, due = received + answer time, priority MEDIUM (LOW for neutral)
PASS  2 referral tasks
PASS  19 notes created, 2 appended (R10's text is in R03's note)
PASS  12 companies created, 0 for the gmail reply (R12 answered handoff, queue sdr)
PASS  R05/R07/R14/R17: routed_to, lead_score, last_submission_id in the read-back = before
PASS  the 15 new contacts have no last_submission_id
PASS  R18, R19, R20, R21 have agency_do_not_contact = true
PASS  R22: no contact exists (read-back answers handoff, write false, no stored contact)
PASS  read-back: every email with a stored reply answers duplicate with its contact; no read-back wrote
PASS  pass 2: 24/24 duplicate or ignored; read-back = after pass 1 (16 tasks, 19 notes, 21 log lines)
```

R05, R07, R14 and R17 are inbound leads from `leads.csv` who later replied to the agency: they kept their inbound queue, score and submission id. R22 and R23 are out-of-office replies, so R22 (a new person) has no contact at all.

`handoff_live.js outcomes` (5 bad outcomes, 6 outcomes, the same 6 again, and one inbound decision to show the old path still answers; it then printed the six bodies for the manual runs, left out here and kept in the record under `outcomes.bodies`):

```
run   unknown outcome    400 outcome must be one of worked, meeting_booked, not_a_fit, wrong_person, already_in_pipeline, no_response_from_prospect
run   missing reason     400 reason required for not_a_fit
run   wrong handoff_id   409 no hand-off kl-r-9999 on this contact
run   unknown contact    404 no contact with that email or id
run   no key             401
run   R01  200 meeting_booked: hand-off kl-r-0001 closed
run   R02  200 worked: hand-off kl-r-0002 closed
run   R03  200 not_a_fit: hand-off kl-r-0003 closed
run   R09  200 wrong_person: hand-off kl-r-0009 closed, referral task for the agency
run   R05  200 already_in_pipeline: hand-off kl-r-0005 closed
run   R13  200 no_response_from_prospect: hand-off kl-r-0013 closed
again R01  200 already recorded: meeting_booked at 2026-12-01T19:10:43.202Z; nothing changed
again R02  200 already recorded: worked at 2026-12-01T19:10:45.659Z; nothing changed
again R03  200 already recorded: not_a_fit at 2026-12-01T19:10:48.745Z; nothing changed
again R09  200 already recorded: wrong_person at 2026-12-01T19:10:51.086Z; nothing changed
again R05  200 already recorded: already_in_pipeline at 2026-12-01T19:10:55.063Z; nothing changed
again R13  200 already recorded: no_response_from_prospect at 2026-12-01T19:10:57.548Z; nothing changed
run   L03 dry-run accept: 200 accept: enterprise_ae -> enterprise_ae
```

`handoff_live.js check complete=340993 w1=340994 w2=340995 read=340998 r1=341008 r2=341035` (it also printed the inbound `SLA watchdog` summary line of w1 and w2; the record does not keep those two lines, so they are left out here):

```
run   w1  Hand-off watchdog 2026-12-02T00:05:59.255Z (test clock): 5 overdue hand-offs, 5 escalated now (5 manager tasks), 0 already escalated; 7 answered, 7 first answers recorded (median 25 min); 0 unreadable.
run   w2  Hand-off watchdog 2026-12-02T00:05:59.255Z (test clock): 5 overdue hand-offs, 0 escalated now (0 manager tasks), 5 already escalated; 7 answered, 0 first answers recorded; 0 unreadable.
run   r1  Outbound 21 replies, 14 hand-offs: 6 answered in time, 1 late, 5 open and overdue, 2 pending (in time 50%); median 25 min to first answer; 3 referrals; excluded non-demo: 0.
run   r1  Inbound vs outbound, same window: inbound 19 leads, 14 MQL, first touch inside the SLA 0% (median n/a); outbound 21 replies, 14 hand-offs, first answer inside the deadline 50% (median 25 min).
PASS  5 bad outcomes: unknown outcome 400, missing reason 400, wrong handoff_id 409, unknown contact 404, no key 401; none wrote
PASS  6 outcomes stored (200, changed, contact written)
PASS  6 rep tasks completed by them, each its own hand-off's
PASS  1 referral task, from R09's wrong_person
PASS  6 resends: 200, changed false, nothing written
PASS  R05: rep_decision, decision_queue, routed_to unchanged by its outcome
PASS  inbound accept for L03 (dry run): 200, the inbound shape (decision + deal_updates, no outcome)
PASS  6 test runs: manual executions, all succeeded (complete, w1, w2, read of the watchdog; r1, r2 of the funnel report)
PASS  complete: R08's rep task marked done
PASS  w1: escalated exactly R04, R06, R07, R11, R12, 5 manager tasks
PASS  read-back: the 5 are HIGH with one marker ending "priority was MEDIUM)."
PASS  read-back: R14, R15 still LOW, no marker
PASS  w2: escalated 0, created 0
PASS  7 first answers recorded; minutes_to_first_answer = completed - received for 7/7
PASS  inbound part of both watchdog summaries still starts "SLA watchdog "
PASS  non-demo hand-off tasks touched: none
PASS  report: outbound totals = the SQL recount (median minutes to first answer included)
PASS  report: every campaign row = the SQL recount (3 campaigns)
PASS  report: R12's hand-off is in revops-leaders (3 hand-offs); scope counted 19, excluded_non_demo 0
PASS  report: r1 = r2 (outbound section and inbound keys)
PASS  report: r1 and r2 made 0 writes (only search and batch-read nodes ran)
PASS  funnel guard: R05, R07, R14, R17 are in the inbound rows
PASS  funnel guard: none of the 15 outbound-only contacts is an inbound row or has a last_submission_id
PASS  watchdog and funnel workflows are inactive (schedules off)
info  non-demo hand-off tasks touched: none
```

The report's outbound section from r1, as tables. The record keeps the outbound section r1 returned but not its Markdown, so this is `outboundMarkdown()` from `handoff.js` (the function the workflow runs) applied to that saved section:

| Campaign | Replies | Positive | Info request | Neutral | Wrong person | Negative | Unsubscribe | Hand-offs | Answered in time | Median min to first answer | Referrals |
|---|---|---|---|---|---|---|---|---|---|---|---|
| logistics-ops-q4 | 8 | 8 | 0 | 0 | 0 | 0 | 0 | 8 | 4/8 (50%) | 35 | 0 |
| revops-leaders | 8 | 0 | 4 | 0 | 2 | 2 | 0 | 3 | 1/3 (33%) | 25 | 3 |
| founder-led-sales | 5 | 0 | 0 | 3 | 0 | 0 | 2 | 3 | 1/1 (100%) | 25 | 0 |
| all | 21 | 8 | 4 | 3 | 2 | 2 | 2 | 14 | 6/12 (50%) | 25 | 3 |

| Campaign | Worked | Meeting booked | Not a fit | Wrong person | Already in pipeline | No response from prospect | Answered, no outcome |
|---|---|---|---|---|---|---|---|
| logistics-ops-q4 | 1 | 1 | 1 | 0 | 1 | 0 | 1 |
| revops-leaders | 0 | 0 | 0 | 1 | 0 | 0 | 0 |
| founder-led-sales | 0 | 0 | 0 | 0 | 0 | 1 | 0 |
| all | 1 | 1 | 1 | 1 | 1 | 1 | 1 |

Scope: 19 agency contacts counted; 0 non-demo records left out. out_of_office replies are ignored at the door and not stored, so they are not counted.

These numbers are test time, not a claim about any rep: the 25-minute median is how long after the made-up `received_at` times the live run completed the tasks, and the 5 overdue hand-offs are the ones the scenario left open on purpose. "Answered in time" counts only hand-offs that are due (2 neutral ones were still pending). The inbound side of the comparison line shows 0% (median n/a); that fits the scenario, which completes no inbound first-touch task, but the inbound watchdog lines of these runs were not saved, so no record shows it directly.

**Code changed after these runs, and run again.** A final review on 2 Dec led to fixes in `handoff.js` and its glue files (listed in `README.md`, "Known limits"). The output printed in this section is from 1 Dec, before those fixes. The same steps were then run on 2 Dec with the fixed code: `deploy.py` pushed all 8 workflows (live code matches, no export drift), a reset (execution 348884), `replay_live.js` 14 of 14, `handoff_live.js run` 13 of 13, `handoff_live.js outcomes`, six manual executions (watchdog `complete` 349186, `w1` 349202, `w2` 349203, `read` 349204; funnel report `r1` 349205, `r2` 349208) and `handoff_live.js check` 24 of 24. The two `Hand-off watchdog` lines, the `Outbound` line and the comparison line carry the same numbers as on 1 Dec. One visible difference in the records: on 1 Dec the thread note of a second reply repeated the earlier agency emails, and on 2 Dec each of the two notes that hold two replies has every earlier email once. This run also printed the inbound watchdog lines: `w1` escalated 12 overdue first-touch tasks and completed none, which is why the inbound side of the comparison line is 0%. Record: `handoff-live-2026-12-02.json`.

What this proved that the unit tests could not: HubSpot accepts a note linked to a contact with association type 202, and a PATCH of a property's options (the two new queue values). Both were unverified before Live A and both worked. No check failed in Live A or Live B.

## Result, 1-2 Dec 2026 (the inbound checks again, with the hand-off deployed)

Every earlier live check passes with all 8 workflows deployed, each after its own reset and replay: `replay_live.js` 14 of 14, `watchdog_live.js check` 13 of 13, `decision_live.js run` 16 of 16 then `watchdog <id>` 5 of 5, `hygiene_live.js check` 20 of 20 (and `lifted` 2 of 2), `funnel_live.js check` 15 of 15 with the same funnel numbers as 24 Nov (`funnel_page.js` rebuilt `funnel-report.html` from this run):

```
run   Funnel report 2026-12-03T10:41:23.482Z (since 2026-11-26T10:41:23.482Z): 300 leads -> 214 MQL -> 66 SQL -> 54 deals -> 16 won; SLA hit rate 74% (167/225); score predicts MQL->SQL: higher; excluded non-demo: 0.
```

Records: `replay-live-2026-12-01.json`, `replay-live-2026-12-02.json`, `watchdog-live-2026-12-01.json`, `decision-live-2026-12-01.json`, `hygiene-live-2026-12-02.json`, `funnel-live-2026-12-02.json`. The test portal now holds the 300 funnel leads and no hand-off records.

Three things went wrong on the way:

- **The decision check first gave 15 of 16.** It was run straight after the watchdog check without a reset of its own, and the watchdog check had already completed one of the tasks it expected open. From its own reset it passed 16 of 16. The order of the runs was wrong, not the workflow.
- **The funnel seed failed twice, one post in 300 each time** (lead F293, then F175). Each answered 500 because HubSpot answered 429 "You have reached your secondly limit" at the routing workflow's "Find company" search, before anything was written. The routing workflow's code is the same as on `main`. Fix in the check script: `funnel_live.js seed` now retries a 500 once after 3 s and lists the leads it retried; the passing run retried F173 (`info  posts retried once after a 500: F173`). Its "0 flagged duplicate" and 300/300 offline-match checks still guard against a retry hiding a real fault.
- **A hygiene prep was cut off** by a session stop part-way through; it was redone after a reset.

## Result, 3 Dec 2026 (feature 10: buying committee)

23 of 23 committee checks passed on the full demo portal (the inbound replay, the agency hand-offs with their outcomes and watchdog runs, and the 4 made-up committee companies), and the earlier checks that the change touches passed again. Every number below is from a run on 3 Dec; times are UTC.

**HubSpot facts, read live** (setup execution 373042, its new read-only "Portal check"): `hs_buying_role` exists on this free portal, HubSpot-defined, a multi-select checkbox, `readOnlyValue: false`, with 9 values (`BLOCKER`, `BUDGET_HOLDER`, `CHAMPION`, `DECISION_MAKER`, `END_USER`, `EXECUTIVE_SPONSOR`, `INFLUENCER`, `LEGAL_AND_COMPLIANCE`, `OTHER`). Deal-to-contact associations: only HubSpot's unlabeled default (typeId 3), so roles live on the contact. Task-to-deal: typeId 216. The job's run j1 then wrote `hs_buying_role` on 22 contacts with no error, so the API does write it.

**Deploy and fields.** `deploy.py` created the 9th workflow, "Inbound CRM: buying committee" (id `uIGqNKRemi8Ni5DN`, inactive, moved into the project folder), then pushed all 9 (live code matches, live exports = the offline exports). The setup run (execution 373343) answered 201 for `buying_role_source` and `buying_role_reason`, 409 for the 36 fields that already existed, 200 twice for the option lists.

**Predictions, written before the runs** (15:35 UTC):

- replay 14 of 14; decision 16 of 16 then 5 of 5; funnel 15 of 15; hand-off 13 of 13 then 24 of 24. Result: held (all four).
- committee: 16 open demo deals (12 single-threaded, 10 no decision maker, 0 no champion, 1 covered), 23 committee contacts, 22 role writes in run 1, 15 tasks, run 2 writes nothing, report = SQL recount. Result: held (j1 printed exactly these numbers, from `node committee_live.js plan`'s offline model of the portal).
- committee seed 5 of 5. Result: missed on the first try (4 of 5: two duplicate companies, below), held after the fix (6 of 6 with the new company check).

**The earlier checks, each from its own reset** (they share the portal):

- Rep decisions (the decision webhook gained the role branch): reset (373348), `replay_live.js` 14 of 14, `decision_live.js run` 16 of 16, one watchdog run (373651: `SLA watchdog ...: 0 overdue first-touch tasks, 0 escalated now, 0 already escalated; 6 completed, 6 speed-to-lead recorded (median 4 min).`), `decision_live.js watchdog 373651` 5 of 5. Record: `decision-live-2026-12-03.json`.
- Funnel report (it gained the committee section): reset (373654), `funnel_live.js seed`: 300 posts answered 200, 300/300 = offline `route()`, 141 deals and 233 first-touch tasks = offline, but **`FAIL  seed: at most 2 posts retried after a 500`**: HubSpot's per-second limit made 3 posts (F041, F239, F268) answer 500 and they were retried once (the known limit in "Known limits"; the routing code is unchanged). `simulate` 1 of 1, four manual runs (complete 374294, close 374323, r1 374349, r2 374361), `funnel_live.js check` 15 of 15 with the same numbers as 2 Dec: `300 leads -> 214 MQL -> 66 SQL -> 54 deals -> 16 won; SLA hit rate 74% (167/225)`, `report runs made 0 writes (only search and batch-read nodes ran)`. The new section on that data read 70 open deals and skipped 0 non-demo deals (no committee run had happened, so every contact was `none`). Record: `funnel-live-2026-12-03.json`.
- Hand-off and the demo state: below.

**The demo state, rebuilt from a reset and checked** (reset 375071):

1. `node replay_live.js`: 14 of 14 (12 deals).
2. `node handoff_live.js run`: 13 of 13. `node handoff_live.js outcomes`, then the watchdog's "Test run" with `complete` (375509), `w1` (375511: `Hand-off watchdog ...: 5 overdue hand-offs, 5 escalated now (5 manager tasks), 0 already escalated; 7 answered, 7 first answers recorded (median 25 min); 0 unreadable.`), `w2` (375514), `read` (375517), the funnel report's "Test run" with `r1` (375520), `r2` (375535); `node handoff_live.js check ...`: 24 of 24 (the report's committee nodes are on its read-only list). Record: `handoff-live-2026-12-03.json`.
3. `node committee_live.js seed`:

```
run   C01  200 sdr                company create
run   C02  200 sdr                company link
run   C03  200 sdr                company link
run   C04  200 sdr                company link
run   C05  200 enterprise_ae deal company update
run   C06  200 sdr                company create
run   C07  200 sdr                company link
run   C08  200 midmarket_ae  deal company update
run   C09  200 smb_ae        deal company create
run   C10  200 midmarket_ae  deal company create
run   bad overrides: no_key 401, wrong_key 401, unknown_role 400, auto_mixed 400, no_email 400, nobody 404
run   C02 override: 200 changed true; again: 200 changed false
PASS  pass 1: all 10 leads answered 200, queues as planned
PASS  pass 1: 4 companies, deals only for C05, C08, C09, C10
PASS  pass 2: 10/10 duplicate, nothing created
PASS  pass 2: exactly 1 company per committee domain (company_matches = 1 for 10/10)
PASS  bad overrides: no key 401, wrong key 401, unknown role 400, auto mixed 400, no email 400, unknown contact 404; none wrote
PASS  C02 -> BLOCKER by a rep before run 1: 200 changed, written; the same again: 200, no change
```

4. The committee workflow's "Test run" with `{}` (j1, 375579); `node committee_live.js override`:

```
run   C06 before: INFLUENCER (title_rule); after: DECISION_MAKER (rep)
PASS  C06 -> DECISION_MAKER by a rep after run 1: 200 changed, written; the same again: 200, no change
PASS  C06 held the job's guess before (source title_rule)
```

5. The committee "Test run" with `{}` (j2, 375583), with `{ "dry_run": true }` (j3, 375585), the funnel report "Test run" with `{}` twice (r1 375586, r2 375587); `node committee_live.js check j1=375579 j2=375583 j3=375585 r1=375586 r2=375587`:

```
run   j1  Buying committee 2026-12-03T16:33:35.508Z: 16 open deals (12 single-threaded, 10 no decision maker, 0 no champion, 1 covered), 23 contacts; 22 roles written (0 hand edits kept), 15 tasks created, 0 already had one; skipped 0 non-demo deals, 0 with no company, 0 non-demo contacts.
run   j2  Buying committee 2026-12-03T16:33:55.032Z: 16 open deals (12 single-threaded, 9 no decision maker, 0 no champion, 2 covered), 23 contacts; 0 roles written (0 hand edits kept), 0 tasks created, 15 already had one; skipped 0 non-demo deals, 0 with no company, 0 non-demo contacts.
run   j3  Buying committee 2026-12-03T16:34:03.169Z: 16 open deals (12 single-threaded, 9 no decision maker, 0 no champion, 2 covered), 23 contacts; 0 roles written (0 hand edits kept), 0 tasks created, 15 already had one; skipped 0 non-demo deals, 0 with no company, 0 non-demo contacts.
run   r1  Committee: 16 open deals, 12 single-threaded, 9 with no decision maker, 0 with no champion, 2 covered; 23 contacts (roles by source: 4 title rule, 17 behaviour, 2 rep, 0 none).
PASS  pass 1: all 10 leads answered 200, queues as planned
PASS  pass 1: 4 companies, deals only for C05, C08, C09, C10
PASS  pass 2: 10/10 duplicate, nothing created
PASS  pass 2: exactly 1 company per committee domain (company_matches = 1 for 10/10)
PASS  bad overrides: no key 401, wrong key 401, unknown role 400, auto mixed 400, no email 400, unknown contact 404; none wrote
PASS  C02 -> BLOCKER by a rep before run 1: 200 changed, written; the same again: 200, no change
PASS  C06 -> DECISION_MAKER by a rep after run 1: 200 changed, written; the same again: 200, no change
PASS  C06 held the job's guess before (source title_rule)
PASS  5 test runs: manual executions, all succeeded (j1, j2, j3 of the committee job; r1, r2 of the funnel report)
PASS  j1: every open demo deal = the offline plan (16 deals: company, contacts, flags, task subject)
PASS  j1: 15 tasks created, one per deal that needs one, all on demo deals
PASS  j1: roles written only to demo contacts (22), never to C02 (the rep's)
PASS  j1: Quarlton covered (no task), Brindlecove and Marrowfield "find the decision maker", Tessgrove "find a second contact"
PASS  j2: writes nothing (0 roles, 0 tasks); every task j1 opened is "exists"
PASS  j2: C06's rep role kept; Brindlecove now has a decision maker; the deals = the offline plan with both overrides
PASS  j3: a dry run (write false, nothing written)
PASS  read-back: every committee contact's stored roles and source = the offline plan (23 contacts)
PASS  read-back: one committee task per deal at most
PASS  read-back: the 10 committee leads all hold a role
PASS  report: committee section = the SQL recount (committee_recount.sql) of the rows j3 read
PASS  report: r1 = r2
PASS  report: r1 and r2 made 0 writes (only search and batch-read nodes ran)
PASS  committee and funnel workflows are inactive (schedules off)
info  skipped by the demo guard in j1: {"non_demo_deals":0,"no_company":[],"non_demo_contacts":0}
```

Record: `committee-live-2026-12-03.json`. The portal is left in this state for the walkthrough: 16 open deals, 15 `Multi-thread` tasks, roles on 23 contacts (C02 Blocker and C06 Decision maker set by a rep).

**What went wrong first.** The first committee seed (after its own reset and the hand-off check, which passed 13 of 13 and 24 of 24; started 16:18 UTC) printed `FAIL  pass 1: 4 companies, deals only for C05, C08, C09, C10`: C02 and C07 were posted two seconds after the first person from their company, before HubSpot's search could find the company that person had just made, so each made a second Quarlton Systems and Brindlecove Health (`company_matches` 2 in pass 2). That is the race already under "Known limits" (two people from a brand-new company seconds apart). Real colleagues don't fill forms seconds apart, so the seed now waits 15 s after a lead creates its company and checks `company_matches = 1` for all 10; the demo state was rebuilt from a reset and passed. Before that, one stray second `replay_live.js` ran by mistake on a fresh replay; the next reset archived exactly one replay's 15 tasks, and the state was rebuilt anyway.

**Title check:** `node committee_score.js` prints `not yet scored (0 of 40 labelled): fill role_by_hand in committee-titles.csv, then run this again`. No accuracy is claimed until Manveen labels the 40 titles.

**To rebuild this demo state from scratch** (after `python3 deploy.py` and one setup run): run the reset workflow (manual), then:

```
node replay_live.js
node handoff_live.js run
node handoff_live.js outcomes      # prints 6 bodies: run them as manual executions, in order:
                                   # watchdog "Test run": complete, w1, w2, read; funnel report "Test run": r1, r2
node handoff_live.js check complete=<id> w1=<id> w2=<id> read=<id> r1=<id> r2=<id>
node committee_live.js seed
#   committee "Test run" with {}                              -> j1
node committee_live.js override
#   committee "Test run" with {}                              -> j2
#   committee "Test run" with { "dry_run": true }             -> j3
#   funnel report "Test run" with {} twice                    -> r1, r2
node committee_live.js check j1=<id> j2=<id> j3=<id> r1=<id> r2=<id>
```

## Offline results, 9 Dec 2026 (feature 11: account coverage; live not run)

Feature 11 is built and tested offline only. **No live run has happened**: no deploy, no setup run, no seed, no coverage or report execution against the portal; Task 11 of the build plan waits for Manveen's go. Everything below was printed on 9 Dec by commands that call nothing outside this folder.

`npm test` (270 tests in 11 files; 57 of them in `coverage.test.js`), the last lines as printed:

```
ℹ tests 270
ℹ suites 0
ℹ pass 270
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 1261.865221
```

`node words_check.js` printed `words check: 134 files, 0 hits`. `python3 deploy.py --export` (offline) rebuilt the 11 exports; the coverage workflow has 39 nodes, the capture 3. `python3 <dotclaude>/tools/page_lint.py` passed all four AE pages in `coverage-pages/` (0 problems each).

`node coverage_live.js plan` (offline, reads no `.env`), exactly as printed. This is the prediction for the live run: its j1..j4 must print these seat outcomes, creates and counts (timestamps aside).

```
offline clock: run 1 at 2026-12-07T04:00:00.000Z, run 4 at 2027-03-08T04:00:00.000Z (run 1 + 91 days)
the fixture's mover and new hire start 2027-03-01: live run 1 must run before that date (or pass a { "now" } before it); run 4 passes { "now": run 1 + 91 days }, on or after it
seed: 5 leads from coverage-leads.csv, twice (pass 2 writes nothing); then m1 marks 6 target accounts: quarlton.committee.example.com, brindlecove.committee.example.com, marrowfield.committee.example.com, tessgrove.committee.example.com, ostlerby.coverage.example.com, grisholt.coverage.example.com
seats, in seats.json order: economic_buyer, operational_owner, compliance_owner
run 1: 6 target accounts; seats 13 filled, 2 unverified, 0 requested, 0 left, 3 gap (3 fully covered); 10 contacts added (0 over the cap), 0 unlinked contacts linked to their company, 0 marked left, 5 emails rechecked (0 left for the next run), 6 contacts updated, 15 targeting events; skipped 0 non-demo companies, 0 non-demo contacts, 0 non-demo people.
  quarlton     enterprise_ae  filled, filled, filled
  brindlecove  midmarket_ae   filled, filled, filled
  marrowfield  smb_ae         filled, unverified, gap
  tessgrove    midmarket_ae   filled, filled, filled
  ostlerby     enterprise_ae  filled, unverified, filled
  grisholt     sdr            gap, filled, gap
run 1 creates: bram@marrowfield.committee.example.com, caspian@brindlecove.committee.example.com, dorrit@quarlton.committee.example.com, edda@ostlerby.coverage.example.com, fennick@tessgrove.committee.example.com, ilse@tessgrove.committee.example.com, juno@marrowfield.committee.example.com, ottilie@brindlecove.committee.example.com, petra@grisholt.coverage.example.com, wilhelmina@brindlecove.committee.example.com
run 1 never creates hollis@grisholt.coverage.example.com (invalid email); juno@marrowfield.committee.example.com is added unverified (email unknown)
run 1 targeting: 15 contacts get targeting after 15 events are posted
run 2 writes nothing: 0 changes, 0 events
request: ostlerby operational_owner: 200 changed (requested: the next coverage run fills it first)
request: grisholt economic_buyer: 200 changed (requested: the next coverage run fills it first)
run 3: 6 target accounts; seats 14 filled, 1 unverified, 1 requested, 0 left, 2 gap (4 fully covered); 1 contacts added (0 over the cap), 0 unlinked contacts linked to their company, 0 marked left, 0 emails rechecked (0 left for the next run), 0 contacts updated, 1 targeting events; skipped 0 non-demo companies, 0 non-demo contacts, 0 non-demo people.
  quarlton     enterprise_ae  filled, filled, filled
  brindlecove  midmarket_ae   filled, filled, filled
  marrowfield  smb_ae         filled, unverified, gap
  tessgrove    midmarket_ae   filled, filled, filled
  ostlerby     enterprise_ae  filled, filled, filled
  grisholt     sdr            requested, filled, gap
run 3 creates: rosalind@ostlerby.coverage.example.com
run 4: 6 target accounts; seats 15 filled, 1 unverified, 0 requested, 1 left, 1 gap (4 fully covered); 2 contacts added (0 over the cap), 0 unlinked contacts linked to their company, 1 marked left, 15 emails rechecked (0 left for the next run), 16 contacts updated, 2 targeting events; skipped 0 non-demo companies, 0 non-demo contacts, 0 non-demo people.
  quarlton     enterprise_ae  filled, filled, filled
  brindlecove  midmarket_ae   filled, filled, filled
  marrowfield  smb_ae         filled, unverified, gap
  tessgrove    midmarket_ae   filled, filled, filled
  ostlerby     enterprise_ae  filled, filled, left
  grisholt     sdr            filled, filled, filled
run 4 creates: amos@grisholt.coverage.example.com, edda@grisholt.coverage.example.com; 1 marked left (edda@ostlerby.coverage.example.com)
run 5 writes nothing: 0 changes, 0 events
every seat status appears across runs 1, 3 and 4: yes (filled, unverified, requested, left, gap)
the capture should hold 18 events, one per contact and seat
```

What changed on 9 Dec before these runs, beyond Task 10's branches, report section, pages and live script:

- **Targeting removals never wait for the event post.** Before, a failed post wrote no targeting at all, so a person who left kept `targeting` (and a sequence could still email the old address). Now a removal goes out with the contact update; only an add waits for a post that answered 200. Tested at rule level and in the export (the contact updates run before the post and do not depend on it; a run with the capture down still clears the leaver).
- **An unlinked contact is repaired.** If linking the company failed after a create, the contact existed unlinked and the duplicate guard blocked it for good. Now the job reads the company links of every contact it found by email that no target account lists; one with no company, on the target's own domain, is linked to it (company first) and counts for its seat.
- **A seed step to mark target accounts.** Nothing could set `abm_target` before; the coverage workflow's test trigger now takes `{ "mark_targets": [domains] }` (demo domains only, its own write gate, no job run).

## Offline results, 9 Dec 2026 (account coverage on another seller's data: `coverage_offline.js`)

Offline only: no deploy, no live script, no HubSpot or n8n call. The offline tool reads a seats file and CRM CSV exports and runs the same pure rules as the nightly job (`PORTING.md`). It has been run on made-up data only: the demo fixture below, and in the tests a made-up other seller on reserved `.test` domains whose seats are title words only. No real seller's data has been through it.

Prediction before the run: on the demo fixture as exports (`examples/coverage/`, the world `coverage_live.js plan` models, at its run 1 clock) the tool plans exactly run 1 above. Result: held: 13 filled, 2 unverified, 3 gap; 10 creates; 5 rechecks; 6 contacts updated; 15 targeting events, as in run 1 (a test also checks every account's seats and the created emails).

`node coverage_offline.js --seats seats.json --companies examples/coverage/companies.csv --contacts examples/coverage/contacts.csv --people examples/coverage/people.csv --now 2026-12-07T04:00:00Z`, exactly as printed:

```
scope: demo guard (only example.com companies and contacts are read into writes)
clock: 2026-12-07T04:00:00.000Z
seats: 3 (economic_buyer, operational_owner, compliance_owner)
read: 6 companies, 15 contacts (0 linked to no company in the file), 18 people
target accounts in scope: 6; skipped as not demo data: 0 companies, 0 contacts, 0 people
seats now: 0 filled, 5 unverified, 0 requested, 0 left, 13 gap (0 of 6 accounts fully covered)
seats after the plan: 13 filled, 2 unverified, 0 requested, 0 left, 3 gap (3 of 6 accounts fully covered)
plan (nothing written anywhere): 10 contacts to create (0 over the cap of 20), 6 contacts to update (29 field changes), 0 marked left, 5 emails rechecked (0 not on the people list), 0 companies to update, 15 targeting events
file: coverage.csv (18 rows)
file: plan-creates.csv (10 rows)
file: plan-updates.csv (29 rows)
file: pages/enterprise_ae.html (AE page)
file: pages/midmarket_ae.html (AE page)
file: pages/smb_ae.html (AE page)
file: pages/unowned.html (AE page)
wrote 7 files to coverage-out
```

The first rows of `coverage-out/coverage.csv`:

```
owner,account,domain,seat,status,holders,why,status_after_plan,would_add
enterprise_ae,Quarlton Systems,quarlton.committee.example.com,economic_buyer,gap,,no contact fits: buying role BUDGET_HOLDER (finance exec or VP); or DECISION_MAKER with the founder function at a company under 200 staff,filled,dorrit@quarlton.committee.example.com
enterprise_ae,Quarlton Systems,quarlton.committee.example.com,operational_owner,unverified,Elena Varga <elena@quarlton.committee.example.com>,"Elena Varga: DECISION_MAKER, function sales (stored role), email unknown",filled,
enterprise_ae,Quarlton Systems,quarlton.committee.example.com,compliance_owner,unverified,Hannah Okafor <hannah@quarlton.committee.example.com>,"Hannah Okafor: LEGAL_AND_COMPLIANCE (stored role), email unknown",filled,
```

"Seats now" has no filled seat because the exports hold no email status yet; the people list's statuses fill them in the plan. Grisholt shows under `unowned` here (no company owner in the export) where the n8n job files it under `sdr`.

`python3 <dotclaude>/tools/page_lint.py` passed the four pages (0 problems each). `npm test`, the last lines as printed:

```
ℹ tests 285
ℹ suites 0
ℹ pass 285
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 2223.716139
```

`node words_check.js` printed `words check: 140 files, 0 hits`. `python3 deploy.py --export` rebuilt the exports; across the four porting commits only the coverage code pasted into the coverage, capture, decision and funnel exports changed (`git diff --stat`), so the deployed workflows keep the demo guard (`COVERAGE.allow` is null).

## Blind review of the routing (23 Nov 2026)

A fresh Claude reviewer that never saw `RULES.md` or the code routed the 20 leads from the table alone, given only one-line queue meanings (no size cut-offs): `reviewer-labels.csv`. The rules agreed with it on 18 of 20; after the L13 fix they agree on **19 of 20**. These are AI labels, not hand labels; `routed_to_by_hand` stays empty for a human labeller.

- L08 (student, thesis): reviewer disqualified, rules nurture. Kept: nurture costs nothing (no task) and students become buyers.
- L13 (office manager at 40 staff, "my boss asked me to find out more"): reviewer sdr, rules nurture. The reviewer was right: someone gathering facts for a decision-maker is a buyer signal, so a person should follow up. **Fixed 23 Nov**: a small, low-intent lead whose message says they are researching for a decision-maker now goes to SDR (`RULES.md` check 11). It is not a buying signal, so it never reaches an AE queue. Live replay after the fix (23 Nov, clean portal): 13 of 13 checks passed; pass 1 now makes 15 tasks (L13's SDR task) and L13 routes to `sdr` live.
