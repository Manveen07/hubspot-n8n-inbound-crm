# Routing rules (v1, 22 Nov 2026)

Label `leads.csv` (column `routed_to_by_hand`) before you read this file, or your labels copy the rules.

The seller is a made-up B2B sales-software company. Every form submission ends in exactly one queue.

## Queues

| Queue | Who it is | What happens | First-touch task due |
|---|---|---|---|
| `enterprise_ae` | 1,000+ employees, high intent | contact → MQL, lead status NEW, task to the owner | 1 hour |
| `midmarket_ae` | 100-999 employees, high intent | same | 1 hour |
| `smb_ae` | under 100 employees, high intent | same | 4 hours |
| `sdr` | mid-size or bigger but low intent, or size unknown | contact → lead, task to qualify | 24 hours |
| `partnerships` | partner form, or asks to resell or refer | task to partnerships | 48 hours |
| `nurture` | students, personal email with no company, small and low intent | marketing emails only, no task | none |
| `disqualified` | junk or test entries, competitors | lead status UNQUALIFIED, no task | none |

## Order of checks (first match wins)

1. Bad input (no valid email, no source): rejected with a 400, nothing written.
2. Junk (`asdf`, `test`, a `test.` domain): disqualified.
3. Competitor domain (a list in `route.js` CONFIG): disqualified.
4. Partner form, or "resell / refer / partner" in the message: partnerships.
5. Student title or a university domain: nurture.
6. Personal email (gmail.com and similar) with no company: nurture.
7. **Rejected by a rep, and the rejection still holds** (added 24 Nov, feature 7): the contact stays in the queue the reject sent it to, whatever the new form says. See "Routing respects a rejection" below.
8. **Contact already owned** by an AE queue: stays with that queue (no reshuffling when someone fills a second form).
9. **Company already owned**: a second person from a domain an AE queue already holds goes to that queue (one company, one owner). Personal email domains never count as a company.
10. Company size unknown: SDR researches first.
11. High intent (demo form, pricing page, or a buying signal in the message) → AE queue by size.
12. Low intent, small company, but the message says they are **researching for a decision-maker** ("my boss", "my manager", "asked me to find out", "on behalf of" and the other phrases in `route.js` CONFIG `researchingForPhrases`): SDR. A person should qualify it, but it is not a buying signal, so it never lifts a lead to an AE queue. (Added 23 Nov after the blind review, lead L13; it was check 11 until check 7 was added.)
13. Low intent: small → nurture; mid-size or bigger → SDR.

Buying signals: "this week", "asap", "contract ends", "budget", "ready to buy", "need a call", "Q1-Q4", "before they start", "evaluating", "vendor(s)", "security questionnaire", "DPA", "SSO", "procurement".

## Score (0-100, written to the contact, sets task priority)

- Fit, up to 60: size (1,000+: 30, 100-999: 25, 20-99: 15, 2-19: 8, 1: 3, unknown: 5) + seniority (exec 25, director/head 20, manager/lead 12, others 5, student 0) + 5 if the title is in sales, revenue, growth or ops.
- Intent, up to 40: source (demo form 25, pricing page 20, contact form and webinar 10, partner form 10, content download 5, newsletter 2) + 15 for a buying signal.
- Task priority: 70+ HIGH, 45-69 MEDIUM, under 45 LOW.

The score explains and prioritises; the queue comes from the checks above, not from a score threshold.

## Rules a real CRM forces on you

- Upsert by email, so a repeat submission updates the contact instead of creating a duplicate.
- Each submission gets an id (the form's own, or a hash of what was sent); the same id twice creates no second task.
- Lifecycle stage only moves forward (HubSpot refuses backward moves, and a customer who downloads a guide must not become a "lead" again).
- Every routed contact carries `routing_reason`, so a rep can see why it landed with them.
- One company per business domain, and the company holds the owner (`account_queue`). An existing company only gets blanks filled; it is never renamed or moved to another owner.
- No company record for personal email, students, junk or competitors.
- Write the company **before** the contact. HubSpot's default setting creates a company for every new email domain the moment a contact is saved; if ours comes second, every domain gets two (seen live 22 Nov: 35 company records for 17 domains). Company first, and HubSpot links the contact to ours instead.
- Find company takes the oldest record for the domain and reports how many exist (`company_matches`), so a duplicate shows up in every response instead of hiding.
- An AE-queue lead opens one deal (amount and close date by segment), linked to the contact and the company. A repeat submission, or a contact who already has an **open** deal, opens none. (Since 24 Nov, feature 8: the routing reads an existing contact's deals by association and counts the ones not closed won or lost; before, it used HubSpot's `num_associated_deals` count, which fills in late.)

## UTM rules (feature 4, 23 Nov 2026)

The form sends `utm_source`, `utm_medium`, `utm_campaign` (and `gclid` / `fbclid` when an ad click carries them). Each contact keeps two copies:

- **First touch** (`first_touch_source`, `_medium`, `_campaign`, `_at`): written once, on the first submission that finds no first touch on the contact. Never overwritten after that.
- **Last touch** (`last_touch_*`): rewritten on every submission, including a repeat of the same form. A later visit with no UTMs sets last touch to `direct` and clears the old medium and campaign.

The workflow reads the stored first touch from the same "Find contact" search it already makes for routing; there is no extra HubSpot call.

Cleaning (all values trimmed and lowercased first; spaces and hyphens count as the same character when matching aliases):

| Source written | Comes from |
|---|---|
| `google` | google, google.com, adwords, googleads, google ads, gclid; or no source but a `gclid` |
| `linkedin` | linkedin, linkedin.com, lnkd, lnkd.in, li |
| `meta` | meta, facebook, facebook.com, fb, instagram, instagram.com, ig; or no source but an `fbclid` |
| `bing` | bing, bing.com, microsoft ads, bingads |
| `email` | email, e-mail, newsletter |
| `other` | any other non-empty source, or a link with a medium or campaign but no source (bad tagging, not direct traffic) |
| `direct` | no UTMs at all |

| Medium written | Comes from |
|---|---|
| `cpc` | cpc, ppc, paid, paid search, sem |
| `paid_social` | paid social, paidsocial, social paid, sponsored |
| `social` | social, organic social |
| `email` | email, e-mail, newsletter |
| `organic` | organic, seo |
| `referral` | referral |
| `display` | display, banner |
| `other` | any other non-empty medium |
| (blank) | no medium |

Campaign: trimmed, lowercased, spaces become `_` ("Spring Promo " → `spring_promo`). No list: campaign names are free text.

Example: a lead first comes from `utm_source=google`, then three days later from `utm_source=LinkedIn `. First touch = `google`, last touch = `linkedin`.

Not covered: HubSpot's own `hs_analytics_*` source fields (HubSpot fills those from its tracking code, not from the form). The workflow's submission id ignores UTMs, so the same form re-sent from a new channel counts as a duplicate for tasks and deals but still updates last touch.

## SLA watchdog (feature 5, 23 Nov 2026)

A separate workflow, "Inbound CRM: SLA watchdog", checks the first-touch tasks the routing workflow opens. Its hourly schedule is **off** until the owner switches it on; today it runs only as a manual test execution.

- **Which tasks it watches:** only tasks whose subject is the routing workflow's `[queue] First touch: ...`. A rep's own tasks are never touched.
- **Overdue:** the task is not completed and its due time (the queue SLA: 1 h, 1 h, 4 h, 24 h, 48 h from the submission) has passed. Due exactly now is not late yet.
- **Escalate once:** an overdue task gets priority HIGH and one line at the end of its body: `SLA missed: escalated <time> (due <time>, N min late; priority was X)`. The next run reads that line and leaves the task alone, so each task is escalated once, however many hours it stays open. A task that was already HIGH still gets the line: the line is the escalation.
- **Speed to lead:** when a first-touch task is completed, the next run writes `minutes_to_first_touch` on its contact = the task's completion time minus the task's creation time, rounded to the minute. The task's creation time is the moment routing handled the form, so this is "form in → first touch done". The task gets a `Speed to lead: N min` line, so it is measured once. If one contact has two tasks completed in the same run, the contact keeps the later one.
- **One summary line per run**, as the run's output (nothing is sent to a person): how many tasks are overdue, escalated now, already escalated, completed, and speed-to-lead records with the median.

Why task creation time and not the contact's `createdate`: a contact made months ago who fills a new form would get months added to the speed. `first_touch_at` is the first-ever form, and `last_touch_at` moves on every repeat submission. The task is opened by the submission it belongs to.

Not covered: business hours and weekends (a Friday 17:55 lead is "late" at 18:55); reassigning to another rep (one HubSpot user, queues are a field); tasks completed more than 7 days before a run are not read again.

## Rep decisions: accept or reject (feature 6, 23 Nov 2026)

A rep acts on a routed lead through a separate workflow, "Inbound CRM: rep decision" (webhook `inbound-rep-decision`, no schedule, so it stays active). The request names the contact (`email` or `contact_id`), the `decision` (`accept` or `reject`), a `reason` (required on reject) and an optional `note`.

**Who can decide:** only a contact routed to a queue with a person in it: `enterprise_ae`, `midmarket_ae`, `smb_ae`, `sdr`, `partnerships`. A contact routed to `nurture` or `disqualified`, or never routed, gets a 409 and nothing is written. A contact that doesn't exist gets a 404. A bad request (no contact, no decision, a reject with no reason or an unknown one) gets a 400 before HubSpot is even read.

**Accept:** lead status `IN_PROGRESS`, lifecycle forward to `salesqualifiedlead` (only if that is forward), `rep_decision = accept`, `accepted_at`, `decision_queue` (the queue that accepted). The first-touch task of that queue is completed, so the SLA watchdog records speed to lead on its next run. An open deal stays open.

**Reject:** `rep_decision = reject`, `rejection_reason`, `rejected_at`, `decision_queue`, `decision_note`, then by reason:

| Reason | Lead goes to | Lead status | Recycle date | Open deal |
|---|---|---|---|---|
| `not_the_buyer` | `sdr`, with a new `[sdr] First touch` task due in 24 h ("find the buyer") | `OPEN` | none | closed lost |
| `bad_timing` | `nurture` | `BAD_TIMING` | +90 days | closed lost |
| `no_budget` | `nurture` | `BAD_TIMING` | +180 days | closed lost |
| `too_small` | `nurture` | `BAD_TIMING` | +180 days | closed lost |
| `duplicate` | stays where it is | unchanged | none | unchanged |
| `spam_or_competitor` | `disqualified` | `UNQUALIFIED` | none | closed lost |

- A closed-lost deal gets `closed_lost_reason` = the reason code (plus the rep's note) and today's close date. A won deal is never touched.
- On every reject the rejecting queue's open first-touch task is completed, because the rep has handled the lead (left open, the watchdog would escalate a lead nobody should call). One exception: an SDR who says `not_the_buyer` keeps the lead and the task, to find the buyer.
- `routing_reason` is left as it was: it explains the routing, and `decision_queue` + `rejection_reason` explain the handoff.

**A rejected SQL:** HubSpot refuses backward lifecycle moves and this workflow never sends one, so a lead an AE accepted and later rejects keeps its lifecycle stage. The rejection lives in `rep_decision`, `rejection_reason`, the lead status and `routed_to`. A rejected MQL stays an MQL for the same reason.

**Lifecycle is not the handoff record.** HubSpot's default setting moves a contact to `opportunity` the moment a deal is linked to it, so every AE lead (the routing opens a deal for each) is already past SQL before a rep decides; seen live 23 Nov: L01, L03, L04, L09, L12 were all `opportunity` at decision time, and accept sent no lifecycle for them. Only an SDR lead (lifecycle `lead`, no deal) actually moves to `salesqualifiedlead` on accept; a partnerships lead is `other`, which HubSpot orders after every sales stage, so accept leaves it there. So count accepted handoffs with `rep_decision = accept` and rejected ones with `rep_decision = reject`, never with lifecycle.

**The same decision twice changes nothing.** The contact's `rep_decision` (+ `rejection_reason`) is compared before anything is written, and so is where the lead sits: a match while the contact is still where that decision left it (`routed_to` = the reject's queue, or `decision_queue` for an accept or a `duplicate`) returns 200 "already recorded" with no writes. Since 24 Nov (feature 8): a lead the hygiene job recycled to sdr, or a buying signal lifted back to an AE, keeps its old `rep_decision` as history, and a new reject for the same reason is a new decision (before, it was swallowed as "already recorded"). Seen live 24 Nov: L05 lifted, rejected `bad_timing` again, moved to nurture with its new deal closed lost; the resend answered "already recorded". A different decision later is a new decision (the latest wins; an AE's `not_the_buyer` followed by the SDR's accept is the normal path). Writes go deals, then tasks, then the contact last, so a run that fails half-way leaves the contact undecided and a resend finishes the job without a second SDR task.

**Dry run:** `dry_run: true` reads and plans but writes nothing; the response shows what HubSpot holds (`stored`). The live check uses it to read every field back.

Not covered: no rep identity (one HubSpot user, queues are a field); an accept by the SDR opens no deal. (Until 24 Nov a rejected lead who filled a new form was routed from scratch, and nothing acted on `recycle_date`: both closed by feature 7, below.)

## Routing respects a rejection (feature 7, 24 Nov 2026)

The routing workflow now reads the contact's `rep_decision`, `rejection_reason` and `recycle_date` in the same "Find contact" search it already makes. A rep's reject **holds** the lead while the contact is still in the queue the reject sent it to:

| Rejection | Held in | Held until |
|---|---|---|
| `bad_timing` | `nurture` | the recycle date, or earlier if the new form's message has a **buying signal** (the list under "Order of checks": "this week", "budget", "need a call", "evaluating" and so on). A demo form or pricing page on its own is not enough. |
| `no_budget`, `too_small` | `nurture` | the recycle date. A buying signal does not lift it: the rep said money or size, and a nurture lead's new form is still recorded. |
| `not_the_buyer` | `sdr` | a later decision (the SDR's accept or reject). The AE said this person is not the buyer; a demo form from them doesn't change that. |
| `spam_or_competitor` | `disqualified` | a later decision. |
| `duplicate` | no hold | |

- **Held** means: the queue stays, and the form opens no task and no deal and changes no lead status or lifecycle. The form still updates score, `routing_reason` ("rejected by a rep (no_budget): stays in nurture until the recycle date 2027-05-22"), last touch and the form fields.
- **Today counts as arrived**: on the recycle date itself the hold is over, and the lead is routed like anyone else (the nightly job will also have moved it to sdr).
- **Moved on = no hold**: once the hygiene job recycles a lead to sdr, a lifted `bad_timing` sends it back to an AE queue, or a rep decides again, the contact is no longer in the reject's queue and the hold is gone. The old `rep_decision` stays as history.
- Junk, competitor, partner, student and personal-email checks (1-6) still come first.
- A lifted `bad_timing` lead goes through checks 8-13 as normal: usually back to the AE queue that owns its company. It gets a new deal when it has no open deal, which after its reject is always the case (the reject closed the old one lost). Decided 24 Nov (feature 8): the old deal stays lost as history, the new interest is a new deal.

Fixed 24 Nov (feature 8): until then the deal rule read `num_associated_deals`, a count HubSpot fills in a little after the fact, so a lifted lead whose old deal was closed lost opened a new deal in one live run and none in another. Now the routing reads the contact's deals by association ("Contact deals" + "Deal stages", only for a contact that already exists) and opens a deal when none is open. Seen live 24 Nov: L05 lifted, new deal.

## Data hygiene (feature 7, 24 Nov 2026)

A separate workflow, "Inbound CRM: data hygiene", runs at 02:00 every night. Its schedule is **off** until the owner switches it on; today it runs only as a manual test execution. Each run looks at every contact the routing has touched (`last_submission_id` is set, up to 100), the companies they are linked to, every other company with one of those domains, and their tasks. It reads everything again by id (HubSpot search lags behind writes). It writes only what differs, so a second run right after makes 0 changes. Field by field: `fields.md`.

1. **Title → seniority and function.** `title_seniority` and `title_function` are worked out from `jobtitle` and written only when they differ. First match wins:
   - Seniority: `student` (student, intern) → `vp` (VP, SVP, Vice President) → `exec` (CEO, CRO, CFO, chief, founder, president, owner, managing director) → `director` (director, dir, head) → `manager` (manager, mgr, lead, supervisor) → `ic` (any other title) → `unknown` (blank or junk like "asdf").
   - Function: `founder` (founder, CEO, president, owner) → `it` (IT, CTO, engineer, security) → `revops-ops` (RevOps, revenue/sales/marketing operations, sales systems, operations) → `finance` (CFO, finance, controller, procurement) → `sales` (sales, CRO, revenue, account executive, business development, SDR/BDR) → `marketing` (marketing, growth, CMO, brand, content) → `other`.
   - Examples: "Sr. Dir, RevOps" = director / revops-ops; "Co-founder & CEO" = exec / founder; "Marketing Operations Manager" = manager / revops-ops; "Account Executive" = ic / sales.
   - The score in `route.js` still uses its own shorter seniority list. These two fields are for reporting, not scoring.
2. **Country codes.** `country` on contacts and companies becomes the ISO-3166 alpha-2 code from a short list (`hygiene.js` `HYGIENE.countries`): "UK", "United Kingdom" → `GB`; "usa", "United States" → `US`; "Deutschland" → `DE`; and the 13 countries in the demo data. A value not in the list (e.g. "Europe") is left as it is and named in the run's summary line, so someone adds it or fixes the record. The routing now cleans country with the same list at the door, so the nightly job only meets mess from imports and hand edits. Without that, routing would write "United Kingdom" back on every form and the job would undo it every night.
3. **Duplicate companies.** Companies with the same domain (case, spaces and `www.` ignored) are a duplicate. The job **merges** a duplicate only when it is safe: a demo domain (example.com), not personal email, and at most one owner (`account_queue`) across the copies. Merge = keep the oldest (by created time), copy onto it any field it has blank and a copy has (`name` when it is just the domain, `numberofemployees`, `country`, `account_queue`, owner), link the copies' contacts and deals to it, then archive the copies last. Archived records can be restored for 90 days, which is why this uses archive and not HubSpot's own merge, which can't be undone. Two copies with different owners are **reported, not merged**: a person picks the owner.
4. **Recycle.** A contact in `nurture` whose `recycle_date` has come (today counts) moves to `sdr`: lead status `OPEN`, `recycle_date` cleared, `recycled_at` set, lifecycle forward to `lead` if it was `subscriber`, `routing_reason` says why, and an `[sdr] First touch` task due in 24 h (the watchdog watches it). The task is written before the contact, and a contact that already has an open SDR first-touch task gets no second one, so a run that fails halfway and runs again makes one task, not two.
5. **Missing-field report.** For each routed contact, the required fields that are empty, counted per field with up to 5 example emails, as the run's output (nothing is sent to a person). Counted on the state the run leaves behind, so a gap the run just fixed is not reported:
   - every routed contact: `routed_to`, `lead_score`, `routing_reason`, `first_touch_source`, `last_touch_source`, `jobtitle`, `country`;
   - a rep queue (`enterprise_ae`, `midmarket_ae`, `smb_ae`, `sdr`, `partnerships`): `hubspot_owner_id`, a linked `company`, and a `first_touch_task` for that queue (any status);
   - an AE queue: an `account_queue` on its company (`company.account_queue`);
   - nurture after a `no_budget`, `bad_timing` or `too_small` reject: a `recycle_date`.
6. **One summary line per run**, e.g. `Data hygiene <time>: 27 contacts, 27 companies checked; 27 titles mapped, 3 countries fixed (1 unknown: EUROPE); 3 duplicate domains (3 merged, 0 report only); 1 recycled to sdr; missing: first_touch_source 1, jobtitle 2, country 1.`

**Company writes stay on demo domains.** This test portal also holds real companies (more than 100, created on 22 Nov from outside this project: sony.com, microsoft.com and the like). The first live run (24 Nov) scanned the whole portal and rewrote the country on 44 of them ("United States" → "US"); every one was put back to its exact old value the same hour, checked 44/44. Since then the job only looks at companies linked to routed contacts and their same-domain copies, and `plan()` never writes a company outside example.com (a unit test plants a real one and checks it is left alone). A team running this on its own CRM would lift that guard deliberately.

**Test path** (manual runs only): `{ dry_run: true }` plans and writes nothing; `{ seed: { duplicates: [{ domain, contact_id }], contacts: [{ id, properties }] } }` plants the mess the live check cleans: a bare company named after the domain (what HubSpot's auto-create makes) on an example.com domain, and `country`, `recycle_date`, `first_touch_source` or `jobtitle` on a contact. Nothing else can be set.

Not covered: more than 100 routed contacts or companies in one run (the summary says `truncated`, and the rest wait for the next night); a merged contact keeps a plain link to the kept company, and HubSpot's "primary company" label does not move with it; duplicates on domains that differ only by `www.` are grouped by the job but not found by its domain search unless a contact links to them.

## Funnel report (feature 8, 24 Nov 2026)

A separate workflow, "Inbound CRM: funnel report", runs every Monday at 07:00. Its schedule is **off** until the owner switches it on; today it runs only as a manual test execution. It only reads HubSpot: one search finds the demo contacts, then batch reads by id fetch them, their deals and their tasks. It writes nothing, and its output is the run's JSON summary plus a Markdown report (nothing is sent to a person). `funnel-report.html` is a page built from one run.

**Who is counted.** A lead is a contact whose email is on example.com, that the routing has touched (`last_submission_id` is set), created in the last 7 days. The search filters on all three, and `build()` in `funnel.js` drops any record whose email is not on example.com before counting (a unit test plants a real company's contact, with a won deal and a task, and checks every number is unchanged). Deals and tasks are only reached through a counted contact.

**Stages** (each one is inside the one before):

- **Lead**: every counted contact.
- **MQL**: the lead reached a sales queue: `routed_to` or `decision_queue` is `enterprise_ae`, `midmarket_ae`, `smb_ae` or `sdr`. So a lead an AE rejected to nurture is still an MQL (it did reach a rep). Partnerships, nurture and disqualified leads that never reached a rep are not MQLs; partnerships are reported on their own line.
- **SQL**: an MQL a rep accepted (`rep_decision = accept`). Not lifecycle stage: HubSpot moves a contact with a deal to `opportunity` on its own (see "Lifecycle is not the handoff record").
- **Deal**: an SQL with at least one deal. An accepted SDR lead has none (an SDR accept opens no deal), so SQL to deal is below 100% on purpose.
- **Won**: a deal stage `closedwon`. Win rate = won ÷ (won + lost); open deals are left out of the rate.

**By first-touch source**: the same five counts per `first_touch_source`; a blank source is counted as `(none)`, not dropped.

**SLA hit**: per lead, the first first-touch task the routing opened (`[queue] First touch: ...`, earliest created; a later SDR task after a `not_the_buyer` is not the first touch). **Hit** = completed at or before its due time. **Miss** = completed after its due time, or still open after it. **Pending** = open and not due yet, left out of the rate. Hit rate = hit ÷ (hit + miss), per queue (from the task's subject) and overall. **Median minutes to first touch** = task completed − task created, over completed first touches (the watchdog's formula). A lead in a rep queue with no first-touch task is counted on its own line (`no_task_in_rep_queue`), not as a hit.

**Score bands**: `lead_score` 0-44, 45-69, 70+ (the task priority cut-offs). Per band: leads, MQL, SQL, MQL → SQL rate, deals, won, lost, open, win rate.

**Does the score predict anything?** A one-sided Fisher exact test of the 70+ band against the 0-44 band, once for MQL → SQL and once for deal win rate. Fewer than 10 in either band: "not enough data", no p-value. Otherwise "higher" when p < 0.05 and the top band's rate is higher, else "no clear difference". It answers "is the top band better than the bottom one on this data", not "how good is the score".

**Rejections and recycle queue**: rejects by `rejection_reason`; recycle queue = leads in nurture whose `recycle_date` is still ahead (waiting) or has come (due: the hygiene job will move them).

**Test path** (manual runs only): `{ now }` moves the report's clock (open tasks are judged as if it were that time, like the watchdog's test clock); `{ since }` moves the window start; `{ plant: [...] }` adds fake records to the read, exactly where a search hit would land, to prove the demo guard (never written anywhere); `{ close_deals: [{ deal_id, stage, reason }] }` moves demo deals to `closedwon` / `closedlost` (it is how the live check closes deals). A deal moves only if it exists and every contact on it has an example.com email; anything else is refused and listed.

Not covered: more than 1,000 leads in a window (10 search pages; the summary says `TRUNCATED`); a lead's score is its latest routing score, not the score when it first came in; hours are wall-clock (same as the watchdog); the funnel counts the current state, so a lead rejected and later accepted counts as SQL.

## Outbound reply hand-off (feature 9, 1 Dec 2026)

An outbound agency (made up: "Wrenhollow Outbound") books replies to its cold emails and hands the useful ones to the seller's reps. A webhook-only workflow, "Inbound CRM: outbound reply hand-off" (`POST /webhook/outbound-reply-handoff`, behind the same `x-demo-key` as the other webhooks), takes one JSON body per reply: `reply_id`, `received_at`, `campaign`, `label`, the prospect (`email`, `first_name`, `last_name`, `title`, `company_name`, `company_domain`, `company_size`), `reply_text` and `thread` (the earlier emails, in order). `planReply()` in `handoff.js` decides every write; the workflow only reads, plans and writes.

**What each label does:**

| Label | What happens |
|---|---|
| `positive`, `info_request` | Hand-off: company (created or linked), contact, one thread note, one rep task due 4 h after `received_at`, priority MEDIUM; the contact is marked as an agency hand-off. |
| `neutral` | Hand-off with a 24 h answer time, priority LOW. |
| `wrong_person` | No rep task. A thread note and a referral task for the agency (`[agency] Referral: ...`, due 48 h after it is opened, MEDIUM) carrying the reply text in full; nothing is parsed out of it. A contact with no queue gets `routed_to = agency`. |
| `negative`, `unsubscribe` | Thread note only, no task; `agency_do_not_contact = true` on the contact. |
| `out_of_office` | Answered `200 { status: "ignored", reply_id, label }`; nothing is written to HubSpot. The log is the n8n execution of the webhook, which holds the reply id and label, for as long as n8n keeps executions; nothing is kept in HubSpot. |

Every stored reply adds one line to the contact's `agency_reply_log` (`reply_id|received|campaign|label`, newest last, 200 kept) and sets `handoff_source = agency`. Task subjects are `[<queue>] Hand-off: <name>[, <company>]`; every task body carries `Hand-off id:`, `Campaign:`, `Label:`, `Received:` and `They wrote:` lines, which the outcome, the watchdog and the report read back. The thread note shows the reply and the earlier emails as text (HTML-escaped), each reply under a `Reply <reply_id> (<label>, <campaign>, <time>)` line, capped at 60,000 characters (older thread emails are dropped first, and the note says so).

**Owner (the rep queue), first match wins:**

1. The contact's `routed_to`, if it is `enterprise_ae`, `midmarket_ae`, `smb_ae` or `sdr`. So a contact who came in through a form keeps their inbound owner: the hand-off is recorded on them, not a new route.
2. The company's `account_queue`.
3. Company size (the reply's `company_size`, else the company's `numberofemployees`): 1000+ `enterprise_ae`, 100-999 `midmarket_ae`, 1-99 `smb_ae`, the same bands as the inbound routing.
4. Size unknown: `sdr`.

The hand-off writes `routed_to` only on a contact that has none, fills only blank contact fields, and sets a company's `account_queue` only when it is blank and the owner is an AE queue. It never writes the inbound fields (`lead_score`, `routing_reason`, `last_submission_id`, `rep_decision`, `decision_queue`, `lifecyclestage`, `hs_lead_status`, the first-touch and last-touch fields).

**Answer times and starting priorities:** `positive` and `info_request` 4 h, MEDIUM; `neutral` 24 h, LOW. Due time = `received_at` + the answer time, so a reply that is already older than its answer time lands overdue. No hand-off starts at HIGH: HIGH on a hand-off task means "late".

**Duplicates, resumed runs and second replies:**

- A `reply_id` already in the contact's `agency_reply_log` is a duplicate: `status: "duplicate"`, nothing written. The contact is read by email with a GET, not a search, so a resend seconds later sees the first write.
- The log line is the last write of a run (order: company, contact, note, task, then the contact's hand-off fields). A `reply_id` found only in a `Reply <id>` line of the contact's notes or a `Hand-off id:` line of its tasks means an earlier run died half-way: the resend is `resumed` and writes only what is missing (never a second note or task), and always the contact's hand-off fields.
- A hand-off counts as open while `handoff_status = open` and its rep task is not completed. A rep task completed with no outcome leaves `handoff_status = open`, but the next reply opens a new hand-off (a new task), so it reaches a rep again. If the task cannot be found (its `Hand-off id:` line was edited away), the hand-off still counts as open.
- A new reply from a contact whose hand-off is open is `appended` to that hand-off's thread note and opens no second rep task. The note gets only the new reply; the earlier emails are already in it. A `wrong_person` reply still gets its referral task; a `negative` or `unsubscribe` reply still sets do-not-contact.
- A reply after the hand-off is closed opens a new hand-off (a new rep task and note); the contact's hand-off fields then describe the new one.

**Demo guard, two layers** (the test portal also holds real companies). At the door, `validateReply` refuses (400) an email that is not on example.com or the `not.a.real.lead.<id>@gmail.com` pattern, and a `company_domain` not on example.com. On the records read, `planReply` writes nothing (`status: "refused"`, 400) when the company found has a domain outside example.com or the contact found has an email that fails the same test. A free-mail address gets no company. `received_at` must be an ISO date-time or epoch milliseconds: missing, any other form, before 2020 (epoch seconds land there), or more than 5 minutes in the future is a 400. The outcome branch and the watchdog have the same guard on the record: an outcome for a contact that is not a demo record is a 409 with nothing written or shown, and a hand-off task with no contact or on a non-demo contact is listed in the watchdog's line and left alone.

**Inbound meets outbound.** Inbound first: the hand-off keeps the contact's rep queue (owner rule 1). Outbound first: the inbound router, unchanged, keeps an existing contact's queue only for the three AE queues and keeps a company's `account_queue`, so a hand-off contact owned by an AE queue stays there when it later fills a form. An inbound accept or reject and an outbound outcome on the same contact write different fields and do not overwrite each other.

**Outcomes** are their own branch of the rep decision webhook (`POST /webhook/inbound-rep-decision` with `{ email | contact_id, handoff_id, outcome, reason, dry_run }`; a body with `handoff_id` or `outcome` takes this branch, any other body the inbound accept / reject path, unchanged). Outcomes: `worked` (the rep answered and is in conversation), `meeting_booked`, `not_a_fit`, `wrong_person`, `already_in_pipeline`, `no_response_from_prospect`; every one except `worked` and `meeting_booked` needs a `reason` (500 characters kept). An outcome completes the hand-off's open rep task with one `Outcome:` line, then writes `handoff_outcome`, `handoff_outcome_reason`, `handoff_outcome_at` and `handoff_status = closed` on the contact, last. `wrong_person` also sets `handoff_queue = agency` and opens one referral task for the agency with the rep task's lines and the rep's reason. Answers: 400 for an unknown outcome or a missing reason, 404 for no such contact, 409 when `handoff_id` is not the contact's current hand-off, 200 `changed: false` when the same outcome is already recorded (a resend writes nothing).

**Watchdog.** The SLA watchdog's runs also look at hand-off tasks (`[<queue>] Hand-off: ...`), from the same searches as the inbound part. An open hand-off task past its due time is escalated once: priority HIGH, one line `Hand-off late: escalated <time> (due <time>, N min late; priority was X).` in its body, and a task for the rep's manager (`[sales_manager] Escalated hand-off: ...`, due 4 h after the escalation, HIGH). The line is what makes the next run leave the task alone. When a hand-off task is completed, the next run writes `First answer: N min (completed <time>, recorded <time>).` on it and `minutes_to_first_answer` on the contact = completed − `Received:`, in whole minutes; the contact holds only its latest hand-off. A task whose `Hand-off id:` or `Received:` line was edited away is listed as unreadable and never escalated. Each run's summary has the inbound line (`SLA watchdog ...`) and a separate `Hand-off watchdog ...` line.

**Report.** The funnel report gains a section, "Outbound replies handed over", read-only like the rest:

- **Counted contacts:** `handoff_source = agency` and a demo email (example.com or the made-up personal pattern); any other agency contact is left out and counted in `excluded_non_demo`. The outbound search has no email filter (it would drop the personal addresses), so this check in code is the outbound section's demo guard. The inbound sections keep their own search (`last_submission_id` is set); the hand-off never writes `last_submission_id`, so an outbound-only contact stays out of the inbound funnel and a contact with both histories is in both.
- **Replies:** `agency_reply_log` lines whose received time is inside the window, by campaign and label. `out_of_office` replies are not stored, so they are not counted.
- **Hand-offs:** one hand-off = one rep task, reached through a counted contact, whose `Received:` is inside the window (a contact with two hand-offs over time counts twice). Answered = the task is completed. In time = completed at or before its due time; late = after it. Open and overdue = open with its due time before the report's clock; pending = open and not due yet. Share answered in time = in time ÷ (in time + late + open and overdue).
- **Median minutes to first answer:** over the answered hand-off tasks in the window, the median of round((task completion time − the task's `Received:` time) ÷ 60,000); the mean of the middle two for an even count, n/a when none is answered. It is read from the tasks, never from the contact's `minutes_to_first_answer` (which holds only the latest hand-off), so it does not depend on a watchdog run.
- **Outcomes:** the task's `Outcome:` line; answered with no outcome is its own count. **Referrals:** `[agency] Referral:` tasks whose `Received:` is in the window, by their `Campaign:` line.
- One line compares the two sides over the same window: inbound leads, MQL, first touch inside the SLA and its median; outbound replies, hand-offs, first answer inside the deadline and its median.

**Test paths:** a hand-off or outcome body with `dry_run: true` reads the contact, its tasks and notes and writes nothing (the read-back); the watchdog's `{ now }`, `{ complete_task_ids }` and `{ read_task_ids }` and the funnel report's `{ now }` and `{ since }` as before. `handoff_live.js` runs the 24 seeded replies of `handoff-replies.csv` twice, the outcomes, the watchdog and the report, and recounts the report in SQL (`handoff_recount.sql`) from the CSV and its own scenario.

Not covered: no business hours (answer times are wall-clock, like the watchdog). An `sdr`-owned hand-off contact who later fills a form is re-routed by the inbound rules, as an inbound `sdr` contact is today (the inbound router keeps only AE owners), so "first owner wins" holds for AE owners and company owners only. An inbound accept or reject on a contact with an open hand-off leaves the hand-off alone, which is unit-tested and not run live. One open hand-off per contact. A contact's fields hold only its latest hand-off. `out_of_office` is not stored. Two first replies from one new company seconds apart can make two companies (HubSpot search lag; the hygiene job merges them only when one of their contacts also came in by form, because it reads form contacts only; two outbound-only copies stay until someone merges them). A corrected outcome does not undo a `wrong_person` referral (the queue stays `agency` and the referral task stays open). An outcome does not close the manager's escalation task. A failed outbound read gives the weekly report no outbound section (`outbound_error` says why); the inbound report is returned as it was. A rep who rewrites a task body takes it out of the watchdog (listed as unreadable). A failed watchdog run can create a second manager task. The watchdog reads 50 open and 50 completed tasks per run, shared with inbound. An inbound accept/reject can still be sent for an outbound-only contact in a rep queue.

## Buying committee (feature 10, 3 Dec 2026)

A B2B deal is bought by several people. Account-based sales teams track them and their part in the deal (the "buying committee"; working several of them at once is "multi-threading"). HubSpot has a contact field for it, "Buying role" (`hs_buying_role`); Salesforce's equivalent is Opportunity Contact Roles. A separate workflow, "Inbound CRM: buying committee", runs every night at 03:00 (after the hygiene job). Its schedule is **off** until the owner switches it on; today it runs only as a manual test execution (`{}` runs it, `{ dry_run: true }` plans and returns the read-back without writing, `{ now }` moves the clock). `committee.js` decides everything; the workflow reads, plans and writes.

**HubSpot's own field.** The job writes `hs_buying_role`, HubSpot's multi-select (read from this portal on 3 Dec: `BLOCKER`, `BUDGET_HOLDER`, `CHAMPION`, `DECISION_MAKER`, `END_USER`, `EXECUTIVE_SPONSOR`, `INFLUENCER`, `LEGAL_AND_COMPLIANCE`, `OTHER`; the API may write it). Roles live on the contact, not on the deal: this portal has no custom deal-contact association label (only HubSpot's unlabeled default), so a person has one set of roles across a company's deals. Two fields of ours sit next to it: `buying_role_source` (`title_rule`, `behaviour`, `rep`, or `enrichment` since feature 11: a contact the coverage job created, which this job keeps exactly as it keeps a rep's) and `buying_role_reason` (why).

**Which deals and which people.** Open deals: pipeline `default`, stage not closed won or lost, newest first, 100 per run. A deal's committee is the demo contacts linked to its company plus the contacts linked to the deal itself, so an agency contact at a company with an open deal is in it. A deal whose company is not on example.com is skipped whole (counted, nothing read about its people, nothing written); a contact whose email is not a demo email is never in a committee and never written. A deal with no company is listed and gets no task.

**Who sets the role, first match wins:**

1. **A rep.** `buying_role_source = rep` is never written by the job. A role a person changed in HubSpot's own screens counts the same: the job's reason starts `Set by the committee job: <the roles it wrote>.`, so when the stored roles differ from that list (or a role is set with no job reason at all), the job marks the contact `rep` once and leaves its roles alone.
2. **Behaviour: champion.** The person who raised their hand: a contact on an open deal who came in by form (`last_submission_id` set; only an AE-queue form lead opens a deal, and the routing links the deal to them), or a contact whose `agency_reply_log` holds a `positive` or `info_request` reply, unless the rep closed their latest hand-off as `wrong_person` or `not_a_fit`.
3. **The title.** Every contact also gets the title's role, champions too (the VP of Sales who asked for the demo is `CHAMPION` and `DECISION_MAKER`).

Source = `behaviour` when the roles include the champion, else `title_rule`. No usable title and no behaviour: no role. The job rewrites its own guesses only when they change (a new title, a deal that closed), so a second run with nothing new writes nothing.

**The title rule** uses the hygiene job's seniority and function (`hygiene.js`). The seller sells sales software, so the buying functions are sales and revenue operations. First match wins:

| Title | Role |
|---|---|
| legal, counsel, compliance, attorney, lawyer, privacy (any level) | `LEGAL_AND_COMPLIANCE` |
| C-level or VP in finance (CFO, VP Finance) | `BUDGET_HOLDER` |
| C-level or VP in sales or revenue operations (CRO, VP of Sales, COO, VP Revenue Operations) | `DECISION_MAKER` |
| founder, CEO, president, owner, managing director | `DECISION_MAKER` |
| C-level or VP elsewhere (CTO, CMO, VP Engineering) | `INFLUENCER` |
| director, head of, manager, lead (any function, finance included) | `INFLUENCER` |
| everyone else with a usable title (Account Executive, Analyst, SDR) | `END_USER` |
| student, intern, or no usable title | no role |

`BLOCKER`, `EXECUTIVE_SPONSOR` and `OTHER` are never guessed: a rep sets them.

**Coverage per open deal:** single-threaded = one contact; no decision maker = no contact holds `DECISION_MAKER` (an executive sponsor does not count); no champion = nobody holds `CHAMPION` (a flag only); covered = more than one contact, a decision maker and a champion. Coverage reads the roles as they stand after the run's own writes.

**The rep task.** A deal that is single-threaded or has no decision maker gets one task: `[<queue>] Multi-thread: find the decision maker at <company>`, or `... find a second contact at <company>` when its only contact is the decision maker. Queue = the company's `account_queue`, else the deal contact's rep queue, else `sdr`. Due 72 hours after the run, MEDIUM, linked to the deal and the deal's form contact. Its body's first line, `Committee check: deal <id>`, is what makes it once per deal: a task on the deal with that line (open or completed) means none is opened again, and a deal that later gains a decision maker keeps its task for the rep to close. Tasks are written before roles, so a run that dies half-way is finished by the next one without a second task.

**Rep override.** A branch of the rep decision webhook (`POST /webhook/inbound-rep-decision`, same `x-demo-key`): a body with `buying_role` takes it (a body with `handoff_id` or `outcome` still takes the outcome branch first, any other body the inbound accept / reject path). `{ email | contact_id, buying_role, dry_run }`; `buying_role` is one role or a list (any case; spaces or hyphens for underscores), or `"auto"` to hand the contact back to the job. Answers: 400 for an unknown role, an empty list, `auto` mixed with roles, or no email or id; 404 for no such contact; 409 for a contact that is not a demo record (nothing written or shown); 200 `changed: false` when it already holds exactly those roles from a rep (a resend writes nothing); 200 `changed: true` writes the roles, `buying_role_source = rep` and `buying_role_reason = Set by a rep <time>.`

**Report.** The funnel report gains a committee section after the outbound one, read-only like the rest, from the same reads as the job: open demo deals, single-threaded, no decision maker, no champion, covered, the committee contacts (each counted once), contacts per role and per source (`title_rule`, `behaviour`, `rep`, none). It counts what is stored and guesses nothing. A failed committee read gives no committee section (`committee_error` says why); the rest of the report is returned as it was. The live check recounts it in SQL (`committee_recount.sql`) from the rows the job's dry run read.

**Title check.** `committee-titles.csv` holds 40 made-up titles, the rule's guess and an empty `role_by_hand`; `node committee_score.js` prints agreement once Manveen fills it in (not yet scored).

Not covered: roles per deal (a person who champions one deal and blocks another holds both roles); the "wrong person" link (a hand-off reply naming someone else does not add them to the committee); more than 100 open deals per run (the summary says `truncated`); titles the hygiene rules do not know are read as individual contributors (`END_USER`); the task marker is a line in the body, so a rep who deletes it gets a second task; once 72 hours old, these tasks share the watchdog's 50 overdue-task reads (it skips them by subject); the inbound routing opens a deal per AE-queue form lead, so two people from one company who both ask for a demo make two deals with one committee.

## Account coverage (feature 11, built offline 9 Dec 2026; not run live yet)

Feature 10 asks of each open deal "does it hang on one person?". Account-based teams ask it of every target account, deal or not: do we have the people we need there, can we reach them, are they still there? Signals that fire on contacts (a job change, a reply, a visit) only fire on contacts the CRM holds. A separate workflow, "Inbound CRM: account coverage", runs every night at 04:00 (after the committee job). Its schedule is **off**; today it runs only as a manual test execution (`{}` runs it, `{ dry_run: true }` plans and returns what it read without writing, `{ now }` moves the clock, `{ mark_targets: [domains] }` only marks those demo companies as target accounts: the demo seed's step). `coverage.js` decides everything; the workflow reads, plans and writes. Nothing here has run against the portal yet.

**Target accounts.** A company is in scope when its domain is on example.com **and** it is marked a target account (`abm_target = true`; HubSpot's own `hs_is_target_account` is read by the setup's portal check, and one config line switches to it if it exists). Owning it is not enough: a target list is chosen. A marked company that is not on example.com is counted and nothing about it is read further. The AE is the company's `account_queue` (unowned: `sdr`).

**Seats** (`seats.json`; a seller sets its own). The seat follows from feature 10's role, the title's function (hygiene rules) and `numberofemployees`, never from a second title parser. The role read is the stored `hs_buying_role` when there is one (any source), else the title rule's.

| Seat | Buying role it maps to | Holds it |
|---|---|---|
| economic buyer | `BUDGET_HOLDER` | `BUDGET_HOLDER` (finance exec or VP); or `DECISION_MAKER` with the founder function at a company under 200 staff |
| operational owner | `DECISION_MAKER` | `DECISION_MAKER` with the sales or revenue operations function (CRO, VP of Sales, VP Revenue Operations, COO) |
| compliance owner | `LEGAL_AND_COMPLIANCE` | `LEGAL_AND_COMPLIANCE` |

One person may hold two seats; a seat may have several holders. A seat a rep set (`committee_seat_source = rep`) is never written by the job.

**Seat status, first that applies wins:** `filled` (a holder whose `email_status` is `valid` and `email_checked_at` is within 90 days), `unverified` (a holder, email catch-all, invalid, unknown or stale), `requested` (an AE asked), `left` (the holder left), `gap`.

**Buying-role sources, now four:** `title_rule` and `behaviour` (the committee job's guesses), `rep` (a person), `enrichment` (a contact the coverage job created). The coverage job writes `hs_buying_role`, `buying_role_source = enrichment` and `buying_role_reason` only on contacts it creates (the title rule's role plus each seat's mapped role, so a founder at 60 staff is `BUDGET_HOLDER;DECISION_MAKER`); the committee job keeps an `enrichment` role exactly as it keeps a rep's.

**Each run, in order:**

1. **Repair.** A demo contact the provider lists at a target account, on that account's own domain, found by email with no company at all, is linked to the account (company first) and counts for its seat. That is the contact a create left behind when its company link failed; without this the duplicate guard would block it for good.
2. **Job change.** The provider is asked about every seat holder. One who works elsewhere now gets `job_change = left`, `former_seat`, and loses `committee_seat` (unless a rep set it) and `targeting`. The contact stays at the old company as the record of the departure: never moved, never deleted.
3. **Email recheck.** Holders checked more than 90 days ago (or never), oldest first, at most 50 a run.
4. **Fill.** Requested seats first, then `left` and `gap` seats. From the provider's people at the account's domain who fit the seat: the first with a `valid` email; else the best other (catch-all, then unknown) as unverified; never an invalid one. A requested seat held only by an unverified person takes a valid person only. A person is created only when no contact anywhere has that email, linked company first. At most 20 creates a run (the rest counted). A mover whose new company is a target account and who fits a seat there is created there with the new email.
5. **Reporting lines.** `reports_to_email` keeps a manager only when that manager is a contact at the same company; else it is cleared and counted. The org chart is drawn at read time and a loop is broken there (and counted).
6. **Seats** written on every in-scope contact the job may write.
7. **Targeting.** A verified holder gets `abm;sequence;signals`, an unverified one `signals` only (no email goes to an unverified address). Each first add posts one event per contact and seat to the outbound tool's webhook (here an 11th workflow, "Inbound CRM: targeting capture", which stores each event once by contact id and seat, behind an `x-capture-key` header). **Only adds wait for the post:** `targeting` and `targeting_event_at` are written after the post answers 200, and a failed post writes no add (the next run posts again; the capture dedupes). **Removals never wait:** a leaver's cleared targeting, or `sequence` and `abm` taken off an email that is no longer verified, go out with the contact update, before the post and whatever it answers.
8. **Requests** whose seat is now filled are cleared from `coverage_requested`.

A second run with nothing new writes nothing.

**Rep decision webhook, now four kinds of body** (`POST /webhook/inbound-rep-decision`, same `x-demo-key`): a decision or a hand-off outcome, `buying_role`, `seat`, and `action: "fill_request"`. A body carrying two kinds is a 400 before any branch (one change per call). The branches run in this order: hand-off outcome, buying role, seat, fill request, then the inbound accept / reject path.

- **Seat:** `{ email | contact_id, seat: <id or list> | "auto", dry_run }`. 400 for an unknown seat, `auto` mixed with seats, or no email or id; 404 no such contact; 409 not a demo record (nothing written or shown); 200 `changed: false` when the rep already set exactly those seats; 200 `changed: true` writes `committee_seat` and `committee_seat_source = rep`; `auto` hands a rep's seats back to the job.
- **Fill request:** `{ company_domain | company_id, seat, action: "fill_request", dry_run }`. 400 for an unknown seat, more than one seat, or no company; 404 no such company; 409 not on example.com, or not a target account (the company's people are never read in either case); 200 `changed: false` when the seat is already requested or already filled; 200 `changed: true` adds the seat to the company's `coverage_requested`, and the next run fills it first.

**AE page.** `coverage_page.js` renders one HTML page per AE queue from a run's `accounts` (reads only): rows are accounts, cells are seats with their status and the holder's name (or who left), the org chart under each account. Offline it renders the fixture world's demo story: `coverage-pages/<queue>.html`.

**Report.** The funnel report gains a coverage section after the committee one, read-only: target accounts, seats by status, fully covered accounts, contacts added by enrichment, people who left, emails rechecked in the last 7 days (a contact's first check when it was added is not a recheck). It counts the stored `committee_seat`, never a guess. A failed read gives no coverage section (`coverage_error` says why); the rest of the report is as it was. The live check recounts it in SQL (`coverage_recount.sql`) from the rows it read.

Not covered: the people provider and the email verifier are fixtures (`coverage_provider.js` over `people-fixture.csv`; a real one costs per lookup and replaces that one file); one HubSpot user, so an "AE" is a queue; reporting lines are only as good as the provider's `reports_to_email`; 100 target accounts a run (the summary says `truncated`); the fixture's mover and new hire start on 2027-03-01, so the live run 1 must come before that date (or pass a `now` before it) and run 4 passes run 1 + 91 days; a contact linked to some other company is never re-linked by the repair; HubSpot ABM tools and sequences that need paid seats are not used: "targeting" is the field plus one event.
