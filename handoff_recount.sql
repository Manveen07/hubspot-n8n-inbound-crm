-- Independent recount of the funnel report's outbound section (feature 9), in SQL, from handoff-replies.csv and the live
-- check's own scenario (which hand-offs the rep answered, with which outcome, and when), not from handoff.js.
-- handoff_live.js loads one row per CSV reply into `truth` and runs each query below; the report the n8n workflow computed
-- from HubSpot must equal these numbers. The counting rules are restated here on purpose (RULES.md, "Outbound reply hand-off").
--
-- truth(id, reply_id, campaign, label, stored, handoff, queue, due_min, received_min, completed_min, outcome, referral)
--   stored         1 = the reply is a line of agency_reply_log (not out_of_office, not a resent reply_id)
--   handoff        1 = the reply opened a hand-off (one rep task)
--   due_min        the rep task's due time (hand-offs only)
--   received_min   the reply's received_at; also the "Received:" line of its rep task and of its referral task
--   completed_min  when the rep task was completed (NULL = open)
--   outcome        the outcome the rep recorded on the hand-off (NULL = none)
--   referral       1 = a referral task for the agency carries this reply (a wrong_person reply, or a wrong_person outcome)
--   every time is in minutes from the live run's clock (the moment the replies' received_at hang off)
-- settings(now_min, since_min): the report's window

-- name: setup
CREATE VIEW r AS
SELECT t.* FROM truth t, settings s
WHERE t.received_min >= s.since_min AND t.received_min <= s.now_min;

CREATE VIEW h AS
SELECT r.campaign, r.outcome,
  CASE WHEN r.completed_min IS NOT NULL THEN 1 ELSE 0 END AS answered,
  CASE WHEN r.completed_min IS NOT NULL AND r.completed_min <= r.due_min THEN 1 ELSE 0 END AS in_time,
  CASE WHEN r.completed_min IS NOT NULL AND r.completed_min > r.due_min THEN 1 ELSE 0 END AS late,
  CASE WHEN r.completed_min IS NULL AND r.due_min < (SELECT now_min FROM settings) THEN 1 ELSE 0 END AS overdue,
  CASE WHEN r.completed_min IS NULL AND r.due_min >= (SELECT now_min FROM settings) THEN 1 ELSE 0 END AS pending,
  -- minutes to first answer: whole minutes, never below 0
  CASE WHEN r.completed_min IS NOT NULL THEN MAX(0, ROUND(r.completed_min - r.received_min)) END AS minutes
FROM r WHERE r.handoff = 1;

-- the middle answer per campaign ('all' = every campaign): ROW_NUMBER() over the sorted minutes, the mean of the middle two
-- for an even count; a campaign with no answered hand-off has no row here, so its median reads as NULL
CREATE VIEW med AS
WITH m AS (
  SELECT campaign, minutes, ROW_NUMBER() OVER (PARTITION BY campaign ORDER BY minutes) AS rn, COUNT(*) OVER (PARTITION BY campaign) AS n
  FROM h WHERE answered = 1
  UNION ALL
  SELECT 'all', minutes, ROW_NUMBER() OVER (ORDER BY minutes), COUNT(*) OVER ()
  FROM h WHERE answered = 1
)
SELECT campaign, AVG(minutes) AS median_minutes FROM m WHERE rn IN ((n + 1) / 2, (n + 2) / 2) GROUP BY campaign;

-- name: replies
SELECT campaign, COUNT(*) AS replies_total,
  SUM(label = 'positive') AS positive, SUM(label = 'info_request') AS info_request, SUM(label = 'neutral') AS neutral,
  SUM(label = 'wrong_person') AS wrong_person, SUM(label = 'negative') AS negative, SUM(label = 'unsubscribe') AS unsubscribe
FROM r WHERE stored = 1 GROUP BY campaign ORDER BY campaign;

-- name: handoffs
SELECT h.campaign, COUNT(*) AS handoffs, SUM(answered) AS answered, SUM(in_time) AS answered_in_time, SUM(late) AS answered_late,
  SUM(overdue) AS open_overdue, SUM(pending) AS pending, SUM(answered = 1 AND outcome IS NULL) AS answered_no_outcome,
  (SELECT median_minutes FROM med WHERE med.campaign = h.campaign) AS median_minutes
FROM h GROUP BY h.campaign ORDER BY h.campaign;

-- name: outcomes
SELECT campaign, outcome, COUNT(*) AS n FROM h WHERE outcome IS NOT NULL GROUP BY campaign, outcome ORDER BY campaign, outcome;

-- name: referrals
SELECT campaign, COUNT(*) AS referrals FROM r WHERE referral = 1 GROUP BY campaign ORDER BY campaign;

-- name: totals
SELECT
  (SELECT COUNT(*) FROM r WHERE stored = 1) AS replies_total,
  (SELECT COUNT(*) FROM h) AS handoffs,
  (SELECT COALESCE(SUM(answered), 0) FROM h) AS answered,
  (SELECT COALESCE(SUM(in_time), 0) FROM h) AS answered_in_time,
  (SELECT COALESCE(SUM(late), 0) FROM h) AS answered_late,
  (SELECT COALESCE(SUM(overdue), 0) FROM h) AS open_overdue,
  (SELECT COALESCE(SUM(pending), 0) FROM h) AS pending,
  (SELECT COUNT(*) FROM r WHERE referral = 1) AS referrals,
  (SELECT COUNT(*) FROM h WHERE answered = 1 AND outcome IS NULL) AS answered_no_outcome,
  (SELECT median_minutes FROM med WHERE campaign = 'all') AS median_minutes;
