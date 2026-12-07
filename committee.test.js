// Run: node --test
// Feature 10, the buying committee: rules in committee.js, plain words in RULES.md ("Buying committee").
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const wf = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, f), "utf8"));
const nextOf = (w) => (n, i = 0) => (w.connections[n]?.main?.[i] || []).map((c) => c.node);

test("setup's portal check reads HubSpot's buying role field and the association labels, and writes nothing", () => {
  const w = wf("setup-workflow.json");
  const next = nextOf(w);
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  assert.ok(next("Run once").includes("Read buying role field"));
  // feature 11 added the target-account read before the check
  const chain = ["Read buying role field", "Read deal-contact labels", "Read task-deal labels", "Read target account field", "Portal check"];
  for (let i = 0; i + 1 < chain.length; i++) assert.deepEqual(next(chain[i]), [chain[i + 1]]);
  for (const n of chain.slice(0, 4)) assert.equal(by[n].parameters.method, "GET", n);
  assert.match(by["Read buying role field"].parameters.url, /crm\/v3\/properties\/contacts\/hs_buying_role$/);
  assert.deepEqual(next("Portal check"), [], "nothing after the check");
});

const {
  COMMITTEE, titleRole, isDemoEmail, parseRoles, championWhy, planContactRole, coverage, planCommittee, committeeSummary, committeeSettings,
  validateRoleOverride, planRoleOverride, committeeReport, committeeMarkdown, committeeReportLine,
} = require("./committee.js");

const NOW = Date.UTC(2026, 11, 3, 21, 0, 0);

test("title rule: every row of the RULES.md table", () => {
  const cases = {
    "VP of Sales": "DECISION_MAKER", "Chief Revenue Officer": "DECISION_MAKER", "COO": "DECISION_MAKER", "Vice President, Revenue Operations": "DECISION_MAKER",
    "Founder": "DECISION_MAKER", "CEO": "DECISION_MAKER", "Owner": "DECISION_MAKER", "Managing Director": "DECISION_MAKER",
    "Chief Financial Officer": "BUDGET_HOLDER", "VP Finance": "BUDGET_HOLDER",
    "General Counsel": "LEGAL_AND_COMPLIANCE", "Head of Legal": "LEGAL_AND_COMPLIANCE", "Data Privacy Officer": "LEGAL_AND_COMPLIANCE", "Compliance Officer": "LEGAL_AND_COMPLIANCE",
    "CTO": "INFLUENCER", "CMO": "INFLUENCER", "VP Engineering": "INFLUENCER", "VP of Logistics": "INFLUENCER",
    "Head of Sales": "INFLUENCER", "Sales Manager": "INFLUENCER", "Director of Sales Operations": "INFLUENCER", "Finance Director": "INFLUENCER", "Procurement Manager": "INFLUENCER",
    "Account Executive": "END_USER", "Sales Development Representative": "END_USER", "Revenue Operations Analyst": "END_USER", "Software Engineer": "END_USER", "Controller": "END_USER",
  };
  for (const [t, want] of Object.entries(cases)) assert.equal(titleRole(t).role, want, t);
  for (const t of ["", "  ", "asdf", "n/a", "Student", "Marketing Intern"]) assert.equal(titleRole(t).role, null, JSON.stringify(t));
  for (const r of Object.values(cases)) assert.ok(COMMITTEE.ruleRoles.includes(r) && COMMITTEE.roles.includes(r));
  for (const r of ["BLOCKER", "EXECUTIVE_SPONSOR", "OTHER"]) assert.ok(!COMMITTEE.ruleRoles.includes(r), `${r} only from a rep`);
});

// ---- a seeded world: the four committee companies, Lumen Health (two form leads with deals + an agency reply), a planted real company ----
const c = (id, email, title, extra = {}) => ({ id, properties: { email, firstname: email.split("@")[0], lastname: "", jobtitle: title, ...extra } });
const form = { last_submission_id: "s1", routed_to: "sdr" };
function world() {
  const contacts = [
    c("101", "vp@quarlton.committee.example.com", "VP of Sales", form), c("102", "cfo@quarlton.committee.example.com", "Chief Financial Officer", form),
    c("103", "gc@quarlton.committee.example.com", "General Counsel", form), c("104", "sdr@quarlton.committee.example.com", "Sales Development Representative", form),
    c("105", "ops@quarlton.committee.example.com", "Director of Sales Operations", { ...form, routed_to: "enterprise_ae" }),
    c("106", "someone@realmail-planted.com", "VP of Sales", form), // a real person HubSpot linked to a demo company: never in a committee
    c("201", "md@brindlecove.committee.example.com", "Marketing Director", form), c("202", "ra@brindlecove.committee.example.com", "Revenue Operations Analyst", form),
    c("203", "sm@brindlecove.committee.example.com", "Sales Manager", { ...form, routed_to: "midmarket_ae" }),
    c("301", "hs@marrowfield.committee.example.com", "Head of Sales", { ...form, routed_to: "smb_ae" }),
    c("401", "cro@tessgrove.committee.example.com", "Chief Revenue Officer", { ...form, routed_to: "midmarket_ae" }),
    c("501", "priya@lumen-health.example.com", "Director of Revenue Operations", { ...form, routed_to: "enterprise_ae" }),
    c("502", "sales.ops@lumen-health.example.com", "Sales Operations Analyst", { ...form, routed_to: "enterprise_ae" }),
    c("503", "rhea@lumen-health.example.com", "Logistics Coordinator", { handoff_source: "agency", agency_reply_log: "kl-r-0006|2026-12-03T10:00:00.000Z|logistics-ops-q4|positive" }),
    c("901", "buyer@realco-planted.com", "VP of Sales", form),
  ];
  const companies = [
    { id: "11", properties: { domain: "quarlton.committee.example.com", name: "Quarlton Systems", account_queue: "enterprise_ae" } },
    { id: "12", properties: { domain: "brindlecove.committee.example.com", name: "Brindlecove Health", account_queue: "midmarket_ae" } },
    { id: "13", properties: { domain: "marrowfield.committee.example.com", name: "Marrowfield Retail", account_queue: "smb_ae" } },
    { id: "14", properties: { domain: "tessgrove.committee.example.com", name: "Tessgrove Labs", account_queue: "midmarket_ae" } },
    { id: "15", properties: { domain: "lumen-health.example.com", name: "Lumen Health", account_queue: "enterprise_ae" } },
    { id: "19", properties: { domain: "realco-planted.com", name: "A Real Company", account_queue: "enterprise_ae" } },
  ];
  const deal = (id, name, stage = "appointmentscheduled") => ({ id, properties: { dealname: name, dealstage: stage, pipeline: "default" } });
  return {
    deals: [deal("1", "Quarlton Systems: inbound (enterprise)"), deal("2", "Brindlecove Health: inbound (midmarket)"), deal("3", "Marrowfield Retail: inbound (smb)"),
      deal("4", "Tessgrove Labs: inbound (midmarket)"), deal("5", "Lumen Health: inbound (enterprise)"), deal("6", "Lumen Health: inbound (enterprise)"),
      deal("7", "A Real Company: open"), deal("8", "Quarlton Systems: old", "closedwon"), deal("9", "No company")],
    dealCompanies: { 1: ["11"], 2: ["12"], 3: ["13"], 4: ["14"], 5: ["15"], 6: ["15"], 7: ["19"], 8: ["11"], 9: [] },
    dealContacts: { 1: ["105"], 2: ["203"], 3: ["301"], 4: ["401"], 5: ["501"], 6: ["502"], 7: ["901"], 8: ["101"], 9: [] },
    dealTasks: {},
    companies,
    companyContacts: { 11: ["101", "102", "103", "104", "105", "106"], 12: ["201", "202", "203"], 13: ["301"], 14: ["401"], 15: ["501", "502", "503"], 19: ["901"] },
    contacts,
    tasks: [],
    now: NOW,
  };
}
// what HubSpot holds after a run's writes (role updates applied, tasks created and linked to their deal)
function apply(w, p) {
  const upd = Object.fromEntries(p.role_updates.map((u) => [u.id, u.properties]));
  w.contacts = w.contacts.map((x) => (upd[x.id] ? { ...x, properties: { ...x.properties, ...upd[x.id] } } : x));
  p.new_tasks.forEach((t, i) => {
    const id = `t${w.tasks.length + i + 1}`;
    w.tasks.push({ id, properties: t.properties });
    w.dealTasks[t.deal_id] = [...(w.dealTasks[t.deal_id] || []), id];
  });
  w.tasks = [...w.tasks];
  return w;
}
const byId = (p) => Object.fromEntries(p.deals.map((d) => [d.id, d]));
const rolesOf = (p, id) => p.deals.flatMap((d) => d.members).find((m) => m.id === id);

test("champion by behaviour: the form contact on an open deal, or a positive / info_request agency reply, unless the rep closed it as wrong person or not a fit", () => {
  const w = world();
  const ct = (id) => w.contacts.find((x) => x.id === id);
  assert.match(championWhy(ct("105"), ["1"]), /came in by form and is on open deal 1/);
  assert.equal(championWhy(ct("101"), []), null, "a form contact who is not on a deal: no");
  assert.match(championWhy(ct("503"), []), /agency hand-off: positive reply kl-r-0006/);
  const log = (label, outcome = "") => ({ properties: { agency_reply_log: `kl-r-1|2026-12-01T00:00:00Z|c|neutral\nkl-r-2|2026-12-02T00:00:00Z|c|${label}`, handoff_outcome: outcome } });
  assert.match(championWhy(log("info_request"), []), /info_request reply kl-r-2/);
  for (const l of ["neutral", "negative", "wrong_person", "unsubscribe"]) assert.equal(championWhy(log(l), []), null, l);
  for (const o of ["wrong_person", "not_a_fit"]) assert.equal(championWhy(log("positive", o), []), null, o);
  for (const o of ["worked", "meeting_booked", "already_in_pipeline"]) assert.ok(championWhy(log("positive", o), []), o);
});

test("the seeded world: roles, flags, one task per deal that needs one, both subjects, owner queue", () => {
  const p = planCommittee(world());
  const d = byId(p);
  assert.deepEqual(Object.keys(d).sort(), ["1", "2", "3", "4", "5", "6"], "closed, real-company and company-less deals are not committees");
  const want = { 101: ["DECISION_MAKER"], 102: ["BUDGET_HOLDER"], 103: ["LEGAL_AND_COMPLIANCE"], 104: ["END_USER"], 105: ["CHAMPION", "INFLUENCER"],
    201: ["INFLUENCER"], 202: ["END_USER"], 203: ["CHAMPION", "INFLUENCER"], 301: ["CHAMPION", "INFLUENCER"], 401: ["CHAMPION", "DECISION_MAKER"],
    501: ["CHAMPION", "INFLUENCER"], 502: ["CHAMPION", "END_USER"], 503: ["CHAMPION", "END_USER"] };
  for (const [id, roles] of Object.entries(want)) assert.deepEqual(rolesOf(p, id).roles, roles, id);
  assert.equal(rolesOf(p, "101").source, "title_rule");
  assert.equal(rolesOf(p, "105").source, "behaviour");
  assert.equal(rolesOf(p, "503").source, "behaviour", "the agency contact is in Lumen Health's committee");
  assert.deepEqual(d[1], { ...d[1], contacts: 5, single_threaded: false, no_decision_maker: false, no_champion: false, covered: true, task: "not needed" });
  assert.deepEqual([d[2].no_decision_maker, d[2].single_threaded, d[2].task], [true, false, "created"]);
  assert.deepEqual([d[3].no_decision_maker, d[3].single_threaded, d[3].task], [true, true, "created"]);
  assert.deepEqual([d[4].no_decision_maker, d[4].single_threaded, d[4].task], [false, true, "created"]);
  assert.equal(d[5].contacts, 3);
  const subj = Object.fromEntries(p.new_tasks.map((t) => [t.deal_id, t.properties.hs_task_subject]));
  assert.deepEqual(subj, {
    2: "[midmarket_ae] Multi-thread: find the decision maker at Brindlecove Health",
    3: "[smb_ae] Multi-thread: find the decision maker at Marrowfield Retail",
    4: "[midmarket_ae] Multi-thread: find a second contact at Tessgrove Labs",
    5: "[enterprise_ae] Multi-thread: find the decision maker at Lumen Health",
    6: "[enterprise_ae] Multi-thread: find the decision maker at Lumen Health",
  });
  for (const t of p.new_tasks) {
    assert.ok(t.properties.hs_task_body.split("\n").includes(`Committee check: deal ${t.deal_id}`));
    assert.equal(t.properties.hs_timestamp, new Date(NOW + 72 * 3600e3).toISOString());
    assert.equal(t.properties.hs_task_priority, "MEDIUM");
    assert.ok(COMMITTEE.subject.test(t.properties.hs_task_subject));
    assert.ok(!/\] (First touch|Hand-off): /.test(t.properties.hs_task_subject), "never a first-touch or hand-off subject");
  }
  assert.equal(p.new_tasks.find((t) => t.deal_id === "2").contact_id, "203", "linked to the deal's form contact");
  assert.match(p.new_tasks.find((t) => t.deal_id === "2").properties.hs_task_body, /- md, Marketing Director: INFLUENCER \(title_rule\)/);
  assert.deepEqual(p.counts, { ...p.counts, open_deals: 6, single_threaded: 2, no_decision_maker: 4, no_champion: 0, covered: 1, contacts: 13, role_updates: 13, tasks_created: 5, tasks_existing: 0 });
  assert.match(committeeSummary(p, "2026-12-03T21:00:00.000Z"), /^Buying committee 2026-12-03T21:00:00.000Z: 6 open deals \(2 single-threaded, 4 no decision maker, 0 no champion, 1 covered\)/);
});

test("demo guard: a real company's deal and a real contact at a demo company are never written, listed or given a task", () => {
  const p = planCommittee(world());
  const touched = new Set([...p.role_updates.map((u) => u.id), ...p.new_tasks.map((t) => t.contact_id), ...p.deals.flatMap((d) => d.members.map((m) => m.id))]);
  for (const id of ["106", "901"]) assert.ok(!touched.has(id), id);
  assert.ok(!p.new_tasks.some((t) => t.deal_id === "7"));
  assert.deepEqual(p.skipped, { non_demo_deals: 1, no_company: ["9"], non_demo_contacts: 1 });
  assert.equal(JSON.stringify(p).includes("realco-planted"), false, "nothing about the real company in the output");
  assert.deepEqual(["a@x.committee.example.com", "not.a.real.lead.r12@gmail.com", "x@gmail.com", "a@example.com.evil.com", "p@not-a-demo.invalid"].map(isDemoEmail), [true, true, false, false, false]);
});

test("a second run on the first run's result writes nothing (roles equal, every task already there)", () => {
  const w = world();
  apply(w, planCommittee(w));
  const p2 = planCommittee(w);
  assert.equal(p2.counts.changes, 0);
  assert.deepEqual([p2.counts.tasks_created, p2.counts.tasks_existing], [0, 5]);
  apply(w, p2);
  assert.equal(planCommittee(w).counts.changes, 0, "and a third");
});

test("once per deal: a marker task, open or completed, blocks a second one; another deal's marker does not", () => {
  const w = world();
  w.tasks = [{ id: "t9", properties: { hs_task_body: "Committee check: deal 2\nDeal: x", hs_task_status: "COMPLETED" } }, { id: "t8", properties: { hs_task_body: "Committee check: deal 33" } }];
  w.dealTasks = { 2: ["t9"], 3: ["t8"] };
  const d = byId(planCommittee(w));
  assert.equal(d[2].task, "exists");
  assert.equal(d[3].task, "created", "deal 3's own marker is missing");
});

test("a rep's role always wins: source rep is never rewritten, and coverage counts it", () => {
  const w = world();
  apply(w, planCommittee(w));
  const set = (id, props) => (w.contacts = w.contacts.map((x) => (x.id === id ? { ...x, properties: { ...x.properties, ...props } } : x)));
  set("102", { hs_buying_role: "BLOCKER", buying_role_source: "rep", buying_role_reason: "Set by a rep 2026-12-03T20:00:00.000Z." });
  set("201", { hs_buying_role: "DECISION_MAKER", buying_role_source: "rep", buying_role_reason: "Set by a rep 2026-12-03T20:00:00.000Z." });
  set("105", { jobtitle: "Sales Operations Analyst" }); // a title change: the job rewrites its own guesses only
  const p = planCommittee(w);
  assert.deepEqual(p.role_updates.map((u) => u.id), ["105"]);
  assert.deepEqual(rolesOf(p, "102"), { ...rolesOf(p, "102"), roles: ["BLOCKER"], source: "rep" });
  assert.equal(byId(p)[2].no_decision_maker, false, "the rep's decision maker covers Brindlecove");
  assert.equal(byId(p)[2].task, "exists", "its task stays: the rep closes it");
  assert.deepEqual(p.role_updates[0].properties.hs_buying_role, "CHAMPION;END_USER");
});

test("a role a person set or changed in HubSpot by hand is taken as the rep's: marked once, never rewritten", () => {
  const base = { email: "a@x.committee.example.com", jobtitle: "VP of Sales" };
  const fresh = planContactRole({ id: "1", properties: base }, []);
  assert.deepEqual([fresh.update.hs_buying_role, fresh.update.buying_role_source], ["DECISION_MAKER", "title_rule"]);
  assert.match(fresh.reason, /^Set by the committee job: DECISION_MAKER\. DECISION_MAKER: title "VP of Sales" \(vp, sales\)/);
  const changed = planContactRole({ id: "1", properties: { ...base, ...fresh.update, hs_buying_role: "BLOCKER" } }, []);
  assert.deepEqual([changed.kept, changed.roles, changed.update.buying_role_source], ["hand edit", ["BLOCKER"], "rep"]);
  assert.equal("hs_buying_role" in changed.update, false, "the roles are left as the person set them");
  const after = planContactRole({ id: "1", properties: { ...base, hs_buying_role: "BLOCKER", ...changed.update } }, []);
  assert.equal(after.update, null);
  const cleared = planContactRole({ id: "1", properties: { ...base, ...fresh.update, hs_buying_role: "" } }, []);
  assert.deepEqual([cleared.kept, cleared.roles], ["hand edit", []], "cleared by hand: stays cleared");
  const noReason = planContactRole({ id: "1", properties: { ...base, hs_buying_role: "INFLUENCER" } }, []);
  assert.deepEqual([noReason.kept, noReason.roles], ["hand edit", ["INFLUENCER"]], "a role with no job reason was set by a person");
  const order = planContactRole({ id: "1", properties: { ...base, jobtitle: "Head of Sales", hs_buying_role: "INFLUENCER;CHAMPION",
    buying_role_source: "behaviour", buying_role_reason: planContactRole({ id: "1", properties: { ...base, jobtitle: "Head of Sales", last_submission_id: "s" } }, ["7"]).reason, last_submission_id: "s" } }, ["7"]);
  assert.equal(order.update, null, "HubSpot's order of a multi-select does not count as a change");
  assert.deepEqual(parseRoles(" influencer;Champion;champion "), ["CHAMPION", "INFLUENCER"]);
});

test("no usable title and no behaviour: no role; a job role that no longer holds is cleared", () => {
  const none = planContactRole({ id: "1", properties: { email: "a@x.example.com", jobtitle: "asdf" } }, []);
  assert.deepEqual([none.roles, none.source, none.update], [[], "", null]);
  const was = planContactRole({ id: "1", properties: { email: "a@x.example.com", jobtitle: "VP of Sales" } }, []).update;
  const gone = planContactRole({ id: "1", properties: { email: "a@x.example.com", jobtitle: "", ...was } }, []);
  assert.deepEqual(gone.update, { hs_buying_role: "", buying_role_source: "", buying_role_reason: "" });
});

test("coverage: single-threaded, no decision maker, no champion, covered", () => {
  assert.deepEqual(coverage([["CHAMPION", "DECISION_MAKER"]]), { contacts: 1, single_threaded: true, no_decision_maker: false, no_champion: false, covered: false });
  assert.deepEqual(coverage([["EXECUTIVE_SPONSOR"], ["CHAMPION"]]), { contacts: 2, single_threaded: false, no_decision_maker: true, no_champion: false, covered: false });
  assert.deepEqual(coverage([["DECISION_MAKER"], []]), { contacts: 2, single_threaded: false, no_decision_maker: false, no_champion: true, covered: false });
  assert.equal(coverage([["DECISION_MAKER"], ["CHAMPION"]]).covered, true);
});

test("test path settings: {} runs now and writes; dry_run plans only; now moves the clock", () => {
  assert.deepEqual(committeeSettings({}, NOW), { write: true, now: NOW, now_iso: new Date(NOW).toISOString() });
  assert.equal(committeeSettings({ dry_run: true }, NOW).write, false);
  assert.equal(committeeSettings({ dry_run: "true" }, NOW).write, true, "only boolean true is a dry run");
  assert.equal(committeeSettings({ now: "2026-12-10T00:00:00Z" }, NOW).now, Date.UTC(2026, 11, 10));
});

test("rep override: 400 for a bad body, 404, 409 for a non-demo contact, a resend changes nothing, auto hands back", () => {
  const all = `buying_role must be one or more of ${COMMITTEE.roles.join(", ")}, or auto`;
  assert.deepEqual(validateRoleOverride({}).errors, ["email or contact_id required", all]);
  assert.deepEqual(validateRoleOverride({ email: "a@x.example.com", buying_role: "kingmaker" }).errors, [all]);
  assert.deepEqual(validateRoleOverride({ email: "a@x.example.com", buying_role: [] }).errors, [all]);
  assert.deepEqual(validateRoleOverride({ email: "a@x.example.com", buying_role: ["auto", "champion"] }).errors, ["auto cannot be mixed with roles"]);
  const v = validateRoleOverride({ email: " A@X.example.com ", buying_role: ["decision maker", "Champion"] });
  assert.deepEqual([v.ok, v.email, v.roles, v.auto], [true, "a@x.example.com", ["CHAMPION", "DECISION_MAKER"], false]);
  assert.equal(validateRoleOverride({ contact_id: "123", buying_role: "budget-holder" }).roles[0], "BUDGET_HOLDER");
  assert.equal(planRoleOverride(v, null, NOW).status, 404);
  const real = planRoleOverride(v, { id: "9", properties: { email: "x@realco-planted.com", hs_buying_role: "CHAMPION" } }, NOW);
  assert.deepEqual([real.status, real.write], [409, false]);
  assert.equal(JSON.stringify(real).includes("CHAMPION"), false, "nothing of the real record is shown");
  const contact = { id: "5", properties: { email: "a@x.example.com", hs_buying_role: "INFLUENCER", buying_role_source: "title_rule" } };
  const first = planRoleOverride(v, contact, NOW);
  assert.deepEqual([first.status, first.changed, first.write, first.properties], [200, true, true,
    { hs_buying_role: "CHAMPION;DECISION_MAKER", buying_role_source: "rep", buying_role_reason: `Set by a rep ${new Date(NOW).toISOString()}.` }]);
  const again = planRoleOverride(v, { ...contact, properties: { ...contact.properties, ...first.properties } }, NOW + 1000);
  assert.deepEqual([again.status, again.changed, again.write], [200, false, false]);
  assert.equal(planRoleOverride({ ...v, dry_run: true }, contact, NOW).write, false);
  const auto = validateRoleOverride({ email: "a@x.example.com", buying_role: "AUTO" });
  const back = planRoleOverride(auto, { ...contact, properties: { ...contact.properties, ...first.properties } }, NOW);
  assert.deepEqual([back.changed, back.properties.hs_buying_role, back.properties.buying_role_source], [true, "", ""]);
  const next = planContactRole({ id: "5", properties: { email: "a@x.example.com", jobtitle: "VP of Sales", ...back.properties } }, []);
  assert.deepEqual([next.kept, next.update.hs_buying_role], [null, "DECISION_MAKER"], "after auto the job guesses again");
  assert.equal(planRoleOverride(auto, { id: "5", properties: { email: "a@x.example.com", ...back.properties } }, NOW).changed, false, "auto twice: nothing");
});

test("report section: counts what is stored, by hand on the seeded world after one run and two rep overrides", () => {
  const w = world();
  const before = committeeReport(w);
  assert.deepEqual([before.open_deals, before.contacts, before.by_source.none, before.no_champion], [6, 13, 13, 6], "before any run: nothing stored");
  apply(w, planCommittee(w));
  w.contacts = w.contacts.map((x) => (x.id === "201" ? { ...x, properties: { ...x.properties, hs_buying_role: "DECISION_MAKER", buying_role_source: "rep" } } : x));
  const r = committeeReport(w);
  assert.deepEqual(r, {
    open_deals: 6, single_threaded: 2, no_decision_maker: 3, no_champion: 0, covered: 2, contacts: 13,
    by_role: { BLOCKER: 0, BUDGET_HOLDER: 1, CHAMPION: 7, DECISION_MAKER: 3, END_USER: 4, EXECUTIVE_SPONSOR: 0, INFLUENCER: 4, LEGAL_AND_COMPLIANCE: 1, OTHER: 0 },
    by_source: { title_rule: 5, behaviour: 7, rep: 1, enrichment: 0, none: 0 }, skipped_non_demo_deals: 1, no_company: 1,
  });
  assert.match(committeeMarkdown(r), /\| 6 \| 2 \| 3 \| 0 \| 2 \|/);
});

// ---- fields, reset, the seeded leads, the title check ----
const { readCsv, replay } = require("./replay.js");
const leadRows = readCsv(path.join(__dirname, "committee-leads.csv"));

test("setup creates buying_role_source and buying_role_reason with the rule file's values; fields.md lists them and hs_buying_role", () => {
  const js = wf("setup-workflow.json").nodes.find((n) => n.name === "Property definitions").parameters.jsCode;
  const defs = JSON.parse(js.slice("return ".length, js.lastIndexOf(".map(")));
  const d = (n) => defs.find((x) => x.objectType === "contacts" && x.def.name === n)?.def;
  assert.deepEqual(d("buying_role_source").options.map((o) => o.value), COMMITTEE.sources);
  assert.equal(d("buying_role_reason").fieldType, "textarea");
  assert.equal(d("hs_buying_role"), undefined, "HubSpot's own field: never created");
  const doc = fs.readFileSync(path.join(__dirname, "fields.md"), "utf8");
  for (const n of ["buying_role_source", "buying_role_reason", "hs_buying_role"]) assert.ok(doc.includes("| `" + n + "` |"), n);
  for (const r of COMMITTEE.roles) assert.ok(doc.includes("`" + r + "`"), r);
});

test("the reset knows every committee lead and domain", () => {
  const recs = wf("reset-workflow.json").nodes.find((n) => n.name === "Demo records").parameters.jsCode;
  for (const r of leadRows) assert.ok(recs.includes(`"${r.email}"`) && recs.includes(`"${r.domain}"`), r.id);
});

test("committee-leads.csv: made-up example.com people, routed offline to the expected queues, 4 companies and exactly 4 deals", () => {
  assert.equal(leadRows.length, 10);
  for (const r of leadRows) assert.match(r.email, /^[a-z]+@[a-z]+\.committee\.example\.com$/, r.id);
  const st = { contacts: {}, companies: {} };
  const out = replay(leadRows.map(({ expect_queue, expect_roles, expect_source, ...l }) => l), st);
  for (const o of out) assert.equal(o.queue, leadRows.find((r) => r.id === o.id).expect_queue, o.id);
  assert.equal(Object.keys(st.companies).length, 4);
  assert.deepEqual(out.filter((o) => o.deal).map((o) => o.id), ["C05", "C08", "C09", "C10"], "only the last person per company opens a deal");
  // the roles each one should end with: the title rule, plus champion for the form contact on the deal
  for (const r of leadRows) {
    const p = planContactRole({ id: r.id, properties: { email: r.email, jobtitle: r.job_title, last_submission_id: "x" } }, out.find((o) => o.id === r.id).deal ? ["d"] : []);
    assert.deepEqual([p.roles.join(";"), p.source], [r.expect_roles, r.expect_source], r.id);
  }
});

test("committee-titles.csv: 40 titles, rule_guess = today's rule, role_by_hand left for Manveen; the scorer says not yet scored", () => {
  const rows = readCsv(path.join(__dirname, "committee-titles.csv"));
  assert.equal(rows.length, 40);
  assert.equal(new Set(rows.map((r) => r.title)).size, 40);
  for (const r of rows) assert.equal(r.rule_guess, titleRole(r.title).role || "none", r.id);
  const { score } = require("./committee_score.js");
  const s = score(rows);
  if (s.labelled === 0) assert.deepEqual([s.total, s.agree, s.graded.length], [40, 0, 0]);
  // the scorer itself, on made-up labels (not his): agreement, a miss, "none", an unreadable label
  const t = score([{ id: "a", title: "VP of Sales", role_by_hand: "decision maker" }, { id: "b", title: "CTO", role_by_hand: "DECISION_MAKER" },
    { id: "c", title: "asdf", role_by_hand: "none" }, { id: "d", title: "CEO", role_by_hand: "kingmaker" }, { id: "e", title: "CFO", role_by_hand: "" }]);
  assert.deepEqual([t.labelled, t.bad, t.agree, t.misses.map((m) => m.id)], [4, ["d"], 2, ["b"]]);
});

// ---- the workflows: the code n8n runs is this folder's, and every write is behind its gate ----
const pureOf = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
const glueOf = (f) => fs.readFileSync(path.join(__dirname, f), "utf8").replace(/\r\n/g, "\n");
const committeeCode = (...glues) => [pureOf("hygiene.js"), pureOf("committee.js"), ...glues.map(glueOf)].join("\n");
const reach = (w, from) => {
  const seen = new Set();
  const walk = (n) => { if (seen.has(n)) return; seen.add(n); for (const o of w.connections[n]?.main || []) for (const x of o || []) walk(x.node); };
  walk(from);
  return seen;
};
const WRITE = /batch\/(create|update|archive|associate)|\/associations\/.*\/default/;
const isWrite = (n) => n.type === "n8n-nodes-base.httpRequest" && (n.parameters.method !== "POST" && n.parameters.method !== "GET" || WRITE.test(n.parameters.url) || (n.parameters.method === "POST" && /\/objects\/[a-z]+$/.test(n.parameters.url)));

test("the committee workflow: this folder's code, nightly schedule plus a test webhook, HubSpot only, writes only behind write gates", () => {
  const w = wf("committee-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const next = nextOf(w);
  assert.equal(by.Plan.parameters.jsCode, committeeCode("committee_reads_glue.js", "committee_glue.js"), "run python3 deploy.py --export");
  assert.ok(by["Run settings"].parameters.jsCode.startsWith(committeeCode()));
  assert.deepEqual(by["Every night"].parameters.rule.interval[0], { field: "days", daysInterval: 1, triggerAtHour: 3 });
  assert.equal(by["Test run"].parameters.path, "inbound-committee-test");
  for (const n of w.nodes.filter((x) => x.type === "n8n-nodes-base.httpRequest")) assert.match(n.parameters.url, /^=?(\{\{ ')?https:\/\/api\.hubapi\.com\//, n.name);
  const writers = w.nodes.filter(isWrite).map((n) => n.name).sort();
  assert.deepEqual(writers, ["Create tasks", "Update roles"]);
  assert.deepEqual(next("New tasks?"), ["Create tasks"]);
  assert.deepEqual(next("Role updates?"), ["Role batches"]);
  for (const gate of ["New tasks?", "Role updates?"]) assert.match(JSON.stringify(by[gate].parameters), /\$\(\\"Plan\\"\)\.first\(\)\.json\.write &&/, gate);
  // nothing between the trigger and Plan writes; tasks are created before roles (the marker makes a resumed run safe)
  const beforePlan = [...reach(w, "Run settings")].filter((n) => !reach(w, "Plan").has(n) || n === "Plan");
  assert.equal(beforePlan.some((n) => isWrite(by[n])), false);
  assert.ok(reach(w, "Create tasks").has("Update roles"));
  assert.match(by["Create tasks"].parameters.jsonBody, /associationTypeId: 216/);
  assert.match(by["Create tasks"].parameters.jsonBody, /associationTypeId: 204/);
  assert.match(by["Committee contact reads"].parameters.jsCode, /isDemoDomain/, "only demo companies' contacts are read");
});

test("the rep decision workflow's buying-role branch: this folder's code; a 400, 404, 409 or no-change answer reaches no write", () => {
  const w = wf("decision-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const next = nextOf(w);
  assert.deepEqual(next("Buying role?", 0), ["Check role"]);
  assert.equal(by["Decide role"].parameters.jsCode, committeeCode("committee_role_glue.js"));
  assert.ok(by["Check role"].parameters.jsCode.startsWith(committeeCode()));
  for (const n of [...reach(w, next("Role valid?", 1)[0]), ...reach(w, next("Write role?", 1)[0])]) assert.equal(isWrite(by[n]), false, n);
  assert.match(JSON.stringify(by["Write role?"].parameters), /\$json\.write/);
  assert.deepEqual(next("Update role contact"), ["Respond role recorded"]);
  assert.equal(by["Read role contact"].parameters.method, "GET");
  assert.match(JSON.stringify(by["Buying role?"].parameters), /'buying_role' in/);
});

test("the funnel report's committee section: after the outbound section, this folder's code, reads only", () => {
  const w = wf("funnel-workflow.json");
  const by = Object.fromEntries(w.nodes.map((n) => [n.name, n]));
  const next = nextOf(w);
  assert.deepEqual(next("Outbound section"), ["Find open deals"]);
  assert.equal(by["Committee section"].parameters.jsCode, committeeCode("committee_reads_glue.js", "committee_report_glue.js"));
  for (const n of reach(w, "Find open deals")) assert.equal(isWrite(by[n]), false, n);
  assert.equal(by["Tasks of deals"], undefined, "the report does not read tasks");
  assert.deepEqual(next("Read committee contacts"), ["Committee section"]);
  assert.deepEqual(next("Any open deals?", 1), ["Committee section"]);
});

// ---- the glue, run as n8n runs it: the exported Code nodes against a fake $() holding HubSpot-shaped answers ----
function fakeN8n(outputs) {
  return (name) => ({
    isExecuted: name in outputs,
    first: () => { if (!(name in outputs)) throw new Error(`node ${name} did not run`); return { json: [].concat(outputs[name])[0] }; },
    all: () => [].concat(outputs[name] || []).map((json) => ({ json })),
  });
}
const runNode = (code, outputs) => new Function("$", code)(fakeN8n(outputs)).map((i) => i.json);
const assocBody = (m) => ({ statusCode: 200, body: { results: Object.entries(m).filter(([, to]) => to.length).map(([from, to]) => ({ from: { id: from }, to: to.map((t) => ({ toObjectId: Number(t) })) })) } });
// the read chain's answers for a world, node by node, running the chain's own Code nodes in order
function chainOutputs(w, flow, settings) {
  const by = Object.fromEntries(flow.nodes.map((n) => [n.name, n]));
  const o = { "Run settings": settings };
  o["Find open deals"] = { statusCode: 200, body: { total: w.deals.length, results: w.deals } };
  o["Open deal ids"] = runNode(by["Open deal ids"].parameters.jsCode, o)[0];
  o["Companies of deals"] = assocBody(w.dealCompanies);
  o["Contacts of deals"] = assocBody(w.dealContacts);
  o["Committee company ids"] = runNode(by["Committee company ids"].parameters.jsCode, o)[0];
  const asked = new Set(o["Committee company ids"].company_ids);
  o["Read deal companies"] = { statusCode: 200, body: { results: w.companies.filter((c) => asked.has(c.id)) } };
  o["Contacts of companies"] = assocBody(Object.fromEntries(Object.entries(w.companyContacts).filter(([k]) => asked.has(k))));
  const reads = runNode(by["Committee contact reads"].parameters.jsCode, o);
  o["Committee contact reads"] = reads;
  o["Read committee contacts"] = reads.map((r) => ({ statusCode: 200, body: { results: w.contacts.filter((c) => r.body.inputs.some((i) => i.id === c.id)) } }));
  if (by["Tasks of deals"]) {
    o["Tasks of deals"] = assocBody(w.dealTasks);
    o["Read deal tasks"] = { statusCode: 200, body: { results: w.tasks } };
  }
  return { o, by, contactsRead: reads.flatMap((r) => r.body.inputs.map((i) => i.id)) };
}

test("glue: the committee workflow's Plan node plans the seeded world exactly as planCommittee does, and never reads a real company's people", () => {
  const w = world();
  const { o, by, contactsRead } = chainOutputs(w, wf("committee-workflow.json"), committeeSettings({}, NOW));
  assert.ok(!contactsRead.includes("901"), "the real company's contact is never asked for");
  const out = runNode(by.Plan.parameters.jsCode, o)[0];
  const direct = planCommittee(w);
  assert.deepEqual([out.counts, out.new_tasks, out.role_updates], [direct.counts, direct.new_tasks, direct.role_updates]);
  assert.deepEqual(out.role_batches, [direct.role_updates]);
  assert.equal(out.write, true);
  assert.equal(JSON.stringify(out.stored).includes("realmail-planted"), false, "a non-demo contact is stored as an id only");
  assert.ok(out.stored.contacts.some((c) => c.id === "106" && c.demo === false && !("email" in c)));
  // a read that fails stops the plan
  assert.throws(() => runNode(by.Plan.parameters.jsCode, { ...o, "Contacts of deals": { statusCode: 500, body: {} } }), /Contacts of deals: HubSpot answered 500/);
  const failed = { ...o, "Find open deals": { statusCode: 429, body: {} } };
  failed["Open deal ids"] = runNode(by["Open deal ids"].parameters.jsCode, failed)[0];
  assert.throws(() => runNode(by.Plan.parameters.jsCode, failed), /Find open deals: HubSpot answered 429/);
});

test("glue: no open deals plans nothing; a dry run plans but write is false", () => {
  const flow = wf("committee-workflow.json");
  const w = { ...world(), deals: [] };
  const { o, by } = chainOutputs(w, flow, committeeSettings({ dry_run: true }, NOW));
  const only = { "Run settings": o["Run settings"], "Find open deals": o["Find open deals"], "Open deal ids": o["Open deal ids"] };
  const out = runNode(by.Plan.parameters.jsCode, only)[0];
  assert.deepEqual([out.counts.open_deals, out.counts.changes, out.write], [0, 0, false]);
});

test("glue: the funnel report's committee section counts what is stored, and a failed read costs only this section", () => {
  const flow = wf("funnel-workflow.json");
  const w = world();
  apply(w, planCommittee(w));
  const { o, by } = chainOutputs(w, flow, {});
  o["Outbound section"] = { markdown: "# Funnel", outbound: { x: 1 } };
  const out = runNode(by["Committee section"].parameters.jsCode, o)[0];
  const r = committeeReport(w);
  assert.deepEqual({ ...out.committee, search_total: undefined, truncated: undefined }, { ...r, search_total: undefined, truncated: undefined });
  assert.equal(out.outbound.x, 1, "earlier sections passed on unchanged");
  assert.match(out.markdown, /^# Funnel\n\n## Buying committee/);
  const bad = runNode(by["Committee section"].parameters.jsCode, { ...o, "Read committee contacts": [{ statusCode: 502, body: {} }] })[0];
  assert.deepEqual([bad.committee, bad.committee_error, bad.markdown], [null, "Read committee contacts: HubSpot answered 502", "# Funnel"]);
});

test("glue: the role branch answers 404, 409, 200 changed, and a resend 200 unchanged", () => {
  const flow = wf("decision-workflow.json");
  const by = Object.fromEntries(flow.nodes.map((n) => [n.name, n]));
  const decide = (body, read) => {
    const check = runNode(by["Check role"].parameters.jsCode, { "Rep decision": { body } })[0];
    return runNode(by["Decide role"].parameters.jsCode, { "Check role": check, "Read role contact": read })[0];
  };
  const body = { email: "theo@brindlecove.committee.example.com", buying_role: "decision maker" };
  assert.equal(decide(body, { statusCode: 404, body: {} }).status, 404);
  assert.equal(decide(body, { statusCode: 200, body: { id: 7, properties: { email: "x@real-planted.com" } } }).status, 409);
  const first = decide(body, { statusCode: 200, body: { id: 7, properties: { email: body.email, hs_buying_role: "INFLUENCER", buying_role_source: "title_rule" } } });
  assert.deepEqual([first.status, first.write, first.properties.hs_buying_role, first.buying_role], [200, true, "DECISION_MAKER", ["DECISION_MAKER"]]);
  const again = decide(body, { statusCode: 200, body: { id: 7, properties: { email: body.email, ...first.properties } } });
  assert.deepEqual([again.status, again.changed, again.write], [200, false, false]);
  assert.throws(() => decide(body, { statusCode: 500, body: {} }), /Read role contact: HubSpot answered 500/);
});

test("the live checks' lists of the report's read-only nodes cover every HTTP node on the report path (committee reads included)", () => {
  const w = wf("funnel-workflow.json");
  const http = [...reach(w, "Count contacts")].filter((n) => w.nodes.find((x) => x.name === n).type === "n8n-nodes-base.httpRequest").sort();
  for (const [f, v] of [["funnel_live.js", "READ_NODES"], ["handoff_live.js", "REPORT_READ_NODES"]]) {
    const src = fs.readFileSync(path.join(__dirname, f), "utf8");
    const list = JSON.parse(new RegExp(`const ${v} = (\\[[^\\]]*\\]);`).exec(src)[1]);
    assert.deepEqual([...list].sort(), http, f);
  }
});

// ---- the live check's offline parts: the SQL recount and the model of the demo portal ----
const { recountCommittee, expectedDeals } = require("./committee_live.js");

test("the SQL recount (committee_recount.sql) = committeeReport, on the stored read-back of the seeded world after a run and a rep override", () => {
  const w = world();
  apply(w, planCommittee(w));
  w.contacts = w.contacts.map((x) => (x.id === "201" ? { ...x, properties: { ...x.properties, hs_buying_role: "DECISION_MAKER", buying_role_source: "rep" } } : x));
  const { o, by } = chainOutputs(w, wf("committee-workflow.json"), committeeSettings({ dry_run: true }, NOW));
  const stored = runNode(by.Plan.parameters.jsCode, o)[0].stored;
  const { skipped_non_demo_deals, no_company, ...r } = committeeReport(w);
  assert.deepEqual(recountCommittee(stored), r);
  // and on an empty portal, and with a deal whose only contact is gone
  assert.deepEqual(recountCommittee({ deals: [], companies: [], contacts: [] }).open_deals, 0);
  const lonely = { deals: [{ id: "1", dealstage: "appointmentscheduled" }], deal_companies: { 1: ["5"] }, companies: [{ id: "5", demo: true }], contacts: [] };
  assert.deepEqual([recountCommittee(lonely).open_deals, recountCommittee(lonely).no_decision_maker, recountCommittee(lonely).single_threaded], [1, 1, 0]);
});

test("the demo portal model: the four committee companies come out as planned, among every inbound deal", () => {
  const x = expectedDeals([{ id: "C02", role: "BLOCKER" }]);
  const keys = x.keys.filter((k) => /Quarlton|Brindlecove|Marrowfield|Tessgrove/.test(k));
  assert.deepEqual(keys, [
    "Brindlecove Health | 3 | false | true | false | false | [midmarket_ae] Multi-thread: find the decision maker at Brindlecove Health",
    "Marrowfield Retail | 1 | true | true | false | false | [smb_ae] Multi-thread: find the decision maker at Marrowfield Retail",
    "Quarlton Systems | 5 | false | false | false | true | -",
    "Tessgrove Labs | 1 | true | false | false | false | [midmarket_ae] Multi-thread: find a second contact at Tessgrove Labs",
  ]);
  assert.equal(x.roles["marcus@quarlton.committee.example.com"].roles, "BLOCKER", "the rep's role stands");
  assert.equal(x.roles["rhea@lumen-health.example.com"].source, "behaviour", "the agency's positive reply at Lumen Health is a champion");
});

// ---- feature 11: a contact the coverage job created (source enrichment) is protected like a rep's ----
test("an enrichment contact on an open deal keeps its roles and source through planCommittee, and counts toward the deal's coverage", () => {
  const w = world();
  const reason = "Set by the coverage job: BUDGET_HOLDER;DECISION_MAKER. Found by the people provider 2026-12-07T04:00:00.000Z for economic_buyer.";
  w.contacts.push(c("302", "fen@marrowfield.committee.example.com", "Founder", { hs_buying_role: "BUDGET_HOLDER;DECISION_MAKER", buying_role_source: "enrichment", buying_role_reason: reason }));
  w.companyContacts[13].push("302");
  const p = planCommittee(w);
  assert.ok(!p.role_updates.some((u) => u.id === "302"), "never rewritten, never taken as a hand edit");
  assert.deepEqual([rolesOf(p, "302").roles, rolesOf(p, "302").source], [["BUDGET_HOLDER", "DECISION_MAKER"], "enrichment"]);
  assert.equal(p.counts.hand_edits, 0);
  const d3 = byId(p)[3];
  assert.deepEqual([d3.contacts, d3.single_threaded, d3.no_decision_maker, d3.task], [2, false, false, "not needed"], "the added founder closes Marrowfield's gaps");
  const again = planCommittee(apply(w, p));
  assert.ok(!again.role_updates.some((u) => u.id === "302"));
  assert.ok(COMMITTEE.protectedSources.includes("enrichment") && COMMITTEE.protectedSources.includes("rep"));
  assert.deepEqual(COMMITTEE.sources, ["title_rule", "behaviour", "rep", "enrichment"], "a source of buying_role_source like the others");
  // the report counts it as its own source, and the SQL recount agrees
  const r = committeeReport(w);
  assert.equal(r.by_source.enrichment, 1);
  assert.equal(r.by_source.none, 0);
  assert.match(committeeReportLine(r), /1 enrichment/);
  assert.match(committeeMarkdown(r), /enrichment 1/);
  const { o, by } = chainOutputs(w, wf("committee-workflow.json"), committeeSettings({ dry_run: true }, NOW));
  const stored = runNode(by.Plan.parameters.jsCode, o)[0].stored;
  const { skipped_non_demo_deals, no_company, ...rest } = r;
  assert.deepEqual(recountCommittee(stored), rest);
});
