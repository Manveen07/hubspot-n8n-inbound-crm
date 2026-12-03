# Buying committee: design (3 Dec 2026)

## Intent

Feature 10. A B2B deal is rarely bought by one person. Account-based sales teams track the people around a deal and their part in it (a "buying committee"; working several of them at once is "multi-threading"). HubSpot has a native contact field for it, "Buying role" (`hs_buying_role`); Salesforce's equivalent is Opportunity Contact Roles.

Manveen, 3 Dec: "I'm thinking maybe we should put in the CRM project the buy committee, like the whole relationship that we should have, that who is the champion, who is the influencer, who's the all ...". He records the walkthrough Loom on the weekend of 5-6 Dec, so the feature must be live and checked by Friday 4 Dec night.

The feature needs a result it can show, not just a field: every open deal gets a coverage check (who is on it, in which role, and what is missing), a rep is told once when a deal hangs on one person or has no decision maker, and the weekly report counts it.

## Goals

1. Every contact at a company with an open deal gets a buying-role guess, with where the guess came from (`buying_role_source`) and why (`buying_role_reason`).
2. A rep can set a contact's role through the rep decision webhook. A rep's role always wins: no run of the job overwrites it.
3. Per open deal: its committee (the company's contacts and their roles) and three flags: single-threaded (one contact), no decision maker, no champion.
4. A deal that is single-threaded or has no decision maker gets one rep task, once (a rerun creates nothing).
5. The weekly funnel report gains a committee section, checked against an independent SQL recount.
6. A measured result for the title rule: 40 made-up job titles with the rule's guess and an empty column for Manveen's own labels, plus a scorer. No accuracy number is claimed until he labels them.

## Non-goals

- The "wrong person" link: a hand-off reply that says "talk to Sam" would add Sam to the committee. Next step, listed under Known limits.
- Deal-level roles. Roles live on the contact (see "HubSpot facts").
- Enrichment or people search to fill a committee. The rep finds the missing people; the CRM says who is missing.
- Any AI step. Rules only.

## Anti-goals (a failure even if it works)

- A write to a record that is not demo data (the portal also holds real companies; the hygiene job once rewrote 44 of them, RESULTS.md:154).
- Automation overwriting a role a person set.
- An accuracy number for the title rule that Manveen's labels did not produce. Labels by Claude don't count as his.
- Breaking the inbound or outbound side: every earlier test and live check must still pass.

## HubSpot facts (verified live, 3 Dec, setup execution 373042)

The setup workflow gained a read-only "portal check" branch (`Read buying role field`, `Read deal-contact labels`, `Read task-deal labels`, `Portal check`). Its output:

- `hs_buying_role` exists: HubSpot-defined, `enumeration` / `checkbox` (a multi-select), `readOnlyValue: false` (the API may write it). Values: `BLOCKER`, `BUDGET_HOLDER`, `CHAMPION`, `DECISION_MAKER`, `END_USER`, `EXECUTIVE_SPONSOR`, `INFLUENCER`, `LEGAL_AND_COMPLIANCE`, `OTHER`.
- Deal-to-contact associations: only HubSpot's unlabeled default (typeId 3). No custom label exists on this portal.
- Task-to-deal: HubSpot's default, typeId 216.

Decisions from these:

- **The job writes HubSpot's own `hs_buying_role`**, no custom role field: it exists, the API may write it, and a rep sees it in HubSpot's own UI. Because it is multi-select, a contact can hold two roles, which matches reality (the VP of Sales who asks for the demo is both champion and decision maker).
- **Roles on the contact, not on the deal-contact association.** The portal has no custom association label, and making one is a schema change to the portal that was not tried (whether a free portal may create custom association labels is unverified). Roles on the contact also show in HubSpot's contact view without extra setup. Cost: a person has one set of roles across all of a company's deals (Known limits).

## Rules (decided here)

### Scope

The job looks at **open deals**: pipeline `default`, stage not `closedwon` / `closedlost`, newest first, at most 100 per run (the summary says `truncated` above that). A deal's **committee** is the demo contacts linked to its company, plus the contacts linked to the deal itself. A deal whose company is not on example.com is skipped entirely (counted, nothing read further or written). A contact whose email is not a demo email (example.com, or the made-up `not.a.real.lead.<id>@gmail.com`) is left out of every committee and never written. A deal with no company is listed as `no_company` and gets no task.

So hand-off contacts are in: an agency contact at a company with an open deal is in that deal's committee (on the demo data: Rhea, a positive reply at Lumen Health, where two form leads opened deals).

### Who sets the role, and which source wins

`buying_role_source` = `title_rule` | `behaviour` | `rep`.

1. **Rep.** A contact whose `buying_role_source` is `rep` is never written by the job. The same holds for a role a person changed in HubSpot's own UI: the job's reason line starts `Set by the committee job: <the roles it wrote>.`; when the stored `hs_buying_role` differs from that list, or a role is set with no job reason at all, a person changed it, and the job marks the contact `rep` (once) and leaves the roles alone.
2. **Behaviour: champion.** The person who raised their hand is the champion guess:
   - a contact linked to an open deal who came in by form (`last_submission_id` set): the inbound routing links the deal to the form submitter, and only an AE-queue lead opens a deal;
   - a contact whose `agency_reply_log` holds a `positive` or `info_request` reply, unless the rep closed their latest hand-off as `wrong_person` or `not_a_fit`.
3. **Title rule.** Every contact also gets the title's role (below). A champion keeps it too: `CHAMPION;DECISION_MAKER` for a VP of Sales who filled the demo form.

Source = `behaviour` when the roles include the behaviour champion, else `title_rule` when the title gave a role. A contact with no usable title and no behaviour gets no role (blank) and no source.

The job rewrites a `title_rule` / `behaviour` contact only when its computed roles or source differ from what is stored (a title change, a deal that closed). A second run with nothing changed writes nothing.

### The title rule (seniority and function from the hygiene job's mapping, `hygiene.js` `seniorityOf` / `functionOf`)

First match wins:

| Title | Role |
|---|---|
| legal, counsel, compliance, attorney, lawyer, privacy (any level) | `LEGAL_AND_COMPLIANCE` |
| exec or VP, finance function (CFO, VP Finance; a Finance Director is a director, below) | `BUDGET_HOLDER` |
| exec or VP in a buying function: sales or revops-ops (CRO, VP of Sales, VP Revenue Operations, COO) | `DECISION_MAKER` |
| founder function (Founder, CEO, President, Owner, Managing Director) | `DECISION_MAKER` |
| exec or VP in any other function (CTO, CMO, VP Engineering) | `INFLUENCER` |
| director or manager, any function (Head of Sales, Sales Manager, Finance Director) | `INFLUENCER` |
| individual contributor (no level word: Account Executive, Analyst, SDR) | `END_USER` |
| student, or no usable title | no role |

The seller is the made-up B2B sales-software company, so the buying functions are sales and revenue operations. Blocker and Executive sponsor are never guessed: a rep sets them. "Other" is never used.

### Coverage per open deal

- **single-threaded**: the committee has one contact.
- **no decision maker**: no committee contact holds `DECISION_MAKER` (an executive sponsor does not count).
- **no champion**: no committee contact holds `CHAMPION`. A flag only: no task.

Coverage reads the roles as they stand after this run's writes (a rep's role as stored).

### The rep task

A deal that is single-threaded or has no decision maker gets ONE task:

- subject `[<queue>] Multi-thread: find the decision maker at <company>` when it has no decision maker, else `[<queue>] Multi-thread: find a second contact at <company>` (single-threaded, and the one contact is the decision maker);
- queue = the company's `account_queue`, else the deal contact's `routed_to` when it is a rep queue, else `sdr`;
- due 72 hours after the run, priority MEDIUM, type TODO, linked to the deal (typeId 216) and to the deal's form contact (typeId 204, so the reset archives it with the contact);
- body: the line `Committee check: deal <deal id>`, the deal, each committee member with roles and source, and what is missing.

Once per deal: a task linked to the deal that carries the `Committee check: deal <id>` line (open or completed) means none is made again. A deal that later gains a decision maker keeps its task; the rep closes it.

The subject never starts `[queue] First touch: ` or `[queue] Hand-off: `, so the watchdog, the decision path, the hygiene job and the report's first-touch and hand-off counts never treat it as theirs.

### Rep override

A branch of the rep decision webhook (`POST /webhook/inbound-rep-decision`, same key): a body with `buying_role` takes it.

`{ email | contact_id, buying_role, dry_run }`. `buying_role` = one role or a list (any of the 9 HubSpot values, any case, spaces or hyphens for underscores), or `"auto"` to hand the contact back to the job (roles, source and reason cleared; the next run guesses again).

- 400: a role outside the 9, an empty list, `auto` mixed with roles, or no email / contact id.
- 404: no such contact.
- 409: the contact is not a demo record (nothing written or shown).
- 200 `changed: false`: the contact already holds exactly these roles with source `rep` (a resend writes nothing).
- 200 `changed: true`: writes `hs_buying_role`, `buying_role_source = rep`, `buying_role_reason = Set by a rep <ISO time>.`

### Report section

After the outbound section, the funnel report reads the same open deals (search and batch reads only) and adds `committee`: open demo deals, single-threaded, no decision maker, no champion, fully covered (more than one contact, a decision maker and a champion), committee contacts, contacts by role, contacts by source (`title_rule`, `behaviour`, `rep`, none), and the deals skipped by the demo guard. It reports what is stored; it guesses nothing. The live check recounts the same numbers in SQL (`committee_recount.sql`, `node:sqlite`) from the rows the committee job's dry run read.

## Where it runs (decided: a 9th workflow)

The brief preferred the nightly hygiene workflow if it fit cleanly. It does not: hygiene starts from form contacts (`last_submission_id`, the 100 oldest) and reaches companies through them, while the committee starts from open deals and must include agency contacts that never filled a form. In hygiene it would be a second, unrelated chain of reads under the same trigger, its new writes would change what the hygiene live check sees, and once the 300 funnel leads are in the portal the 100-oldest cut would hide the newest deals. So: a 9th workflow, **"Inbound CRM: buying committee"**, nightly at 03:00 (after hygiene at 02:00), schedule off like the others, a `Test run` webhook run only as a manual execution (`{}` runs it, `{ dry_run: true }` plans and returns the read-back without writing, `{ now }` moves the clock for due dates). The cost is one more workflow to deploy and one more id in `.env` (`INBOUND_WF_COMMITTEE_ID`).

## Synthetic data

`committee-leads.csv`, posted through the existing routing webhook in file order (people from the company first, the demo request last, so only the last one reaches an AE queue and the company has one deal: the router opens a deal per AE-queue contact, and once a company is owned every later person from it goes to the same AE queue and would open another).

| Company (made up) | Staff | People, in order | Expected |
|---|---|---|---|
| Quarlton Systems | 2,400 | VP of Sales, Chief Financial Officer, General Counsel, Sales Development Representative (low-intent forms → `sdr`), then Director of Sales Operations (demo form → `enterprise_ae`, deal) | covered: DM, budget holder, legal, end user, champion; no task |
| Brindlecove Health | 300 | Marketing Director, Revenue Operations Analyst (→ `sdr`), then Sales Manager (demo form → `midmarket_ae`, deal) | no decision maker → task "find the decision maker" |
| Marrowfield Retail | 60 | Head of Sales (pricing page, buying signal → `smb_ae`, deal) | single-threaded, no DM → task "find the decision maker" |
| Tessgrove Labs | 150 | Chief Revenue Officer (demo form → `midmarket_ae`, deal) | single-threaded, champion + DM → task "find a second contact" |

Domains: `<slug>.committee.example.com`. The four names were searched on 3 Dec 2026; none returned a company of that name. The reset archives them (`DEMO_CSVS`).

## Title check (measured result)

`committee-titles.csv`: 40 varied made-up job titles, the rule's guess (`rule_guess`, regenerated and checked by a test), an empty `role_by_hand` for Manveen (about 10 minutes). `node committee_score.js` prints "not yet scored (0 of 40 labelled)" until then, and agreement per role afterwards. README says "not yet scored" until he runs it.

## Tests (what "done" means)

1. Unit tests for every rule: each title row, behaviour champion (form and hand-off, outcome exclusions), source precedence, rep wins (webhook and hand edits), idempotent reruns, the task once per deal, both subjects, the demo guard (a planted real company and contact are never written), the override's 400 / 404 / 409 / no-change, the report section by hand and against the SQL recount, code in sync with the exports.
2. Live: the 10 leads posted twice (pass 2 writes nothing); a rep override before the first run (kept), the job run twice (run 2 writes nothing), another override after run 1, the report twice (r1 = r2, no writes), the report = the SQL recount.
3. The earlier live checks that the changes touch pass again: replay, rep decisions, hand-off.
4. README, RULES, fields.md, RESULTS state only what a run printed.

## Settled after the builder check (my calls, his to overrule)

- **Multi-role** (a champion keeps the title's role) instead of one role per person: HubSpot's field is multi-select, and one role would make every senior demo requester "champion, not decision maker", so most deals would be flagged "no decision maker" wrongly.
- **Second subject**, "find a second contact", for a single-threaded deal whose one contact is the decision maker: "find the decision maker" would be false there.
- **`buying_role_reason`**, a second new field next to `buying_role_source`: the rep sees why the job guessed a role (like `routing_reason`), and the job uses its first sentence to notice a role a person changed by hand in HubSpot.
- **`"auto"`** on the override, so a rep can hand a contact back to the job.
- **Hand-off champion excludes** a latest outcome of `wrong_person` or `not_a_fit`.
- **Task links**: the deal and the deal's form contact (the reset reaches tasks through contacts).
- **72 h, MEDIUM** for the task: multi-threading is not a speed-to-lead task.
- **Recount input**: the SQL recount counts the rows the job's dry run read (the same HubSpot state, counted a second way), not a generator's ground truth: the open deals include every inbound replay deal and hand-off contact, which no single CSV describes. The committee companies' roles are checked separately against `committee-leads.csv`.

## Known limits (go to README / RULES)

- Roles are per contact, not per deal: a person who champions one deal and blocks another holds both roles.
- The "wrong person" link is not built: a reply naming someone else does not add them to the committee.
- 100 open deals and 100 contacts per read chunk; the summary says `truncated` above that.
- The rule reads titles only; seniority words it does not know make an individual contributor (`END_USER`).
- An executive sponsor does not count as a decision maker.
- The task marker is a line in the task body: a rep who deletes it gets a second task on the next run.
- The watchdog's 50 overdue tasks per run are shared with these tasks once they are 72 h old (it skips them by subject).
