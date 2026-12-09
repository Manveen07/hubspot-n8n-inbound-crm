# Use account coverage on your own data

How to point feature 11's coverage engine at a real seller: first offline on CSV exports (nothing is written anywhere), then what a live deployment would need. The demo seller here is a made-up B2B sales-software company; your seats replace its seats.

**Keep real data out of this repo.** It is public. Put your seats file, allowlist, exports and the tool's output in a private folder or repo and pass their paths. The default output folder, `coverage-out/`, is gitignored, but a path you choose may not be.

## 1. Write your seats file

A seats file is a JSON list. Each seat:

| Key | Required | Meaning |
|---|---|---|
| `id` | yes | lowercase letters, digits and `_` (it becomes a HubSpot option value) |
| `label` | yes | the name AEs read |
| `role` | yes | the HubSpot buying role a contact the job creates for this seat gets (`hs_buying_role` values: `BUDGET_HOLDER`, `DECISION_MAKER`, `LEGAL_AND_COMPLIANCE`, ...) |
| `rule` | yes | the rule in plain words (shown on the AE page and in `coverage.csv` for a gap) |
| `match` | yes | a list of clauses; the first clause that fits gives the seat |

A clause needs `role` or `title_any`; every key it has must hold:

| Clause key | Meaning |
|---|---|
| `title_any` | a list of regular expressions (JavaScript syntax, as JSON strings, so `\b` is written `\\b`), matched case-insensitively against the job title; one must match |
| `title_none` | the same; none may match |
| `min_seniority` | the title's seniority is at least this: `ic` < `manager` < `director` < `vp` < `exec` (the hygiene job's title words decide the level) |
| `role` | the contact's buying role includes it: the stored `hs_buying_role`, else the demo's title rule (feature 10) |
| `functions` | the title's function is one of these (`sales`, `marketing`, `revops-ops`, `it`, `finance`, `founder`, `other`) |
| `smallCompany` | `true`: the company has under 200 staff |

`role` and `functions` lean on feature 10's title rule, which was written for the demo seller (it treats sales and revenue operations leaders as the decision makers). For another seller, define seats by title words. A seat for "the owner of the function your product serves" might be:

```json
[
  { "id": "function_owner", "label": "Function owner", "role": "DECISION_MAKER",
    "rule": "the most senior title in the function, director or above",
    "match": [{ "title_any": ["\\bwidget ops\\b", "head of widgets"], "title_none": ["assistant"], "min_seniority": "director" }] },
  { "id": "budget_owner", "label": "Budget owner", "role": "BUDGET_HOLDER",
    "rule": "a finance title at VP or above",
    "match": [{ "title_any": ["financ", "\\bcfo\\b"], "min_seniority": "vp" }] }
]
```

The tool checks the seats file first and stops on an unknown key, a regex that does not compile, a seat with no rule, a duplicate id or a role HubSpot does not have, naming the seat and the clause.

## 2. Export the CSVs

From HubSpot: a company export and a contact export. The tool reads these columns (headers are matched ignoring case, spaces and punctuation; the full list of accepted headers is `COLUMNS` at the top of `coverage_offline.js`, the one place to add another):

| File | Needed | Optional |
|---|---|---|
| companies | `Record ID`, `Company Domain Name` | `Company name`, `Number of Employees`, `Company owner` (one AE page per owner), `Target Account` (when present, only `true`/`yes` rows are target accounts; when absent, every company is) |
| contacts | `Record ID`, `Email` | `First Name`, `Last Name`, `Job Title`, `Buying Role`, `Associated Company ID`, and the coverage fields if the portal has them (`email_status`, `email_checked_at`, `reports_to_email`, `job_change`, `former_seat`, `committee_seat`, `committee_seat_source`, `targeting`) |
| people (optional) | an email column (`Work Email` or `Email`) | `Company Domain` (else the email's domain), `First Name` / `Last Name` or `Full Name`, `Job Title` or `Title`, `Email Status`, `Manager Email` |

- A contact is linked to its company by `Associated Company ID` when that names a company in the file; otherwise by its email's domain. The exact header HubSpot gives the association column depends on the export options (unverified); if yours differs, add it to `COLUMNS`.
- Being linked is not being read: with `--allow`, a contact whose email is not at an allowed domain is skipped even when it is linked to an allowed company. Staff who email from a second domain (a parent group's or a subsidiary's) drop out that way; `--trust-association` (section 3) keeps them.
- `Buying Role` may hold HubSpot's labels (`Decision Maker;Budget Holder`) or its internal values.
- The people list is what an enrichment tool returns for your target accounts. `Email Status` values such as valid / deliverable, invalid / undeliverable and catch-all / accept-all are mapped; anything else is `unknown`. A row whose email is an existing contact's but whose domain is another company marks that contact as left.

## 3. Run the offline tool

```
node coverage_offline.js --seats <seats.json> --companies <companies.csv> --contacts <contacts.csv> \
  [--people <people.csv>] [--allow <domains.txt> [--trust-association]] [--now <iso time>] [--out <dir>]
```

- `--allow`: your target account domains, one per line (`#` starts a comment). Without it the demo guard holds and only `example.com` data is read, so a real export gives zero accounts and says so. With it only those domains, and contacts emailed at one of them, are read; everything else is skipped and counted. The first line printed always says which scope ran.
- `--trust-association` (needs `--allow`, takes no value): a contact whose `Associated Company ID` names an allowed company in the companies file counts for that company whatever its email's domain, or with no email at all (such a holder is `unverified`, never `filled`). Contacts with no association still go by their email's domain, and the allowlist still decides which companies are in scope. It changes only which existing contacts are read: nobody on an email outside the allowlist is ever planned as a new contact, and a people list that has one of these contacts on their own email's domain does not mark them left. The first line printed says the flag is on, and a line after the skipped counts gives how many contacts it kept. Off by default; without it nothing changes.
- `--people`: without it the tool reports coverage as the export holds it and plans only seat and targeting fields; it fills no gap, marks nobody left and rechecks no email.
- `--now`: the clock (default: now). Emails checked more than 90 days before it are stale.

It calls no API and reads no `.env`. It writes only into `--out` (default `coverage-out/`):

| File | What it holds |
|---|---|
| `coverage.csv` | one row per account and seat: `status` now (filled, unverified, requested, left, gap), `holders`, `why` (which rule put each holder there, or why the seat is open), `status_after_plan`, `would_add` |
| `plan-creates.csv` | the contacts a live run would create: email, title, seat, buying role, email status, manager, targeting |
| `plan-updates.csv` | every field a live run would change: record, id, property, before, after |
| `pages/<owner>.html` | one page per company owner: their accounts by seat, the org chart under each, "now" and "after the planned run" |

## 4. Read the gaps

Sort `coverage.csv` by `status`. A `gap` row says which rule no contact met; a `would_add` email is the person the people list would fill it with. `unverified` means the holder's email is not a valid one checked in the last 90 days, so a live run would add them to signals only, never to a sequence. Check `plan-creates.csv` and `plan-updates.csv` by hand before anything goes live: they are exactly what a run would write.

## 5. Going live (not built for a real seller; each step below needs the owner's approval)

The live job is the n8n workflow "Inbound CRM: account coverage" (`deploy.py`). Pointing it at a real portal needs:

1. **The seller's own HubSpot private app token**, in an n8n "HubSpot App Token" credential whose id and name go in `.env` (`N8N_HUBSPOT_CRED_ID`, `N8N_HUBSPOT_CRED_NAME`). Never this demo's credential, never committed.
2. **Their seats file as `seats.json`** at deploy time: `deploy.py` pastes it into the job and makes the `committee_seat` options from it.
3. **The fields, created by the setup workflow.** This writes to the real CRM (new properties): one-way, owner's approval.
4. **The allowlist instead of the demo guard.** Today only the nightly plan takes an allowlist (`COVERAGE.allow` in `coverage.js`, null = the demo guard); the fill-request and seat branches of the rep decision webhook, the targeting capture and the report section still use the demo guard and would need the same switch. Not built.
5. **A real people provider** in place of `coverage_provider.js` and its fixture (it costs per lookup).
6. **`{ "dry_run": true }` first**, and its plan read against the offline tool's `plan-*.csv`.
7. **`rep` and `enrichment` sources protected**: the job never rewrites a seat a rep set (`committee_seat_source = rep`), and feature 10's committee job never rewrites a buying role whose source is `rep` or `enrichment`. Keep both if you change the rules.
8. **Schedules off until reviewed.** `deploy.py` keeps the job inactive; a person turns the schedule on after a reviewed dry run.

Steps that write to a real CRM, all one-way and the owner's call: the setup run (fields), any coverage run without `dry_run` (creates contacts, links them to companies, writes seat, email, targeting and job-change fields, clears filled requests), the target-marking run, the rep decision webhook's seat and fill-request branches, and turning a schedule on. Never run the reset workflow or the `*_live.js` seed scripts against a real portal: they are for the demo's made-up records.
