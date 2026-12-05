# Account coverage: design (5 Dec 2026, draft for Manveen's approval)

## Intent

Feature 11. Feature 10 looks at open deals and asks "does this deal hang on one person?". Account-based teams ask an earlier question about every target account, deal or not: "do we have the people we need to sell here, can we reach them, and are they still there?". Signals that fire on contacts (a job change, a reply, a page visit) only fire on contacts the CRM already holds, so a missing person is a missing signal.

Manveen, 5 Dec, pasting the plan he wants it built to:

> Every in-scope account needs its current decision makers in HubSpot and in our targeting, because contact-level signals only fire on contacts we already have.
> Coverage target (proposed): a verified contact for each decision-maker role on every account (economic buyer, [the owner of the function the product serves], and [the compliance owner]).

(Bracketed: the plan's two product-specific seat names, left out of this public repo.)
> Reporting lines: map who reports to whom around each decision maker, so AEs can see the org chart on every account.
> Fill gaps: enrich missing roles, add them to HubSpot with a buying role property, and add them to targeting (ABM, sequences, signal monitoring) automatically.
> Stay current: job-change tracking catches departures and new hires; work emails get revalidated on a regular schedule.
> AE visibility: each AE gets a coverage view of their accounts with open gaps, and can request a role be filled.

And: "i want to do this for public demo portfolio to get idea". The repo is public, so the seats are named for the demo's made-up seller (a B2B sales-software company), never for the plan's source: **economic buyer, operational owner, compliance owner**. Seat names live in a config file, so another seller sets their own.

## Goals

1. **Seats.** `seats.json` lists the seats a target account needs. Each seat: id, label, the `hs_buying_role` it maps to, and the title rule that fills it.
2. **Coverage per target account.** For each seat: `filled` (a contact in the seat with a verified, recently checked work email), `unverified` (a contact, but the email is not verified or the check is stale), `left` (the person in it left the company), `requested` (an AE asked for it to be filled) or `gap`.
3. **Reporting lines.** A contact can name their manager; the coverage view draws the org chart around the seat holders.
4. **Fill gaps** from a people provider: a found person becomes a HubSpot contact with their seat, buying role and email status, and is added to targeting.
5. **Stay current.** A job-change check marks people who left (the seat becomes a gap) and picks up new hires into an empty seat; work emails are rechecked on a schedule.
6. **AE view.** One HTML page per AE queue: their accounts × seats, with gaps, the org chart and what was asked for. An AE can request a seat be filled through the rep decision webhook.
7. The weekly funnel report gains a coverage section, checked against an independent SQL recount.

## Non-goals

- A real people provider or email verifier. The demo uses a **fixture provider** (`people-fixture.csv`, made-up people, some with bad emails, some who move company) behind the same function a real provider would sit behind. No paid call is made.
- HubSpot sequences and ABM tools that need paid seats. "Targeting" in the demo is fields plus one outbound event per contact (below).
- An AI step. Rules only.
- Replacing feature 10. Deal-level multi-threading stays; this adds the account level.

## Anti-goals (a failure even if it works)

- A write to a record that is not demo data (same guard as feature 10).
- Any word in the repo, data or video that points at the plan's real source (no words for the real product's domain, no client names; a check greps for the words, kept outside the repo).
- An enrichment run that creates a duplicate contact or a second company.
- Automation overwriting a seat or role a rep set.
- Breaking the earlier features: every unit test and live check that the change touches must pass again.

## Rules (proposed; my calls are marked "my call")

### Target accounts
A company is in scope only when it is a demo company (`example.com` domain) **and** is marked a target account. Owning it (`account_queue`) is not enough: the funnel's ~300 leads made many owned demo companies, and an ABM list is chosen, not inherited. The portal check first reads whether HubSpot's own target-account field (`hs_is_target_account`) exists on this free portal; if not, a custom `abm_target` checkbox is used (unverified which: the setup run decides). The seed marks only the 6 coverage companies. The AE is the company's `account_queue` (an unowned target account shows under `sdr`).

### Seats (demo config, `seats.json`)
| Seat | Buying role written | Title rule (first match) |
|---|---|---|
| economic buyer | `BUDGET_HOLDER` | feature 10 gives `BUDGET_HOLDER` (finance exec or VP); or, at a company under 200 staff (`numberofemployees`), the founder function |
| operational owner | `DECISION_MAKER` | feature 10 gives `DECISION_MAKER` and the function is sales or revenue operations (CRO, VP of Sales, VP Revenue Operations, COO) |
| compliance owner | `LEGAL_AND_COMPLIANCE` | feature 10 gives `LEGAL_AND_COMPLIANCE` |

My call: a seat is derived from feature 10's role plus the function and staff count, never from a second title parser. So Manveen's 40 hand labels (`committee-titles.csv`) score the role rule, and the seat follows from it with no new guessing. One person may hold more than one seat when more than one row matches (a COO at a 60-person company who also holds the founder function is economic buyer and operational owner); a seat can hold more than one person and is filled when at least one holder is verified.

Where it lives: `committee_seat` (multi-select of seat ids) and `committee_seat_source` (`title_rule`, `enrichment`, `rep`) on the contact. A rep sets it through the rep decision webhook (`{ email | contact_id, seat: <id or list> | "auto" }`); a `rep` seat is never written by the job.

Who owns which field: the coverage job writes `committee_seat*` on any in-scope contact, but writes `hs_buying_role` only on contacts it creates (source `enrichment`, a new option of `buying_role_source`). Feature 10's committee job treats `enrichment` like `rep` (never rewrites it). Contacts the coverage job adds at a company with an open deal join that deal's committee in feature 10, which is the point (they close multi-thread gaps); feature 10's live check computes its expected numbers from the portal, so it re-baselines rather than breaks.

### Verified email
New contact fields: `email_status` (`valid`, `invalid`, `catch_all`, `unknown`) and `email_checked_at`. Verified = `valid` and checked within 90 days (my call: 90). The fixture verifier answers from `people-fixture.csv`; a real one (the agency's waterfall, for example) would replace one function. Catch-all counts as unverified.

### Reporting lines
New contact field `reports_to_email`: the manager's email, kept only when that manager is a contact at the same company (else cleared, counted as `manager_unknown`). The org chart is built from these links at read time; a loop is broken and counted. My call: a property, not a HubSpot contact-to-contact association label, because whether a free portal can create custom labels is unverified (feature 10's portal check found none) and a property shows in the contact view with no setup.

### Fill gaps
For each `gap` or `requested` seat (requested first), the job asks the provider for people at the company's domain whose title fills the seat. It takes the first person with a `valid` email; if none, the best other one is added as `unverified`. A person is created only when no contact has that email; the company link is made company first, contact second (as feature 2 does, so HubSpot's auto-create makes no second company). New contacts get `committee_seat`, `hs_buying_role`, `buying_role_source = enrichment`, `buying_role_reason`, `email_status`, `email_checked_at`, `reports_to_email`. At most 20 creates per run (my call), counted when cut.

### Targeting
New contact field `targeting` (multi-select: `abm`, `sequence`, `signals`). A verified seat holder gets all three; unverified gets `signals` only (no email goes to an unverified address). Each first add also posts one event to the outbound tool's webhook: an 11th workflow, "Inbound CRM: targeting capture" (webhook only, activated by `deploy.py`, demo data only), that stores each event so it is visible and countable. Order: post the event, then write `targeting` and `targeting_event_at`; if the post fails, nothing is written and the next run retries. If the post succeeds and the write fails, the next run posts again, so the capture dedupes by contact id and seat (at least once, counted once).

### Stay current
- **Job change.** The provider is asked about every seat holder: a person whose current company differs gets `job_change = left` and `former_seat = <seat ids>`, `committee_seat` and `targeting` are cleared, and the contact stays at the old company as the record of the departure (no re-association, no delete). The seat shows `left` until filled again, on the same run if the provider has someone. If the person's new company is itself a target account and they fit a seat there, the fill step creates them there as a new contact with their new email (a different email, so no duplicate). A new person at the account who fits an empty seat is picked up by the fill step.
- **Seat status, when more than one applies:** `filled` > `unverified` > `requested` > `left` > `gap`.
- **Email recheck.** Holders whose `email_checked_at` is older than 90 days are rechecked, oldest first, at most 50 per run (my call).
- Both run in a 10th workflow, "Inbound CRM: account coverage", nightly at 04:00 after the committee job, schedule off like the others. `{}` runs it, `{ dry_run: true }` plans without writing, `{ now }` moves the clock (so "90 days later" can be tested).

### AE request
A branch of the rep decision webhook: `{ company_domain | company_id, seat, action: "fill_request" }`. 400 unknown seat or no company; 404 no such company; 409 not demo data; 200 `changed: false` when already requested or filled. It writes the seat into a company field `coverage_requested` (multi-select of seat ids) and the next run fills it first. My call: no task for a research team, since the job does the filling; the AE sees the result on their page.

The rep decision webhook now takes four kinds of body: a decision or hand-off outcome, `buying_role`, `seat`, and `action: "fill_request"`. A body carrying more than one of them is a 400 (one change per call).

### AE view
`coverage_page.js` renders one page per AE queue from a dry-run read (the same way `funnel_page.js` renders the funnel): each account as a row, each seat as a cell (filled / unverified / left / requested / gap, with the person's name), and the org chart under the account. Made-up data only; it reads, it writes nothing.

### Report section
The funnel report adds `coverage`: target accounts, seats filled / unverified / left / requested / gap, fully covered accounts, contacts added by enrichment, people who left, emails rechecked. The live check recounts it in SQL (`coverage_recount.sql`) from the rows the dry run read.

## Synthetic data

The 4 feature 10 companies plus 2 new ones (made-up names, searched before use, `<slug>.coverage.example.com`). `people-fixture.csv` holds, per company, people for each seat: some valid, one catch-all, one invalid, one who moved to another demo company, one new hire who appears only in the "later" pass, and manager links that include one loop and one manager who is not a contact.

Expected on run 1 (to be computed by `coverage_live.js plan` before the live run, then printed by the run and compared): every seat outcome above appears at least once, and run 2 writes nothing.

## Tests (what "done" means)

1. Unit tests for: the seat rule per title, rep wins, verified vs stale vs catch-all, fill order (requested first), no duplicate contact or company, the 20-create cap, targeting adds and the no-email-to-unverified rule, job change (left, refilled, new hire), the recheck cap and order, reporting lines (unknown manager, loop), the request webhook's 400/404/409/no-change, the report section by hand and against the SQL recount, the demo guard, code in sync with the exports.
2. Live: seed, run 1, run 2 writes nothing, an AE request then run 3 fills it, the clock moved 91 days then run 4 rechecks and catches the mover, the report twice (no writes), the report = the SQL recount, the AE page rendered.
3. The earlier live checks that the change touches pass again (replay, rep decisions, hand-off, committee).
4. README, RULES, fields.md, RESULTS state only what a run printed.

## Settled after the builder check (5 Dec; my calls, Manveen's to overrule)

- Seats derive from feature 10's role, function and staff count; no second title parser. The 40 hand labels stay valid.
- `hs_buying_role` is written by the coverage job only on contacts it creates; feature 10 treats source `enrichment` as protected.
- Scope is target accounts only (marked), not every owned account.
- A mover stays at the old company marked `left`; a new contact is made only at a target account, with the new email.
- Seat status precedence: filled, unverified, requested, left, gap.
- The targeting event is at least once, deduped by the capture workflow; the capture is an 11th workflow.
- One change per webhook call.

## Left to the builder

File layout, test names, node names, the exact fixture rows (within the rules above), page styling.

## Known limits (go to README / RULES)

- The provider and verifier are fixtures; real ones cost money per lookup and are not in this repo.
- One HubSpot user, so an "AE" is a queue, as everywhere else in the build.
- Reporting lines are only as good as the `reports_to_email` the provider gives.
