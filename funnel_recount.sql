-- Independent recount of the funnel report (feature 8), in SQL, from the generator's ground truth (funnel_data.js + the live
-- seed log), not from funnel.js. funnel_live.js loads one row per synthetic lead into `truth` and runs each query below;
-- the report the n8n workflow computed from HubSpot must equal these numbers.
--
-- truth(id, email, source, score, queue, decision, reason, deal_plan, touched, created_ms, due_hours)
--   queue      the queue the routing gave the lead (route.js, offline)
--   decision   accept | reject | NULL (no rep decision sent);  reason: the reject reason
--   deal_plan  won | lost | open, only for an accepted AE lead (the deal the routing opened)
--   touched    1 = the rep did the first touch (decision sent, or the task completed through the watchdog's test path)
--   settings(now_ms): the report's clock

-- name: setup
CREATE VIEW f AS
SELECT t.*,
  CASE WHEN queue IN ('enterprise_ae', 'midmarket_ae', 'smb_ae', 'sdr') THEN 1 ELSE 0 END AS mql,
  CASE WHEN decision = 'accept' THEN 1 ELSE 0 END AS sql_accepted,
  CASE WHEN decision = 'accept' AND queue IN ('enterprise_ae', 'midmarket_ae', 'smb_ae') THEN 1 ELSE 0 END AS deal,
  CASE WHEN decision = 'accept' AND deal_plan = 'won' THEN 1 ELSE 0 END AS won,
  CASE WHEN decision = 'accept' AND deal_plan = 'lost' THEN 1 ELSE 0 END AS lost,
  CASE WHEN decision = 'accept' AND deal_plan = 'open' THEN 1 ELSE 0 END AS open_deal,
  -- where the lead sits now: a reject moves it (RULES.md, "Rep decisions")
  CASE WHEN decision = 'reject' THEN
    CASE reason WHEN 'not_the_buyer' THEN 'sdr' WHEN 'spam_or_competitor' THEN 'disqualified' WHEN 'duplicate' THEN queue ELSE 'nurture' END
  ELSE queue END AS final_queue,
  -- the first-touch task: every rep queue gets one; a decision completes it, except the SDR who keeps a not_the_buyer lead
  CASE WHEN due_hours IS NULL THEN NULL
       WHEN decision IS NOT NULL THEN CASE WHEN queue = 'sdr' AND reason = 'not_the_buyer' THEN 0 ELSE 1 END
       WHEN touched = 1 THEN 1 ELSE 0 END AS task_done,
  CASE WHEN score >= 70 THEN '70+' WHEN score >= 45 THEN '45-69' ELSE '0-44' END AS band
FROM truth t;

CREATE VIEW sla AS
SELECT f.*,
  CASE WHEN task_done IS NULL THEN NULL
       WHEN task_done = 1 THEN 'hit' -- every completion in the live run happened minutes after the form (checked, not assumed)
       WHEN created_ms + due_hours * 3600000 < (SELECT now_ms FROM settings) THEN 'miss'
       ELSE 'pending' END AS result
FROM f;

-- name: stages
SELECT COUNT(*) AS lead, SUM(mql) AS mql, SUM(sql_accepted) AS sql, SUM(deal) AS deal, SUM(won) AS won FROM f;

-- name: by_source
SELECT source, COUNT(*) AS lead, SUM(mql) AS mql, SUM(sql_accepted) AS sql, SUM(deal) AS deal, SUM(won) AS won
FROM f GROUP BY source ORDER BY source;

-- name: sla
SELECT queue, COUNT(*) AS tasks, SUM(result = 'hit') AS hit, SUM(result = 'miss') AS miss, SUM(result = 'pending') AS pending
FROM sla WHERE result IS NOT NULL GROUP BY queue ORDER BY queue;

-- name: bands
SELECT band, COUNT(*) AS leads, SUM(mql) AS mql, SUM(sql_accepted) AS sql, SUM(deal) AS deals, SUM(won) AS won, SUM(lost) AS lost, SUM(open_deal) AS open
FROM f GROUP BY band ORDER BY band;

-- name: rejections
SELECT reason, COUNT(*) AS n FROM f WHERE decision = 'reject' GROUP BY reason ORDER BY reason;

-- name: accepted
SELECT COUNT(*) AS n FROM f WHERE decision = 'accept';

-- name: recycle_waiting
SELECT COUNT(*) AS n FROM f WHERE final_queue = 'nurture' AND reason IN ('bad_timing', 'no_budget', 'too_small');

-- name: queues
SELECT final_queue AS queue, COUNT(*) AS n FROM f GROUP BY final_queue ORDER BY final_queue;
