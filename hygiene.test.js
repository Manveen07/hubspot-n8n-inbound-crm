// Run: node --test   (from this folder)
// Feature 7: the nightly data-hygiene job (title -> seniority/function, country codes, duplicate companies, missing fields,
// recycling nurture leads whose recycle date has come). RULES.md, "Data hygiene".
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { HYGIENE, seniorityOf, functionOf, countryCode, duplicateGroups, mergePlan, recycle, plan, summaryLine, runSettings } = require("./hygiene.js");
const { CONFIG } = require("./route.js");
const { DECISION } = require("./decision.js");
const { SLA } = require("./sla.js");
const { readCsv } = require("./replay.js");

const NOW = Date.UTC(2026, 10, 24, 2, 0, 0); // 24 Nov 2026 02:00 UTC, the nightly run
const contact = (id, p = {}) => ({
  id: String(id),
  properties: {
    email: `p${id}@acme.example.com`, firstname: "Pat", lastname: `P${id}`, company: "Acme",
    jobtitle: "VP of Sales", country: "US", routed_to: "midmarket_ae", lead_score: "70", routing_reason: "fit 40; intent 30",
    last_submission_id: "abc", first_touch_source: "google", last_touch_source: "google", hubspot_owner_id: "9",
    title_seniority: "vp", title_function: "sales", ...p,
  },
});
const company = (id, domain, createdate, p = {}) => ({ id: String(id), properties: { domain, name: "Acme", createdate, account_queue: "midmarket_ae", numberofemployees: "420", country: "US", ...p } });
const ftTask = (id, queue, status = "NOT_STARTED") => ({ id: String(id), properties: { hs_task_subject: `[${queue}] First touch: Pat, Acme`, hs_task_status: status } });

// what HubSpot holds after the plan's writes, so a second run can be planned on it
function apply(s, p) {
  const upd = (list, updates) => list.map((x) => {
    const u = updates.find((y) => y.id === x.id);
    return u ? { ...x, properties: { ...x.properties, ...u.properties } } : x;
  });
  const archived = new Set(p.archive_company_ids);
  const contactCompanies = Object.fromEntries(Object.entries(s.contactCompanies).map(([c, ids]) => [c, [...new Set(ids.map((id) => p.keeper_of[id] || id))]]));
  const tasks = [...s.tasks];
  const contactTasks = { ...s.contactTasks };
  p.new_tasks.forEach((t, i) => {
    const id = `new${i}`;
    tasks.push({ id, properties: { ...t.properties } });
    contactTasks[t.contact_id] = [...(contactTasks[t.contact_id] || []), id];
  });
  return {
    ...s,
    contacts: upd(s.contacts, p.contact_updates),
    companies: upd(s.companies, p.company_updates).filter((c) => !archived.has(c.id)),
    contactCompanies,
    tasks,
    contactTasks,
  };
}

test("title -> seniority: exec / vp / director / manager / ic / student / unknown", () => {
  const want = {
    "VP of Sales": "vp", "VP, Marketing": "vp", "Vice President, Revenue": "vp", "SVP Sales": "vp",
    "Co-founder & CEO": "exec", CEO: "exec", Founder: "exec", "Chief Revenue Officer": "exec", CFO: "exec", President: "exec",
    "Sr. Dir, RevOps": "director", "Director of Revenue Operations": "director", "Head of Growth": "director", "Head of IT": "director", "Operations Director": "director",
    "Sales Manager": "manager", "Marketing Operations Manager": "manager", "IT Procurement Lead": "manager", "Senior Manager Sales Systems": "manager", "Office Manager": "manager",
    "Account Executive": "ic", Consultant: "ic", "Growth Marketer": "ic", "Sales Operations Analyst": "ic", "sales development rep": "ic", "Product Owner": "ic",
    Student: "student", "Marketing Intern": "student",
    "": "unknown", "  ": "unknown", asdf: "unknown", "n/a": "unknown", test: "unknown",
  };
  assert.deepEqual(Object.fromEntries(Object.keys(want).map((t) => [t, seniorityOf(t)])), want);
  assert.equal(seniorityOf(undefined), "unknown");
  assert.equal(seniorityOf(null), "unknown");
});

test("title -> function: sales / marketing / revops-ops / it / finance / founder / other", () => {
  const want = {
    "VP of Sales": "sales", "Account Executive": "sales", "Chief Revenue Officer": "sales", "Head of Sales Development": "sales", "sales development rep": "sales",
    "VP, Marketing": "marketing", "Head of Growth": "marketing", "Growth Marketer": "marketing",
    "Sr. Dir, RevOps": "revops-ops", "Director of Revenue Operations": "revops-ops", "Marketing Operations Manager": "revops-ops", "Sales Operations Analyst": "revops-ops",
    "Senior Manager Sales Systems": "revops-ops", "Operations Director": "revops-ops",
    "Head of IT": "it", "IT Procurement Lead": "it", CTO: "it",
    CFO: "finance", "Financial Controller": "finance", "Head of Procurement": "finance",
    "Co-founder & CEO": "founder", Founder: "founder", CEO: "founder", "Owner": "founder", President: "founder",
    "Vice President of Sales": "sales",
    "Office Manager": "other", Consultant: "other", Student: "other", "": "other", asdf: "other",
  };
  assert.deepEqual(Object.fromEntries(Object.keys(want).map((t) => [t, functionOf(t)])), want);
});

test("every title in leads.csv and hygiene-leads.csv maps to a seniority and function from the lists", () => {
  const all = [...readCsv(path.join(__dirname, "leads.csv")), ...readCsv(path.join(__dirname, "hygiene-leads.csv"))];
  assert.equal(all.length, 27);
  for (const l of all) {
    assert.ok(HYGIENE.seniorities.includes(seniorityOf(l.job_title)), l.id);
    assert.ok(HYGIENE.functions.includes(functionOf(l.job_title)), l.id);
  }
});

test("country codes: names and aliases -> ISO alpha-2; unknown values -> null (left as they are)", () => {
  const want = {
    UK: "GB", " uk ": "GB", "United Kingdom": "GB", "Great Britain": "GB", england: "GB", GB: "GB",
    "United States": "US", usa: "US", "U.S.A.": "US", US: "US", us: "US", america: "US",
    Deutschland: "DE", germany: "DE", DE: "DE", " Sweden": "SE", Nigeria: "NG", Japan: "JP", "México": "MX", Mexico: "MX",
    Europe: null, EU: null, Narnia: null, "": null, "  ": null,
  };
  assert.deepEqual(Object.fromEntries(Object.keys(want).map((v) => [v, countryCode(v)])), want);
  // every country code in the demo data is in the map, so the live check only flags the planted unknown
  for (const l of readCsv(path.join(__dirname, "leads.csv"))) assert.ok(countryCode(l.country), l.id);
});

test("the routing workflow cleans country at the door with the same map (no nightly tug of war)", () => {
  assert.deepEqual(CONFIG.countries, HYGIENE.countries);
  const { route } = require("./route.js");
  const r = (country) => route({ email: "a@acme.example.com", source: "demo form", country }).lead.country;
  assert.equal(r("United Kingdom"), "GB");
  assert.equal(r(" usa "), "US");
  assert.equal(r("Deutschland"), "DE");
  assert.equal(r("Europe"), "EUROPE", "unknown: uppercased as before, left for the hygiene report");
  assert.equal(r(""), "");
});

test("duplicate companies: grouped by domain (case, spaces, www.), oldest first; single domains are not duplicates", () => {
  const cos = [
    company(30, "northwind.example.com", "2026-11-24T01:00:00Z", { name: "northwind.example.com", account_queue: "" }),
    company(10, "Northwind.example.com ", "2026-11-23T10:00:00Z"),
    company(20, "www.northwind.example.com", "2026-11-23T10:00:00Z"),
    company(40, "solo.example.com", "2026-11-23T10:00:00Z"),
    company(50, "", "2026-11-23T10:00:00Z"),
  ];
  assert.deepEqual(duplicateGroups(cos), [{ domain: "northwind.example.com", ids: ["10", "20", "30"] }]);
});

test("merge plan: keep the oldest, fill its blanks from the copies, move contacts and deals, archive the copies", () => {
  const keep = company(10, "northwind.example.com", "2026-11-23T10:00:00Z", { name: "northwind.example.com", account_queue: "", numberofemployees: "", country: "" });
  const copy = company(20, "northwind.example.com", "2026-11-23T10:05:00Z", { name: "Northwind Freight", account_queue: "midmarket_ae", numberofemployees: "420", country: "US", hubspot_owner_id: "9" });
  const m = mergePlan({ domain: "northwind.example.com", ids: ["10", "20"] }, { companies: [keep, copy], companyContacts: { 10: ["1"], 20: ["1", "2"] }, companyDeals: { 20: ["d1"] } });
  assert.deepEqual(m, {
    domain: "northwind.example.com", keep: "10", archive: ["20"], safe: true, why: "same domain, one owner",
    fill: { name: "Northwind Freight", account_queue: "midmarket_ae", numberofemployees: "420", country: "US", hubspot_owner_id: "9" },
    move_contacts: ["2"], move_deals: ["d1"],
  });
});

test("merge plan: report only when two owners disagree, for a free-mail domain, or outside the demo domains", () => {
  const ctx = (a, b, domain = "northwind.example.com") => ({ companies: [company(1, domain, "2026-11-23T10:00:00Z", a), company(2, domain, "2026-11-23T11:00:00Z", b)], companyContacts: {}, companyDeals: {} });
  const two = mergePlan({ domain: "northwind.example.com", ids: ["1", "2"] }, ctx({ account_queue: "enterprise_ae" }, { account_queue: "smb_ae" }));
  assert.equal(two.safe, false);
  assert.equal(two.why, "two owners: enterprise_ae, smb_ae (a person decides)");
  assert.equal(mergePlan({ domain: "gmail.com", ids: ["1", "2"] }, ctx({}, {}, "gmail.com")).safe, false);
  const real = mergePlan({ domain: "acme.com", ids: ["1", "2"] }, ctx({}, {}, "acme.com"));
  assert.deepEqual([real.safe, real.why], [false, "not a demo domain (example.com): report only"]);
  // same owner on both is fine
  assert.equal(mergePlan({ domain: "northwind.example.com", ids: ["1", "2"] }, ctx({}, {})).safe, true);
});

test("recycle: a nurture lead whose recycle date has come moves to sdr with a first-touch task; not before, not twice", () => {
  const due = contact(7, { routed_to: "nurture", recycle_date: "2026-11-24", rep_decision: "reject", rejection_reason: "too_small", decision_queue: "midmarket_ae", hs_lead_status: "BAD_TIMING", lifecyclestage: "opportunity" });
  const r = recycle(due, [], NOW);
  assert.deepEqual(r.properties, {
    routed_to: "sdr", recycle_date: "", recycled_at: new Date(NOW).toISOString(), hs_lead_status: "OPEN",
    routing_reason: "recycled from nurture 2026-11-24 (recycle date 2026-11-24; rejected by midmarket_ae: too_small): SDR re-qualifies",
  });
  assert.match(r.task.hs_task_subject, SLA.firstTouchSubject);
  assert.equal(r.task.hs_task_subject, "[sdr] First touch: Pat P7, Acme");
  assert.equal(r.task.hs_timestamp, new Date(NOW + CONFIG.slaHours.sdr * 3600e3).toISOString());
  assert.equal(r.task.hubspot_owner_id, "9");
  // a subscriber is moved forward to lead (sdr's stage); lifecycle never moves back
  assert.equal(recycle(contact(8, { routed_to: "nurture", recycle_date: "2026-01-01", lifecyclestage: "subscriber" }), [], NOW).properties.lifecyclestage, "lead");
  // not yet, no date, not nurture: nothing
  assert.equal(recycle(contact(9, { routed_to: "nurture", recycle_date: "2026-11-25" }), [], NOW), null);
  assert.equal(recycle(contact(9, { routed_to: "nurture", recycle_date: "" }), [], NOW), null);
  assert.equal(recycle(contact(9, { routed_to: "sdr", recycle_date: "2026-01-01" }), [], NOW), null);
  // HubSpot may send the date as midnight epoch ms
  assert.ok(recycle(contact(9, { routed_to: "nurture", recycle_date: String(Date.UTC(2026, 10, 24)) }), [], NOW));
  // a retry after the task landed but the contact write failed: no second task
  assert.equal(recycle(due, [ftTask("t1", "sdr")], NOW).task, null);
});

function state() {
  const contacts = [
    contact(1, { jobtitle: "Sr. Dir, RevOps", country: "United Kingdom", title_seniority: "", title_function: "" }),
    contact(2, { jobtitle: "Co-founder & CEO", country: "usa", title_seniority: "", title_function: "" }),
    contact(3, { jobtitle: "", country: "Europe", routed_to: "nurture", title_seniority: "", title_function: "", hubspot_owner_id: "" }),
    contact(4, { routed_to: "nurture", recycle_date: "2026-11-20", rep_decision: "reject", rejection_reason: "bad_timing", decision_queue: "smb_ae" }),
    contact(5, { routed_to: "nurture", recycle_date: "2027-02-21", rep_decision: "reject", rejection_reason: "bad_timing" }),
    contact(6, { first_touch_source: "", lead_score: "" }),
    contact(7, { routed_to: "nurture", rep_decision: "reject", rejection_reason: "no_budget", recycle_date: "" }),
  ];
  const companies = [
    company(100, "northwind.example.com", "2026-11-23T10:00:00Z"),
    company(101, "northwind.example.com", "2026-11-23T10:00:05Z", { name: "northwind.example.com", account_queue: "", country: "" }),
    company(102, "solo.example.com", "2026-11-23T10:00:00Z", { country: "United States" }),
    company(103, "nobody.example.com", "2026-11-23T10:00:00Z", { account_queue: "" }),
  ];
  return {
    contacts,
    companies,
    contactCompanies: { 1: ["100"], 2: ["101"], 3: ["102"], 4: ["102"], 5: ["102"], 6: ["103"], 7: ["102"] },
    companyContacts: { 100: ["1"], 101: ["2", "1"], 102: ["3", "4", "5", "7"], 103: ["6"] },
    companyDeals: { 101: ["d9"] },
    tasks: [ftTask("t1", "midmarket_ae"), ftTask("t2", "midmarket_ae"), ftTask("t6", "midmarket_ae", "COMPLETED")],
    contactTasks: { 1: ["t1"], 2: ["t2"], 6: ["t6"] },
    now: NOW,
  };
}

test("plan: titles, countries, merges and recycles in one run; unknown countries listed, not written", () => {
  const p = plan(state());
  const by = Object.fromEntries(p.contact_updates.map((u) => [u.id, u.properties]));
  assert.deepEqual(by["1"], { title_seniority: "director", title_function: "revops-ops", country: "GB" });
  assert.deepEqual(by["2"], { title_seniority: "exec", title_function: "founder", country: "US" });
  assert.deepEqual(by["3"], { title_seniority: "unknown", title_function: "other" });
  assert.equal(by["4"].routed_to, "sdr");
  assert.equal(by["5"], undefined, "recycle date not reached, titles already right");
  assert.deepEqual(p.unknown_countries, [{ object: "contact", id: "3", value: "Europe" }]);
  const cby = Object.fromEntries(p.company_updates.map((u) => [u.id, u.properties]));
  assert.deepEqual(cby["102"], { country: "US" });
  assert.equal(cby["100"], undefined, "keeper already complete: nothing to fill");
  assert.deepEqual(p.merges.map((m) => [m.domain, m.keep, m.archive, m.safe]), [["northwind.example.com", "100", ["101"], true]]);
  assert.deepEqual(p.association_inputs.contacts, [{ from: { id: "100" }, to: { id: "2" } }]);
  assert.deepEqual(p.association_inputs.deals, [{ from: { id: "100" }, to: { id: "d9" } }]);
  assert.deepEqual(p.archive_company_ids, ["101"]);
  assert.deepEqual(p.keeper_of, { 101: "100" });
  assert.deepEqual(p.new_tasks.map((t) => [t.contact_id, t.properties.hs_task_subject]), [["4", "[sdr] First touch: Pat P4, Acme"]]);
  assert.deepEqual(p.recycled_ids, ["4"]);
  assert.equal(p.counts.title_updates, 3);
  assert.equal(p.counts.country_updates, 3); // contacts 1, 2 + company 102
});

test("missing-field report: counted per field on the state after this run's fixes, with examples", () => {
  const p = plan(state());
  assert.deepEqual(Object.keys(p.missing), HYGIENE.requiredFields);
  assert.deepEqual(p.missing, {
    routed_to: 0, lead_score: 1, routing_reason: 0, first_touch_source: 1, last_touch_source: 0, jobtitle: 1, country: 0,
    hubspot_owner_id: 0, company: 0, first_touch_task: 0, "company.account_queue": 1, recycle_date: 1,
  });
  // contact 6: AE queue, its company has no account_queue; contact 4 was recycled to sdr this run and has its new task;
  // contact 7 was rejected to nurture with no recycle date
  assert.deepEqual(p.missing_examples["company.account_queue"], ["p6@acme.example.com"]);
  assert.deepEqual(p.missing_examples.recycle_date, ["p7@acme.example.com"]);
  assert.deepEqual(p.missing_examples.jobtitle, ["p3@acme.example.com"]);
});

test("idempotent: run again on what HubSpot holds after the first run -> 0 changes", () => {
  const s = state();
  const first = plan(s);
  assert.ok(first.counts.changes > 0);
  const second = plan(apply(s, first));
  assert.deepEqual(second.contact_updates, []);
  assert.deepEqual(second.company_updates, []);
  assert.deepEqual(second.merges, []);
  assert.deepEqual(second.new_tasks, []);
  assert.equal(second.counts.changes, 0);
  assert.deepEqual(second.missing, first.missing, "the report was already computed on the fixed state");
});

test("a company outside the demo domains is never written, even when its country is a known name (live run 1, 24 Nov)", () => {
  const s = state();
  s.companies.push(company(200, "sony.com", "2026-11-22T12:31:54Z", { country: "Japan", account_queue: "" }));
  s.contactCompanies["1"] = ["100", "200"];
  const p = plan(s);
  assert.equal(p.company_updates.some((u) => u.id === "200"), false);
  assert.deepEqual(p.skipped_companies, ["200"]);
  assert.equal(p.counts.country_updates, 3, "unchanged: the real company is not counted as fixed");
});

test("an unsafe duplicate is reported and nothing about it is written", () => {
  const s = state();
  s.companies[1].properties.account_queue = "enterprise_ae";
  const p = plan(s);
  assert.deepEqual(p.merges.map((m) => [m.domain, m.safe]), [["northwind.example.com", false]]);
  assert.deepEqual([p.archive_company_ids, p.association_inputs.contacts, p.association_inputs.deals], [[], [], []]);
  assert.equal(p.counts.merged, 0);
  assert.equal(p.counts.report_only, 1);
});

test("run settings: the schedule cleans; the test path can seed demo duplicates and contact fields, nothing else", () => {
  assert.deepEqual(runSettings({}, NOW), { mode: "clean", write: true, now: NOW, now_iso: new Date(NOW).toISOString(), seed: { companies: [], contacts: [] } });
  assert.equal(runSettings({ dry_run: true }, NOW).write, false);
  const s = runSettings({
    seed: {
      duplicates: [{ domain: "Northwind.example.com", contact_id: "12" }, { domain: "acme.com", contact_id: "13" }, { domain: "x.example.com", contact_id: "drop" }],
      contacts: [{ id: "12", properties: { country: "usa", recycle_date: "2026-11-20", first_touch_source: "", email: "evil@x.com" } }, { id: "nope", properties: { country: "x" } }],
    },
  }, NOW);
  assert.equal(s.mode, "seed");
  assert.deepEqual(s.seed.companies, [{
    properties: { domain: "northwind.example.com", name: "northwind.example.com" },
    associations: [{ to: { id: "12" }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 280 }] }],
  }]);
  assert.deepEqual(s.seed.contacts, [{ id: "12", properties: { country: "usa", recycle_date: "2026-11-20", first_touch_source: "" } }]);
});

test("one summary line per run", () => {
  const p = plan(state());
  const line = summaryLine(p, { now_iso: "2026-11-24T02:00:00.000Z" });
  assert.equal(line,
    "Data hygiene 2026-11-24T02:00:00.000Z: 7 contacts, 4 companies checked; 3 titles mapped, 3 countries fixed (1 unknown: Europe); " +
    "1 duplicate domain (1 merged, 0 report only); 1 recycled to sdr; missing: lead_score 1, first_touch_source 1, jobtitle 1, company.account_queue 1, recycle_date 1.");
  assert.equal(line.includes("\n"), false);
});

test("hygiene.js copies of the other modules' settings agree with them", () => {
  assert.deepEqual(HYGIENE.lifecycleOrder, CONFIG.lifecycleOrder);
  assert.equal(HYGIENE.sdrDueHours, CONFIG.slaHours.sdr);
  assert.deepEqual(HYGIENE.repQueues, DECISION.repQueues);
  assert.deepEqual(HYGIENE.aeQueues, CONFIG.aeQueues);
  assert.deepEqual(HYGIENE.freeMailDomains, CONFIG.freeMailDomains);
  // the reasons that send a lead to nurture are the ones that set a recycle date
  const nurture = Object.entries(DECISION.reasons).filter(([, o]) => o.queue === "nurture").map(([r]) => r);
  assert.deepEqual(HYGIENE.recycleReasons, nurture);
  assert.ok(nurture.every((r) => DECISION.reasons[r].recycleDays > 0));
});

test("the setup workflow creates the hygiene fields; fields.md documents every custom field it creates", () => {
  const js = JSON.parse(fs.readFileSync(path.join(__dirname, "setup-workflow.json"), "utf8")).nodes.find((n) => n.name === "Property definitions").parameters.jsCode;
  const defs = JSON.parse(js.slice("return ".length, js.lastIndexOf(".map(")));
  const opts = (name) => defs.find((d) => d.def.name === name)?.def.options?.map((o) => o.value);
  assert.deepEqual(opts("title_seniority"), HYGIENE.seniorities, "run python3 deploy.py");
  assert.deepEqual(opts("title_function"), HYGIENE.functions);
  assert.ok(defs.some((d) => d.def.name === "recycled_at" && d.def.type === "datetime"));
  const doc = fs.readFileSync(path.join(__dirname, "fields.md"), "utf8");
  for (const d of defs) assert.ok(doc.includes(`\`${d.def.name}\``), `fields.md is missing ${d.def.name}`);
});

test("the n8n Plan node holds the same hygiene.js + hygiene_glue.js as this folder; the workflow keeps its nightly trigger", () => {
  const wf = path.join(__dirname, "hygiene-workflow.json");
  assert.ok(fs.existsSync(wf), "run python3 deploy.py");
  const nodes = JSON.parse(fs.readFileSync(wf, "utf8")).nodes;
  const pure = fs.readFileSync(path.join(__dirname, "hygiene.js"), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
  const glue = fs.readFileSync(path.join(__dirname, "hygiene_glue.js"), "utf8").replace(/\r\n/g, "\n");
  // git on the Windows drive may check files out with CRLF; deploy.py reads them as LF
  assert.equal(nodes.find((n) => n.name === "Plan").parameters.jsCode, pure + "\n" + glue, "live workflow is out of date: run python3 deploy.py");
  assert.ok(nodes.find((n) => n.name === "Run settings").parameters.jsCode.startsWith(pure + "\n"), "Run settings is out of date: run python3 deploy.py");
  assert.ok(nodes.some((n) => n.type === "n8n-nodes-base.scheduleTrigger"), "nightly schedule node");
});
