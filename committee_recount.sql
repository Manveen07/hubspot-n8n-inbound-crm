-- Independent recount of the funnel report's committee section (feature 10), run on node:sqlite by committee_live.js and
-- committee.test.js. Input: the rows the committee job's dry run read (its `stored` read-back), loaded into these tables:
--   deals(id, stage)                       open deals the search returned
--   deal_companies(deal_id, company_id)    deal_contacts(deal_id, contact_id)    company_contacts(company_id, contact_id)
--   companies(id, demo)                    demo = 1 when the domain is on example.com
--   contacts(id, demo, roles, source)      roles = hs_buying_role as stored ("CHAMPION;INFLUENCER"); demo = 1 for a demo email
--   role_names(role)                       the 9 values of hs_buying_role
-- The rules, written again here from RULES.md ("Buying committee", "Report section"), not from committee.js:
--   a deal's company = its linked company with the lowest id among those read; a deal with no company, or whose company is
--   not demo, is left out; its committee = the demo contacts linked to that company or to the deal.
--   single-threaded = 1 contact; no decision maker / no champion = no contact holds DECISION_MAKER / CHAMPION;
--   covered = more than 1 contact, a decision maker and a champion. Contacts are counted once across deals.
WITH open_deals AS (
  SELECT id FROM deals WHERE stage NOT IN ('closedwon', 'closedlost')
),
deal_co AS (
  SELECT d.id AS deal_id,
    (SELECT dc.company_id FROM deal_companies dc JOIN companies c ON c.id = dc.company_id
      WHERE dc.deal_id = d.id ORDER BY CAST(dc.company_id AS INTEGER) LIMIT 1) AS company_id
  FROM open_deals d
),
demo_deals AS (
  SELECT x.deal_id, x.company_id FROM deal_co x JOIN companies c ON c.id = x.company_id WHERE c.demo = 1
),
members AS (
  SELECT dd.deal_id, cc.contact_id FROM demo_deals dd JOIN company_contacts cc ON cc.company_id = dd.company_id
  UNION
  SELECT dd.deal_id, dc.contact_id FROM demo_deals dd JOIN deal_contacts dc ON dc.deal_id = dd.deal_id
),
demo_members AS (
  SELECT m.deal_id, c.id AS contact_id, ';' || c.roles || ';' AS r, c.source
  FROM members m JOIN contacts c ON c.id = m.contact_id WHERE c.demo = 1
),
per_deal AS (
  SELECT dd.deal_id,
    COUNT(dm.contact_id) AS n,
    TOTAL(instr(dm.r, ';DECISION_MAKER;') > 0) AS dm,
    TOTAL(instr(dm.r, ';CHAMPION;') > 0) AS ch
  FROM demo_deals dd LEFT JOIN demo_members dm ON dm.deal_id = dd.deal_id
  GROUP BY dd.deal_id
),
people AS (
  SELECT DISTINCT contact_id, r, source FROM demo_members
)
SELECT 'open_deals' AS k, COUNT(*) AS v FROM per_deal
UNION ALL SELECT 'single_threaded', TOTAL(n = 1) FROM per_deal
UNION ALL SELECT 'no_decision_maker', TOTAL(dm = 0) FROM per_deal
UNION ALL SELECT 'no_champion', TOTAL(ch = 0) FROM per_deal
UNION ALL SELECT 'covered', TOTAL(n > 1 AND dm > 0 AND ch > 0) FROM per_deal
UNION ALL SELECT 'contacts', COUNT(*) FROM people
UNION ALL SELECT 'role:' || rn.role, (SELECT COUNT(*) FROM people p WHERE instr(p.r, ';' || rn.role || ';') > 0) FROM role_names rn
UNION ALL SELECT 'source:' || s.name, (SELECT COUNT(*) FROM people p
  WHERE (CASE WHEN p.source IN ('title_rule', 'behaviour', 'rep', 'enrichment') THEN p.source ELSE 'none' END) = s.name)
  FROM (SELECT 'title_rule' AS name UNION ALL SELECT 'behaviour' UNION ALL SELECT 'rep' UNION ALL SELECT 'enrichment' UNION ALL SELECT 'none') s;
