# Outbound reply hand-off: design (1 Dec 2026)

## Intent

A second entry point for this CRM. Today it handles inbound form fills. This adds the other way leads arrive at many B2B companies: an outbound agency runs cold email for the company, a prospect replies with interest, and the agency hands that reply to the company's sales team in the company's HubSpot.

The scenario is modeled on a real agency/client setup, but nothing real goes in: made-up company, made-up reps, made-up replies, a test HubSpot portal. Its purpose is a portfolio piece Manveen can show a GTM hiring manager: one HubSpot fed by inbound and outbound, with the same routing, deadlines, rep decisions and weekly report covering both.

The problem it solves, as an agency sees it: positive replies die after the hand-off. The client's rep doesn't see the reply, sees it late, or has no context, and the agency can't show what happened to the conversations it produced.

## Goals

1. A reply posted to a webhook lands in HubSpot as one company (one per domain), one contact, a note with the full thread, and a task for the right rep, due inside an agreed answer time.
2. The right rep is picked by rules: the company's existing owner first, then made-up territories.
3. A late hand-off is escalated once, and the time to the rep's first answer is recorded.
4. The rep closes the hand-off with an outcome and a reason. A "wrong person" outcome goes back to the agency as a referral.
5. The weekly report gains an outbound section per campaign: replies handed over, median time to first answer, answer-time deadlines hit, outcomes, and inbound and outbound side by side.
6. Everything is tested the way the inbound side was: unit tests per rule, a live replay run twice (the second run creates nothing), and the report checked against an independent recount.

## Non-goals

- The agency never answers, books or chases for the client. The CRM only hands over and measures.
- No meeting booking or calendar sync. "Meeting booked" may appear only as an outcome a rep picks.
- No connection to Smartlead or any real sending tool. Replies are posted to the webhook, shaped like a reply router's output.
- No AI step. Labels arrive already set on the reply, as they would from an agency's router.

## Anti-goals (a failure even if it works)

- Anything that identifies a real agency, client, prospect, campaign or workspace: names, domains, screenshots, copy.
- A claim in the README or RESULTS that a run didn't prove.
- Breaking the inbound side. Every existing test and live check must still pass after this lands.

## Constraints

- All data is made up. Company domains are reserved `example.com` subdomains, like the inbound data.
- The seller stays the one made-up company the inbound side already uses, so one portal has one seller. (Open: Manveen first agreed to a different made-up seller; see Open questions.)
- n8n: Manveen's personal project folder on the agency's self-hosted n8n, with the test portal's own HubSpot credential. Never a client credential, never another workflow. On camera: the canvas only, no server address, no other workflows, no credentials panel.
- Same repo, same style: plain JavaScript rule files with tests, n8n runs the same file, `deploy.py` builds the workflows and refuses drift between live code and the tested file.
- Webhook protected by the shared key, like the form webhook (401 and no writes without it).

## The reply (input)

One JSON body per reply: `reply_id` (unique), `received_at`, `campaign`, `label`, the prospect (`email`, `first_name`, `last_name`, `title`, `company_name`, `company_domain`, `company_size` if known), `reply_text`, and `thread` (the earlier emails in order: who, when, text).

Labels, as an agency router sets them: `positive`, `info_request`, `wrong_person`, `neutral`, `negative`, `unsubscribe`, `out_of_office`.

## Rules (decided here)

| Label | What happens |
|---|---|
| `positive`, `info_request` | Hand-off: company, contact, thread note, task to the owning rep due inside the answer time, contact marked as an agency-sourced hand-off. |
| `neutral` | Hand-off with a longer answer time (lower priority). |
| `wrong_person` | No rep task. A note on the contact and a referral task back to the agency's queue, so the agency can contact the named person. |
| `negative`, `unsubscribe` | Note only, no task; the contact is marked do-not-contact for agency outbound. |
| `out_of_office` | Ignored (logged, nothing written). |

- **Owner:** see "Settled after the builder check" below.
- **Duplicate:** the same `reply_id` twice writes nothing the second time. A new reply from a contact with an open hand-off adds to the thread note and does not create a second task.
- **Inbound and outbound meet:** a contact who already came in through a form keeps their inbound owner. The hand-off is recorded on them, not a new route.

## Rep outcome

Reuses the decision webhook. Outcomes: `worked` (the rep answered and is in conversation), `meeting_booked`, `not_a_fit`, `wrong_person`, `already_in_pipeline`, `no_response_from_prospect`. Every outcome except `worked` and `meeting_booked` needs a reason. `wrong_person` goes back to the agency as a referral.

## Watchdog

Extends the SLA watchdog: an overdue hand-off task is escalated once (raised priority plus a task for the rep's manager), and `minutes_to_first_answer` is recorded when the rep completes the task. Like the others, the schedule stays off on the test portal and runs as test runs.

## Report

The funnel report gains an outbound section: per campaign, replies by label, hand-offs, median minutes to first answer, the share answered inside the deadline, outcomes, and referrals returned. Plus one inbound-vs-outbound comparison line. Same rule as before: its numbers must equal an independent recount from the generator's ground truth.

## Tests (what "done" means)

1. Unit tests for every rule above, including each label, owner precedence, duplicates, and inbound-meets-outbound.
2. A seeded set of made-up replies covering every label and edge case, sent live twice: pass 2 creates nothing.
3. A live run of rep outcomes and the watchdog through their test paths, read back from HubSpot.
4. The report equals an independent recount; a second run gives identical numbers and writes nothing.
5. All existing inbound tests and live checks pass again after a reset.
6. README and RESULTS updated with only what the runs showed; then the walkthrough Loom.

## Time (my call, not his)

Manveen didn't set a budget. Assumed: about a week of evenings. If it runs over, cut in this order: the inbound-vs-outbound comparison line, then neutral's separate answer time, then the referral task (keep the note).

## Settled after the builder check (my calls, his to overrule)

- **Reps are queues, as on the inbound side.** The portal has one HubSpot user; a "rep" is a `routed_to` queue, as today. Hand-offs go to the existing rep queues (`enterprise_ae`, `midmarket_ae`, `smb_ae`, `sdr`). The manager escalation is a second task tagged for a new `sales_manager` queue value; agency referrals go to a new `agency` queue value. No real HubSpot owners.
- **Owner order:** the contact's current `routed_to` if it's a rep queue; else the company's `account_queue`; else company size (the inbound size bands); size unknown goes to `sdr`. No region: the reply has no reliable location field, so territories are size bands only. When inbound and outbound would disagree, the first owner wins.
- **Outcomes are their own branch** of the decision webhook, keyed by `handoff_id` (the `reply_id` that opened the hand-off), with their own fields. An inbound accept/reject and an outbound hand-off on the same contact don't overwrite each other.
- **First answer = the hand-off task completed**, as on the inbound side. A completed task with no outcome is counted in the report as "answered, no outcome".
- **Referrals carry the reply text.** No name or email is parsed out of it; the agency reads it.
- **Funnel guard:** a contact counts as outbound when `handoff_source = agency`. A contact with both histories counts in both sections.

## Left to the builder

Exact field names and types (add them to `fields.md`), answer-time values per label, the territory table, the made-up reps, the size of the seeded reply set, how the report lays out the new section, and file names.

## Open questions

None. Seller, settled 1 Dec: keep the existing made-up B2B sales-software seller, no relabeling (the session's recommendation; Manveen said "go ahead" without choosing, so it is his to overrule). The agency is a made-up outbound agency working for that seller.
