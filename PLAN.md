# Company-grade CRM on HubSpot + n8n: build plan

Started 22 Nov 2026. Goal: a CRM with the features a sales team asks for, each one built and tested.
Rule for every feature: it comes from what GTM job posts ask for, it ships with a test, and one feature is finished before the next starts.

Honest framing: "built a HubSpot + n8n CRM on synthetic data" (routing, scoring, SLAs, attribution, reports). Never "ran it in production".

| # | Feature | Why (job-post line) | Proof it works | Status |
|---|---|---|---|---|
| 1 | Inbound routing, scoring, SLA tasks, dedupe | 8 of 18 saved posts ask for scoring, routing or rep alerts; a GTM job post: "workflows, scoring, lifecycle management" | 12 unit tests; live replay of 20 leads twice, 8/8 checks (22 Nov) | built, live-tested |
| 2 | Companies + account ownership | "one company, one owner" is the first thing a sales team asks of routing | a second person from an owned company lands with the same owner; contact linked to its company; 1 company per domain even with HubSpot's auto-create on | built, live-tested |
| 3 | Deals pipeline | AE leads open a deal with an amount by segment; stages move | AE-queue lead → 1 deal, associated to contact and company; replay creates no second deal | built, live-tested |
| 4 | UTM capture + first/last-touch attribution | a GTM job post: "UTM governance, campaign tracking, attribution modeling" | first touch never overwritten; last touch updates; bad UTMs normalised (case, spaces, unknown source → "other") | built, live-tested (23 Nov: 4 unit tests, 13/13 live checks) |
| 5 | SLA watchdog + speed to lead | "SLA", "speed to lead" in inbound roles | scheduled run finds overdue first-touch tasks, escalates, records minutes to first touch | built, live-tested (schedule off until the owner's yes) (23 Nov: 10 unit tests, 13/13 live checks) |
| 6 | Rep accept / reject with reason | lead handoff (MQL → SQL) is where CRMs break | reject reason required; rejected lead goes back to nurture or SDR; recycle date set | built, live-tested (23 Nov: 18 unit tests, 15/15 live checks + 5/5 after a watchdog run) |
| 7 | Data hygiene job + data dictionary | "data hygiene", "clean CRM"; "show me a field you own and how you know when it breaks" | nightly: title → seniority/function, country codes, duplicate companies, missing-field report; `fields.md` | built, live-tested (schedule off) (24 Nov: 22 unit tests, 20/20 live checks; also: routing respects a rejection, nurture recycles on its date) |
| 8 | Funnel report | "reporting", "dashboards"; SQL gap | weekly: source → MQL → SQL → deal, SLA hit rate, conversion by score band (does the score predict anything?) on ~300 synthetic leads | built, live-tested (schedule off) (24 Nov: 14 unit tests, 15/15 live checks on 300 leads, report = an independent SQL recount; also closes feature 7's two gaps) |
| 9 | Outbound reply hand-off | the other way leads arrive at many B2B companies: an outbound agency's prospect replies with interest and the agency hands the reply to the company's sales team, where positive replies die (the rep doesn't see it, sees it late, or has no context, and the agency can't show what happened) | a reply becomes a thread note and a rep task with an answer time; resend writes nothing; outcome, late-answer escalation and minutes to first answer; outbound section in the funnel report next to inbound | built, live-tested (1 Dec: 80 unit tests, 13/13 live checks on 24 made-up replies sent twice, 24/24 for outcomes, watchdog and report, report = an independent SQL recount; the inbound checks all pass again with it deployed) |
| 10 | Buying committee | account-based sales: "multi-threading", "buying committee", "champion"; HubSpot "Buying role" / Salesforce Opportunity Contact Roles | every open deal's people get a role (champion from behaviour, the rest from the title, a rep's role always wins); a single-threaded or decision-maker-less deal gets one task, once; the report counts it | built, live-tested (schedule off) (3 Dec: 28 unit tests, 23/23 live checks on the demo portal, report = an independent SQL recount; title rule not yet scored against hand labels) |
| 11 | Failure alerts | every production n8n setup | Error Trigger workflow emails the owner with node, error, execution link | next |

Limits kept on purpose: free HubSpot portal (one real user, so queues are a field, not separate reps), synthetic data, no paid enrichment.

Learning loop: after each feature, a 5-line "how it works / what breaks / how I'd know" note in this folder.
