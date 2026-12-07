-- Independent recount of the funnel report's coverage section (feature 11), run on node:sqlite by coverage_live.js and
-- coverage.test.js. Input: the rows a report read (coverageStored), loaded into these tables:
--   params(now, verified_ms, window_ms)     the report time (epoch ms), 90 days and 7 days in ms
--   companies(id, demo, target, requested)  demo = 1 on an example.com domain; target = 1 when marked a target account;
--                                           requested = coverage_requested as stored ("a;b")
--   company_contacts(company_id, contact_id)
--   contacts(id, demo, seats, job_change, former_seat, email_status, checked_at, created_at, role_source)
--                                           seats = committee_seat as stored; checked_at / created_at in epoch ms or NULL
--   seat_names(seat)                        the seat ids of seats.json
--   status_names(st)                        filled, unverified, requested, left, gap
-- The rules, written again here from the design (docs/specs/2026-12-05-account-coverage-design.md), not from coverage.js:
--   in scope: a demo company marked a target account, and its demo contacts. A holder of a seat: a contact that has not left
--   (job_change <> 'left') whose stored committee_seat lists it. Verified: email_status 'valid', checked at most 90 days ago.
--   A seat is filled when a holder is verified, else unverified when it has a holder, else requested when an AE asked for it,
--   else left when someone who held it (former_seat) left, else a gap. Fully covered: every seat filled.
--   People are counted once: added by enrichment (buying_role_source), left, and rechecked = email checked in the last 7 days
--   by a contact not created in those 7 days.
WITH targets AS (
  SELECT id, requested FROM companies WHERE target = 1 AND demo = 1
),
linked AS (
  SELECT DISTINCT t.id AS company_id, c.id, c.seats, c.job_change, c.former_seat, c.email_status, c.checked_at, c.created_at, c.role_source
  FROM targets t JOIN company_contacts cc ON cc.company_id = t.id JOIN contacts c ON c.id = cc.contact_id
  WHERE c.demo = 1
),
cells AS (
  SELECT t.id AS company_id, s.seat,
    (SELECT COUNT(*) FROM linked l, params p WHERE l.company_id = t.id AND l.job_change <> 'left'
       AND instr(';' || l.seats || ';', ';' || s.seat || ';') > 0
       AND l.email_status = 'valid' AND l.checked_at IS NOT NULL AND p.now - l.checked_at <= p.verified_ms) AS verified,
    (SELECT COUNT(*) FROM linked l WHERE l.company_id = t.id AND l.job_change <> 'left'
       AND instr(';' || l.seats || ';', ';' || s.seat || ';') > 0) AS holders,
    instr(';' || t.requested || ';', ';' || s.seat || ';') > 0 AS requested,
    (SELECT COUNT(*) FROM linked l WHERE l.company_id = t.id AND l.job_change = 'left'
       AND instr(';' || l.former_seat || ';', ';' || s.seat || ';') > 0) AS gone
  FROM targets t CROSS JOIN seat_names s
),
status AS (
  SELECT company_id,
    CASE WHEN verified > 0 THEN 'filled' WHEN holders > 0 THEN 'unverified' WHEN requested THEN 'requested'
         WHEN gone > 0 THEN 'left' ELSE 'gap' END AS st
  FROM cells
),
people AS (
  SELECT DISTINCT id, job_change, role_source, checked_at, created_at FROM linked
)
SELECT 'target_accounts' AS k, COUNT(*) AS v FROM targets
UNION ALL SELECT 'seat:' || n.st, (SELECT COUNT(*) FROM status x WHERE x.st = n.st) FROM status_names n
UNION ALL SELECT 'fully_covered', COUNT(*) FROM targets t WHERE NOT EXISTS (SELECT 1 FROM status x WHERE x.company_id = t.id AND x.st <> 'filled')
UNION ALL SELECT 'added_by_enrichment', TOTAL(role_source = 'enrichment') FROM people
UNION ALL SELECT 'left_people', TOTAL(job_change = 'left') FROM people
UNION ALL SELECT 'rechecked', TOTAL(x.checked_at IS NOT NULL AND x.checked_at >= p.now - p.window_ms AND x.checked_at <= p.now
    AND NOT (x.created_at IS NOT NULL AND x.created_at >= p.now - p.window_ms)) FROM people x, params p
UNION ALL SELECT 'skipped_non_demo', COUNT(*) FROM companies WHERE target = 1 AND demo = 0;
