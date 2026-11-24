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
