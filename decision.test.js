// Run: node --test   (from this folder)
// Feature 6: a rep accepts or rejects a routed lead (MQL -> SQL handoff). RULES.md, "Rep decisions".
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DECISION, validate, outcome, recycleDate, plan } = require("./decision.js");
const { CONFIG } = require("./route.js");
const { SLA } = require("./sla.js");

const NOW = Date.UTC(2026, 10, 23, 18, 0, 0); // 23 Nov 2026 18:00 UTC
const ISO = new Date(NOW).toISOString();

function contact(queue, extra = {}) {
  return {
    id: "101",
    properties: {
      email: "maya@northwind-freight.example.com",
      firstname: "Maya",
      lastname: "Fischer",
      company: "Northwind Freight",
      routed_to: queue,
      hs_lead_status: "NEW",
      lifecyclestage: "marketingqualifiedlead",
      ...extra,
    },
  };
}
const deal = (id, stage = "appointmentscheduled") => ({ id, properties: { dealname: "Northwind Freight: inbound (midmarket)", dealstage: stage } });
const task = (id, subject, status = "NOT_STARTED", body = "Score 80.") => ({ id, properties: { hs_task_subject: subject, hs_task_status: status, hs_task_body: body } });
const ft = (queue) => `[${queue}] First touch: Maya Fischer, Northwind Freight`;
const input = (decision, reason, note = "") => validate({ email: "maya@northwind-freight.example.com", decision, reason, note });

// what HubSpot holds after the plan's writes, so a second plan can be run on it
function apply(state, p) {
  const c = { ...state.contact, properties: { ...state.contact.properties, ...(p.contact_update?.properties || {}) } };
  const upd = (list, updates) => list.map((x) => {
    const u = (updates || []).find((y) => y.id === x.id);
    return u ? { ...x, properties: { ...x.properties, ...u.properties } } : x;
  });
  const tasks = upd(state.tasks, p.task_updates);
  if (p.new_task) tasks.push({ id: `new${tasks.length}`, properties: { ...p.new_task } });
  return { contact: c, deals: upd(state.deals, p.deal_updates), tasks };
}

test("validate: reject needs a known reason; anything else is a 400 before HubSpot is read", () => {
  assert.deepEqual(input("reject", "").errors, [`reason required on reject: one of ${Object.keys(DECISION.reasons).join(", ")}`]);
  assert.equal(input("reject", "").ok, false);
  assert.match(input("reject", "too_expensive").errors[0], /^unknown reason "too_expensive": one of not_the_buyer, /);
  assert.equal(input("maybe", "").errors[0], "decision must be accept or reject");
  assert.equal(validate({ decision: "accept" }).errors[0], "email or contact_id required");
  assert.equal(validate({ contact_id: "12; drop", decision: "accept" }).errors[0], "contact_id must be a HubSpot id (digits)");
  const ok = validate({ email: " Maya@Northwind-Freight.Example.COM ", decision: " Reject ", reason: "BAD_TIMING", note: "  back in Q2  " });
  assert.deepEqual(ok, { ok: true, errors: [], email: "maya@northwind-freight.example.com", contact_id: null, decision: "reject", reason: "bad_timing", note: "back in Q2", dry_run: false });
  assert.equal(validate({ contact_id: 4521, decision: "accept", reason: "no_budget" }).reason, null, "a reason on accept is ignored");
  assert.equal(validate({ contact_id: "4521", decision: "accept" }).contact_id, "4521");
  assert.equal(validate({ email: "a@b.example.com", decision: "accept", note: "x".repeat(5000) }).note.length, DECISION.noteMax);
  assert.equal(validate({ email: "a@b.example.com", decision: "accept", dry_run: "yes" }).dry_run, false, "dry run only on true");
});

test("each reject reason maps to one outcome", () => {
  const got = Object.fromEntries(Object.keys(DECISION.reasons).map((r) => [r, outcome(r)]));
  assert.deepEqual(got, {
    not_the_buyer: { queue: "sdr", leadStatus: "OPEN", recycleDays: null, closeDeal: true },
    no_budget: { queue: "nurture", leadStatus: "BAD_TIMING", recycleDays: 180, closeDeal: true },
    bad_timing: { queue: "nurture", leadStatus: "BAD_TIMING", recycleDays: 90, closeDeal: true },
    too_small: { queue: "nurture", leadStatus: "BAD_TIMING", recycleDays: 180, closeDeal: true },
    duplicate: { queue: null, leadStatus: null, recycleDays: null, closeDeal: false },
    spam_or_competitor: { queue: "disqualified", leadStatus: "UNQUALIFIED", recycleDays: null, closeDeal: true },
  });
});

test("recycle date = decision day + 90 or 180 days, as a date", () => {
  assert.equal(recycleDate(NOW, 90), "2027-02-21");
  assert.equal(recycleDate(NOW, 180), "2027-05-22");
  assert.equal(recycleDate(Date.UTC(2026, 11, 31, 23, 59), 90), "2027-03-31");
});

test("accept: IN_PROGRESS, lifecycle forward to SQL, accepted_at, first-touch task of this queue completed", () => {
  const tasks = [task("t1", ft("smb_ae")), task("t2", "Call Bob back"), task("t3", ft("sdr"), "COMPLETED")];
  const p = plan({ input: input("accept", "", "booked a call"), contact: contact("smb_ae"), deals: [deal("d1")], tasks, now: NOW });
  assert.equal(p.status, 200);
  assert.equal(p.changed, true);
  assert.deepEqual(p.contact_update, {
    id: "101",
    properties: { rep_decision: "accept", accepted_at: ISO, decision_queue: "smb_ae", decision_note: "booked a call", hs_lead_status: "IN_PROGRESS", lifecyclestage: "salesqualifiedlead" },
  });
  assert.deepEqual(p.task_updates.map((t) => t.id), ["t1"], "only the open first-touch task of the queue that decided");
  assert.equal(p.task_updates[0].properties.hs_task_status, "COMPLETED");
  assert.match(p.task_updates[0].properties.hs_task_body, /^Score 80\.\nRep decision: accept \(2026-11-23T18:00:00\.000Z\)\.$/);
  assert.deepEqual(p.deal_updates, [], "accept leaves the deal open");
  assert.equal(p.new_task, null);
});

test("accept never moves lifecycle backward", () => {
  const p = plan({ input: input("accept"), contact: contact("enterprise_ae", { lifecyclestage: "opportunity" }), deals: [], tasks: [], now: NOW });
  assert.equal("lifecyclestage" in p.contact_update.properties, false);
  const fromLead = plan({ input: input("accept"), contact: contact("sdr", { lifecyclestage: "lead" }), deals: [], tasks: [], now: NOW });
  assert.equal(fromLead.contact_update.properties.lifecyclestage, "salesqualifiedlead");
});

test("reject not_the_buyer from an AE queue: back to sdr with a new SDR task, AE task done, open deal closed lost", () => {
  const deals = [deal("d1"), deal("d0", "closedwon")];
  const tasks = [task("t1", ft("midmarket_ae"))];
  const p = plan({ input: input("reject", "not_the_buyer", "she is in ops, the buyer is the CRO"), contact: contact("midmarket_ae"), deals, tasks, now: NOW });
  assert.equal(p.to, "sdr");
  assert.deepEqual(p.contact_update.properties, {
    rep_decision: "reject", rejected_at: ISO, rejection_reason: "not_the_buyer", decision_queue: "midmarket_ae",
    decision_note: "she is in ops, the buyer is the CRO", routed_to: "sdr", hs_lead_status: "OPEN",
  });
  assert.deepEqual(p.deal_updates, [{ id: "d1", properties: { dealstage: "closedlost", closed_lost_reason: "not_the_buyer: she is in ops, the buyer is the CRO", closedate: ISO } }], "the won deal is never touched");
  assert.deepEqual(p.task_updates.map((t) => t.id), ["t1"]);
  assert.match(p.new_task.hs_task_subject, SLA.firstTouchSubject, "the watchdog watches the new SDR task");
  assert.equal(p.new_task.hs_task_subject, "[sdr] First touch: Maya Fischer, Northwind Freight");
  assert.equal(p.new_task.hs_timestamp, new Date(NOW + 24 * 3600e3).toISOString());
  assert.equal(p.new_task.hs_task_status, "NOT_STARTED");
  assert.match(p.new_task.hs_task_body, /Rejected by midmarket_ae: not_the_buyer/);
});

test("reject not_the_buyer by the SDR: stays with sdr, the SDR keeps the open task, no second task", () => {
  const p = plan({ input: input("reject", "not_the_buyer"), contact: contact("sdr", { lifecyclestage: "lead" }), deals: [], tasks: [task("t1", ft("sdr"))], now: NOW });
  assert.equal(p.to, "sdr");
  assert.equal("routed_to" in p.contact_update.properties, false);
  assert.deepEqual(p.task_updates, []);
  assert.equal(p.new_task, null);
});

test("reject bad_timing / no_budget / too_small: nurture, BAD_TIMING, recycle date, task done, deal closed lost", () => {
  for (const [reason, date] of [["bad_timing", "2027-02-21"], ["no_budget", "2027-05-22"], ["too_small", "2027-05-22"]]) {
    const p = plan({ input: input("reject", reason), contact: contact("smb_ae"), deals: [deal("d1")], tasks: [task("t1", ft("smb_ae"))], now: NOW });
    assert.equal(p.contact_update.properties.routed_to, "nurture", reason);
    assert.equal(p.contact_update.properties.hs_lead_status, "BAD_TIMING", reason);
    assert.equal(p.contact_update.properties.recycle_date, date, reason);
    assert.equal(p.contact_update.properties.decision_note, "", reason);
    assert.equal(p.deal_updates[0].properties.closed_lost_reason, reason);
    assert.deepEqual(p.task_updates.map((t) => t.id), ["t1"], reason);
    assert.equal(p.new_task, null, reason);
  }
});

test("reject spam_or_competitor: disqualified, UNQUALIFIED, deal closed lost, no recycle date", () => {
  const p = plan({ input: input("reject", "spam_or_competitor"), contact: contact("enterprise_ae"), deals: [deal("d1")], tasks: [task("t1", ft("enterprise_ae"))], now: NOW });
  assert.equal(p.contact_update.properties.routed_to, "disqualified");
  assert.equal(p.contact_update.properties.hs_lead_status, "UNQUALIFIED");
  assert.equal("recycle_date" in p.contact_update.properties, false);
  assert.equal(p.deal_updates.length, 1);
});

test("reject duplicate: only the decision fields and the note; queue, status, lifecycle and deal untouched", () => {
  const p = plan({ input: input("reject", "duplicate", "same person as L03"), contact: contact("enterprise_ae"), deals: [deal("d1")], tasks: [task("t1", ft("enterprise_ae"))], now: NOW });
  assert.deepEqual(p.contact_update.properties, { rep_decision: "reject", rejected_at: ISO, rejection_reason: "duplicate", decision_queue: "enterprise_ae", decision_note: "same person as L03" });
  assert.deepEqual(p.deal_updates, []);
  assert.deepEqual(p.task_updates.map((t) => t.id), ["t1"], "the duplicate needs no first touch, so the watchdog must not escalate it");
});

test("a later decision clears a stale recycle date; lifecycle still never moves back", () => {
  const p = plan({ input: input("reject", "spam_or_competitor"), contact: contact("sdr", { recycle_date: "2027-01-01", lifecyclestage: "salesqualifiedlead" }), deals: [], tasks: [], now: NOW });
  assert.equal(p.contact_update.properties.recycle_date, "");
  assert.equal("lifecyclestage" in p.contact_update.properties, false);
});

test("idempotent: the same decision sent twice changes nothing the second time", () => {
  const cases = [["accept", ""], ["reject", "not_the_buyer"], ["reject", "bad_timing"], ["reject", "duplicate"], ["reject", "spam_or_competitor"]];
  for (const [d, r] of cases) {
    let state = { contact: contact("midmarket_ae"), deals: [deal("d1")], tasks: [task("t1", ft("midmarket_ae"))] };
    const first = plan({ input: input(d, r), ...state, now: NOW });
    assert.equal(first.changed, true, `${d} ${r}`);
    state = apply(state, first);
    const again = plan({ input: input(d, r), ...state, now: NOW + 3600e3 });
    assert.equal(again.status, 200, `${d} ${r}`);
    assert.equal(again.changed, false, `${d} ${r}`);
    assert.equal(again.contact_update, null, `${d} ${r}`);
    assert.deepEqual([again.deal_updates, again.task_updates, again.new_task], [[], [], null], `${d} ${r}`);
    assert.match(again.message, /already recorded/);
  }
});

test("a retry after a half-finished run makes no second SDR task and leaves the new one open", () => {
  // the deal and task writes landed, the contact write did not: HubSpot still says midmarket_ae, no decision
  let state = { contact: contact("midmarket_ae"), deals: [deal("d1")], tasks: [task("t1", ft("midmarket_ae"))] };
  const first = plan({ input: input("reject", "not_the_buyer"), ...state, now: NOW });
  state = apply(state, { ...first, contact_update: null });
  const retry = plan({ input: input("reject", "not_the_buyer"), ...state, now: NOW + 60e3 });
  assert.equal(retry.changed, true, "the decision itself is still to be written");
  assert.deepEqual([retry.deal_updates, retry.task_updates, retry.new_task], [[], [], null]);
  assert.equal(retry.contact_update.properties.routed_to, "sdr");
});

test("a different decision after the first one is a new decision", () => {
  let state = { contact: contact("midmarket_ae"), deals: [deal("d1")], tasks: [task("t1", ft("midmarket_ae"))] };
  state = apply(state, plan({ input: input("accept"), ...state, now: NOW }));
  const later = plan({ input: input("reject", "no_budget", "after discovery"), ...state, now: NOW + 86400e3 });
  assert.equal(later.changed, true);
  assert.equal(later.contact_update.properties.routed_to, "nurture");
  assert.equal("lifecyclestage" in later.contact_update.properties, false, "an SQL stays an SQL; the reject is in rep_decision and the queue");
  assert.equal(later.deal_updates.length, 1);
  // the AE rejects not_the_buyer, then the SDR accepts: allowed, sdr is a rep queue
  let s2 = { contact: contact("midmarket_ae"), deals: [], tasks: [task("t1", ft("midmarket_ae"))] };
  s2 = apply(s2, plan({ input: input("reject", "not_the_buyer"), ...s2, now: NOW }));
  const sdrAccept = plan({ input: input("accept"), ...s2, now: NOW + 3600e3 });
  assert.equal(sdrAccept.contact_update.properties.decision_queue, "sdr");
  assert.deepEqual(sdrAccept.task_updates.map((t) => t.id), ["new1"], "the SDR's task is completed, the AE's was already");
});

// feature 8, gap (a) from feature 7: a lead that the hygiene job recycled, or a buying signal lifted, still carries the old
// rep_decision. "Already recorded" now also needs the contact to be where that decision left it.
test("a recycled or lifted lead rejected again for the same reason is a new decision, not 'already recorded'", () => {
  // too_small from smb_ae -> nurture; the hygiene job later recycles it to sdr (rep_decision stays as history)
  const recycled = contact("sdr", { rep_decision: "reject", rejection_reason: "too_small", decision_queue: "smb_ae", rejected_at: "2026-05-01T10:00:00.000Z", recycle_date: "" });
  const sdrTask = task("t9", ft("sdr"));
  const again = plan({ input: input("reject", "too_small", "still too small"), contact: recycled, deals: [], tasks: [sdrTask], now: NOW });
  assert.equal(again.changed, true);
  assert.deepEqual([again.from, again.to], ["sdr", "nurture"]);
  assert.equal(again.contact_update.properties.recycle_date, "2027-05-22");
  assert.equal(again.contact_update.properties.decision_queue, "sdr");
  assert.deepEqual(again.task_updates.map((t) => t.id), ["t9"], "the recycle task is completed by the new reject");
  // bad_timing from smb_ae -> nurture; a buying signal lifts it back to smb_ae with a new deal; the AE says bad_timing again
  const lifted = contact("smb_ae", { rep_decision: "reject", rejection_reason: "bad_timing", decision_queue: "smb_ae", recycle_date: "2027-02-21" });
  const re = plan({ input: input("reject", "bad_timing"), contact: lifted, deals: [deal("d1", "closedlost"), deal("d2")], tasks: [task("t2", ft("smb_ae"))], now: NOW });
  assert.equal(re.changed, true);
  assert.deepEqual([re.from, re.to], ["smb_ae", "nurture"]);
  assert.deepEqual(re.deal_updates.map((d) => d.id), ["d2"], "only the new open deal is closed lost");
  // the resend of that second reject is 'already recorded' again: the contact is back where the decision left it
  const after = { ...lifted, properties: { ...lifted.properties, ...re.contact_update.properties } };
  assert.match(plan({ input: input("reject", "bad_timing"), contact: after, deals: [], tasks: [], now: NOW + 60e3 }).message, /already recorded/);
  // an accept only counts as recorded while the lead is still in the queue that accepted it
  const moved = contact("sdr", { rep_decision: "accept", decision_queue: "midmarket_ae" });
  assert.equal(plan({ input: input("accept"), contact: moved, deals: [], tasks: [], now: NOW }).changed, true);
});

test("a decision on a contact that is missing, never routed, or not with a rep is a 4xx and writes nothing", () => {
  const none = plan({ input: input("accept"), contact: null, deals: [], tasks: [], now: NOW });
  assert.equal(none.status, 404);
  assert.equal(none.message, "no contact with that email or id");
  const never = plan({ input: input("accept"), contact: contact(""), deals: [], tasks: [], now: NOW });
  assert.equal(never.status, 409);
  assert.equal(never.message, "contact was never routed (no routed_to): nothing to accept or reject");
  for (const q of ["nurture", "disqualified"]) {
    const p = plan({ input: input("reject", "bad_timing"), contact: contact(q), deals: [], tasks: [], now: NOW });
    assert.equal(p.status, 409, q);
    assert.equal(p.message, `contact is routed to ${q}, not to a rep: nothing to accept or reject`);
    assert.deepEqual([p.contact_update, p.deal_updates, p.task_updates, p.new_task], [null, [], [], null], q);
  }
});

test("decision.js copies of route.js settings agree with route.js", () => {
  assert.deepEqual(DECISION.lifecycleOrder, CONFIG.lifecycleOrder);
  assert.equal(DECISION.sdrDueHours, CONFIG.slaHours.sdr);
  assert.deepEqual(DECISION.repQueues, Object.keys(CONFIG.slaHours));
  for (const r of Object.values(DECISION.reasons)) if (r.queue) assert.ok(["sdr", "nurture", "disqualified"].includes(r.queue));
});

test("the setup workflow creates rejection_reason with exactly the reasons decision.js knows", () => {
  const wf = path.join(__dirname, "setup-workflow.json");
  const js = JSON.parse(fs.readFileSync(wf, "utf8")).nodes.find((n) => n.name === "Property definitions").parameters.jsCode;
  const defs = JSON.parse(js.slice("return ".length, js.lastIndexOf(".map(")));
  const rr = defs.find((d) => d.def.name === "rejection_reason");
  assert.ok(rr, "run python3 deploy.py");
  assert.deepEqual(rr.def.options.map((o) => o.value), Object.keys(DECISION.reasons));
  for (const name of ["rep_decision", "accepted_at", "rejected_at", "recycle_date", "decision_queue", "decision_note"])
    assert.ok(defs.some((d) => d.objectType === "contacts" && d.def.name === name), name);
});

test("the n8n Decide node holds the same decision.js + decision_glue.js as this folder", () => {
  const wf = path.join(__dirname, "decision-workflow.json");
  assert.ok(fs.existsSync(wf), "run python3 deploy.py");
  const nodes = JSON.parse(fs.readFileSync(wf, "utf8")).nodes;
  const pure = fs.readFileSync(path.join(__dirname, "decision.js"), "utf8").replace(/\r\n/g, "\n").split("\nif (typeof module")[0];
  const glue = fs.readFileSync(path.join(__dirname, "decision_glue.js"), "utf8").replace(/\r\n/g, "\n");
  // git on the Windows drive may check files out with CRLF; deploy.py reads them as LF
  assert.equal(nodes.find((n) => n.name === "Decide").parameters.jsCode, pure + "\n" + glue, "live workflow is out of date: run python3 deploy.py");
  assert.ok(nodes.find((n) => n.name === "Check decision").parameters.jsCode.startsWith(pure + "\n"), "Check decision is out of date: run python3 deploy.py");
  assert.equal(nodes.some((n) => n.type === "n8n-nodes-base.scheduleTrigger"), false, "the decision workflow is active, so it must have no schedule");
});
