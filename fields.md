# Data dictionary (HubSpot + n8n CRM on synthetic data)

Every custom field this CRM creates (the setup workflow, `deploy.py` `PROPS`), plus the HubSpot default fields it writes. For each: who writes it, what values it may hold, what "broken" looks like, and the check that catches it. A test (`hygiene.test.js`) fails if the setup workflow creates a field this file does not list.

Workflows: **routing** (`route.js` + `glue.js`, every form fill), **hand-off** (`handoff.js` + `handoff_glue.js`, every reply the outbound agency sends over: writes the `handoff_*` and `agency_*` fields, and `routed_to` only on a contact that has none), **decision** (`decision.js`, a rep accepts or rejects; its outcome branch also records a hand-off's outcome: `handoff_status`, `handoff_queue`, `handoff_outcome`, `handoff_outcome_reason`, `handoff_outcome_at`), **watchdog** (`sla.js`, hourly, schedule off; also watches hand-off tasks, escalates a late one and writes `minutes_to_first_answer`), **hygiene** (`hygiene.js`, nightly, schedule off), **funnel** (`funnel.js`, weekly, schedule off: reads `routed_to`, `lead_score`, `first_touch_source`, `rep_decision`, `rejection_reason`, `decision_queue`, `recycle_date`, deals and first-touch tasks, and writes no field; feature 8 added no fields; its outbound section also reads `handoff_source`, `agency_reply_log`, `handoff_outcome` and the hand-off tasks), **committee** (`committee.js`, nightly, schedule off: writes `hs_buying_role`, `buying_role_source`, `buying_role_reason` and opens committee tasks; the decision workflow's role branch writes the same three for a rep; the funnel report's committee section reads them), **setup** (creates the fields once, and adds new options to `routed_to` and `decision_queue` when they already exist).

"Nightly report" below means the hygiene run's missing-field count (`missing` in its output, one summary line per run). HubSpot returns a cleared field as `""` and a never-set one as `null`; every check treats both as blank.

## The one to read first: `routed_to`

It is the field everything else hangs off: the SLA task, the deal, who may accept or reject, the nurture recycle. It is written by routing on every form fill, by decision on a reject, by hygiene on a recycle, and by hand-off only on a contact that has none, and by nothing else. Allowed values: the 9 queues (the 7 inbound queues, plus `sales_manager`, which no code writes to a contact, and `agency`, which hand-off writes only on a new contact whose first reply is `wrong_person`). It breaks three ways: blank on a contact the routing touched (someone cleared it, or an import made the contact), a rep queue with no first-touch task for that queue (a hand edit moved it, so nobody was told), or an AE queue whose company has no `account_queue` (the "one company, one owner" rule is broken). Each of these is a line in the nightly report: `routed_to`, `first_touch_task`, `company.account_queue`. The report is computed after the run's own fixes, so a non-zero count is a real gap, not something the job is about to fix.

## Contact fields (custom)

| Field | Type | Written by | Allowed values | Broken looks like | Check that catches it |
|---|---|---|---|---|---|
| `routed_to` | select | routing (every form), decision (reject moves it), hygiene (recycle: nurture → sdr), hand-off (only on a contact that has none) | `enterprise_ae`, `midmarket_ae`, `smb_ae`, `sdr`, `partnerships`, `nurture`, `disqualified`, `sales_manager`, `agency` | blank on a routed contact; a rep queue with no first-touch task; AE queue on a company with no owner | nightly report `routed_to`, `first_touch_task`, `company.account_queue`; `route.test.js` (every lead gets one queue) |
| `lead_score` | number 0-100 | routing | 0-100 | blank on a routed contact; a score that doesn't match `routing_reason` | nightly report `lead_score`; `replay_live.js` (live score = offline score, 20/20) |
| `routing_reason` | text | routing; hygiene on a recycle | `fit N (...); intent N (...); <why this queue>` | blank, so a rep can't see why the lead landed with them | nightly report `routing_reason` |
| `last_submission_id` | text | routing | the form's id or a hash of what was sent | the same id written for two different forms (no task for the second) | `replay_live.js` pass 2: 20/20 flagged duplicate, 0 tasks; the hygiene job uses this field to know which contacts are routed |
| `first_touch_source` | text | routing (once, when blank) | `google`, `linkedin`, `meta`, `bing`, `email`, `other`, `direct` | blank on a routed contact; a value outside the list (an import or hand edit) | nightly report `first_touch_source`; weekly count of values outside the list should be 0 (`ATTRIBUTION-NOTES.md`) |
| `first_touch_medium` | text | routing (once) | `cpc`, `paid_social`, `social`, `email`, `organic`, `referral`, `display`, `other`, blank | a raw value like `Paid Social` | `route.test.js` UTM tests; values outside the list in a weekly count |
| `first_touch_campaign` | text | routing (once) | lowercased, spaces → `_` | mixed case or spaces | `route.test.js` UTM tests |
| `first_touch_at` | datetime | routing (once) | the first form's time | later than `createdate` by more than a minute (back-filled or raced) | `ATTRIBUTION-NOTES.md` line 4 |
| `last_touch_source` | text | routing (every form) | same list as first touch | blank on a routed contact | nightly report `last_touch_source`; `replay_live.js` last touch = pass 2's UTMs |
| `last_touch_medium` | text | routing (every form; cleared on a direct visit) | same list as first touch | an old medium left behind after a direct visit | `replay_live.js` (L09 comes back direct: medium cleared) |
| `last_touch_campaign` | text | routing (every form) | lowercased, `_` | same as first touch | `route.test.js` |
| `last_touch_at` | datetime | routing (every form) | the latest form's time | earlier than `first_touch_at` | `replay_live.js` attribution check |
| `minutes_to_first_touch` | number | watchdog | whole minutes ≥ 0 | blank on a contact whose first-touch task was completed more than a day ago | `SLA-NOTES.md` line 4; `watchdog_live.js` (minutes = completed − created) |
| `rep_decision` | select | decision | `accept`, `reject` | a reject with an open deal; an AE contact whose first-touch task is done but no decision (a rep closed the task by hand) | `DECISION-NOTES.md` line 4 weekly counts |
| `rejection_reason` | select | decision | `not_the_buyer`, `no_budget`, `bad_timing`, `too_small`, `duplicate`, `spam_or_competitor` | blank on a reject | `decision.test.js` (reject without a reason = 400); setup-sync test |
| `accepted_at` | datetime | decision | time of the accept | blank on an accept | `decision_live.js` read-back |
| `rejected_at` | datetime | decision | time of the reject | blank on a reject | `decision_live.js` read-back |
| `recycle_date` | date | decision (reject to nurture: +90 or +180 days); hygiene clears it on recycle; the test path may set it | a day, or blank | blank on a nurture lead rejected for `no_budget`, `bad_timing` or `too_small` (it would sit in nurture forever); a past date on a contact still in nurture (the nightly job is off) | nightly report `recycle_date`; a past date still in nurture the morning after means the schedule didn't run |
| `decision_queue` | select | decision | the 7 inbound queues (the select also lists `sales_manager` and `agency`; decision never writes them) | blank on a decided contact | `decision_live.js` read-back |
| `decision_note` | text | decision | the rep's words, ≤ 1000 chars | | |
| `title_seniority` | select | hygiene (nightly, only when it differs) | `exec`, `vp`, `director`, `manager`, `ic`, `student`, `unknown` | blank on a routed contact after a nightly run; `unknown` on a real title (the rules miss it) | hygiene run 2 = 0 changes; a weekly count of `unknown` with a non-blank job title should be ~0; `hygiene.test.js` maps every demo title |
| `title_function` | select | hygiene (nightly, only when it differs) | `sales`, `marketing`, `revops-ops`, `it`, `finance`, `founder`, `other` | lots of `other` on real titles (the rules miss a function) | same as above; `hygiene.test.js` |
| `recycled_at` | datetime | hygiene, on a recycle | time of the recycle | set, but `routed_to` is still `nurture` (the run failed between the task and the contact write) | `hygiene_live.js` read-back; the next run finishes it without a second task |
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
| `buying_role_source` | select | committee (`title_rule`, `behaviour`; also `rep` when it finds a role a person changed in HubSpot by hand), decision role branch (`rep`, or blank on `auto`) | `title_rule`, `behaviour`, `rep` | blank on a contact with an `hs_buying_role`; `title_rule` on a contact whose role a rep set (the job would overwrite it) | `committee.test.js` (rep wins, hand edits); `committee_live.js` (overrides kept after run 2) |
| `buying_role_reason` | text | committee (`Set by the committee job: <roles>. <why per role>.`), decision role branch (`Set by a rep <time>.`) | free text | a job reason whose role list differs from `hs_buying_role` (a person changed the role: the next run marks it `rep`) | `committee.test.js`; the committee job's `hand_edits` count |

## Company fields (custom)

| Field | Type | Written by | Allowed values | Broken looks like | Check that catches it |
|---|---|---|---|---|---|
| `account_queue` | select | routing (on create, or to fill a blank); hygiene (a merge copies it onto the kept company when that one is blank) | `enterprise_ae`, `midmarket_ae`, `smb_ae`, blank | blank on the company of an AE-queue contact; two companies for one domain with two different owners | nightly report `company.account_queue`; hygiene reports a two-owner duplicate as "report only (a person decides)" |

## HubSpot default fields this CRM writes

| Field | Object | Written by | Broken looks like | Check |
|---|---|---|---|---|
| `country` | contact, company | routing (cleaned to ISO alpha-2 at the door); hygiene (nightly, for imports and hand edits) | a name instead of a code (`United Kingdom`, `usa`); blank | hygiene fixes known spellings and lists unknown ones (`unknown_countries`) in its summary line; nightly report `country` counts blanks |
| `jobtitle` | contact | routing (the form) | blank, so seniority and function are `unknown` / `other` | nightly report `jobtitle` |
| `domain` | company | routing (on create) | two companies with one domain | hygiene duplicate scan (every run), `replay_live.js` "1 company per business domain", routing's `company_matches` in every response |
| `hs_lead_status` | contact | routing, decision, hygiene (recycle → `OPEN`) | `BAD_TIMING` on a contact no longer in nurture | `decision_live.js` read-back |
| `lifecyclestage` | contact | routing, decision, hygiene (forward only) | a backward move (HubSpot refuses it) | `route.test.js`, `decision_live.js` "never moved backward" |
| `hubspot_owner_id` | contact, company, deal, task | routing (rep queues) | blank on a contact in a rep queue | nightly report `hubspot_owner_id` |
| `hs_buying_role` | contact (HubSpot's own multi-select "Buying role": `BLOCKER`, `BUDGET_HOLDER`, `CHAMPION`, `DECISION_MAKER`, `END_USER`, `EXECUTIVE_SPONSOR`, `INFLUENCER`, `LEGAL_AND_COMPLIANCE`, `OTHER`, read live 3 Dec) | committee (6 of them, never `BLOCKER`, `EXECUTIVE_SPONSOR` or `OTHER`; only on demo contacts at a company with an open deal, never over a rep's), decision role branch (any of the 9) | a demo contact on an open deal's committee with no role after a nightly run while its title is usable | the committee summary and the report's `by_source.none`; `committee_live.js` |

## Not fields, but checked the same way

- **First-touch task**: a task named `[queue] First touch: <name>` (routing, decision's SDR handoff, hygiene's recycle). The watchdog only watches tasks with this name. Broken = a contact in a rep queue with no such task for its queue: nightly report `first_touch_task`.
- **Company link**: every contact in a rep queue is linked to a company. Broken = no link: nightly report `company`.
- **Deal**: one per AE lead (routing); closed lost on a reject (decision, `closed_lost_reason` = the reason code). Broken = a rejected contact with an open deal: `DECISION-NOTES.md` weekly count.
- **Hand-off task**: a task named `[queue] Hand-off: <name>` (hand-off, one per hand-off, for one of the 4 rep queues). Only the hand-off part of the watchdog watches it; the inbound watchdog, decision, hygiene and funnel never see it, because it never starts `[queue] First touch: `.
- **Manager task**: `[sales_manager] Escalated hand-off: <name>`, opened by the watchdog when a hand-off task is late.
- **Referral task**: `[agency] Referral: <name>`, opened for the agency on a `wrong_person` reply or outcome; it carries the reply text in full.
- **Committee task**: `[queue] Multi-thread: find the decision maker at <company>` (or `find a second contact at <company>`), opened once per open deal by the committee job, linked to the deal and its form contact; its body's first line `Committee check: deal <id>` is what stops a second one. Broken = two for one deal (someone deleted the line): `committee_live.js` counts tasks per deal.
- **Thread note**: one HubSpot note per hand-off, linked to the contact, holding the earlier emails and every reply (`Reply <reply_id> (...)` blocks); a later reply on an open hand-off is added to the same note (`handoff_note_id`).
