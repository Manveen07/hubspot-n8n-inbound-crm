// Rep accept / reject (feature 6): pure functions, no I/O.
// deploy.py pastes this file (plus decision_glue.js) into the rep decision workflow's "Decide" Code node, so the tests here test what runs in n8n.
// Rules in plain words: RULES.md, "Rep decisions".

const DECISION = {
  // queues where a person owns the lead (the routing workflow opens a first-touch task for each); same as route.js CONFIG.slaHours keys
  repQueues: ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr", "partnerships"],
  // reject reason -> where the lead goes. queue null = it stays where it is (duplicate: only the note changes)
  reasons: {
    not_the_buyer: { queue: "sdr", leadStatus: "OPEN", recycleDays: null, closeDeal: true },
    no_budget: { queue: "nurture", leadStatus: "BAD_TIMING", recycleDays: 180, closeDeal: true },
    bad_timing: { queue: "nurture", leadStatus: "BAD_TIMING", recycleDays: 90, closeDeal: true },
    too_small: { queue: "nurture", leadStatus: "BAD_TIMING", recycleDays: 180, closeDeal: true },
    duplicate: { queue: null, leadStatus: null, recycleDays: null, closeDeal: false },
    spam_or_competitor: { queue: "disqualified", leadStatus: "UNQUALIFIED", recycleDays: null, closeDeal: true },
  },
  acceptStatus: "IN_PROGRESS",
  acceptLifecycle: "salesqualifiedlead",
  // same as route.js CONFIG.lifecycleOrder and CONFIG.slaHours.sdr (a test checks they agree)
  lifecycleOrder: ["subscriber", "lead", "marketingqualifiedlead", "salesqualifiedlead", "opportunity", "customer", "evangelist", "other"],
  sdrDueHours: 24,
  closedStages: ["closedwon", "closedlost"],
  noteMax: 1000,
};

function str(v) {
  return typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
}

function blank(v) {
  return v === null || v === undefined || v === "";
}

// body: { email | contact_id, decision: accept | reject, reason (required on reject), note, dry_run }
function validate(body = {}) {
  const errors = [];
  const email = str(body.email).toLowerCase();
  const contactId = str(body.contact_id);
  const decision = str(body.decision).toLowerCase();
  const reason = str(body.reason).toLowerCase();
  const codes = Object.keys(DECISION.reasons).join(", ");
  if (contactId && !/^\d+$/.test(contactId)) errors.push("contact_id must be a HubSpot id (digits)");
  else if (!contactId && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.push("email or contact_id required");
  if (!["accept", "reject"].includes(decision)) errors.push("decision must be accept or reject");
  else if (decision === "reject" && !reason) errors.push(`reason required on reject: one of ${codes}`);
  else if (decision === "reject" && !DECISION.reasons[reason]) errors.push(`unknown reason "${reason}": one of ${codes}`);
  return {
    ok: errors.length === 0,
    errors,
    email,
    contact_id: contactId || null,
    decision,
    reason: decision === "reject" ? reason : null,
    note: str(body.note).slice(0, DECISION.noteMax),
    dry_run: body.dry_run === true,
  };
}

function outcome(reason) {
  return { ...DECISION.reasons[reason] };
}

// a date property: HubSpot stores it as a day (midnight UTC)
function recycleDate(now, days) {
  return new Date(now + days * 86400e3).toISOString().slice(0, 10);
}

function forward(current, proposed) {
  const o = DECISION.lifecycleOrder;
  // HubSpot refuses backward lifecycle moves; send the stage only when it moves the contact forward
  return !current || o.indexOf(proposed) > o.indexOf(current) ? proposed : null;
}

function prop(x, k) {
  return x?.properties?.[k] ?? "";
}

// the routing workflow's first-touch task for one queue, still open
function openFirstTouch(tasks, queue) {
  return tasks.filter((t) => String(prop(t, "hs_task_subject")).startsWith(`[${queue}] First touch: `) && prop(t, "hs_task_status") !== "COMPLETED");
}

function result(status, message, extra = {}) {
  return { status, changed: false, message, decision: null, reason: null, from: null, to: null, contact_update: null, deal_updates: [], task_updates: [], new_task: null, ...extra };
}

// input: validate() output; contact/deals/tasks: fresh HubSpot reads by id ({ id, properties }); contact null when not found
function plan({ input, contact, deals = [], tasks = [], now }) {
  if (!contact) return result(404, "no contact with that email or id");
  const p = contact.properties || {};
  const { decision, reason, note } = input;
  // "already recorded" = same decision AND the contact is still where that decision left it. A lead the hygiene job recycled
  // (nurture -> sdr) or a buying signal lifted (nurture -> an AE) keeps the old rep_decision as history, so without the queue
  // check a new reject for the same reason would be swallowed (feature 8, gap (a) from feature 7).
  const leftIn = decision === "accept" ? p.decision_queue : DECISION.reasons[reason]?.queue || p.decision_queue;
  const same = p.rep_decision === decision && (decision === "accept" || p.rejection_reason === reason) && !blank(p.routed_to) && p.routed_to === leftIn;
  if (same) {
    const at = decision === "accept" ? p.accepted_at : p.rejected_at;
    return result(200, `already recorded: ${decision}${reason ? ` (${reason})` : ""} at ${at || "unknown time"}; nothing changed`, { decision, reason, from: p.decision_queue || null, to: p.routed_to || null });
  }
  const from = p.routed_to;
  if (blank(from)) return result(409, "contact was never routed (no routed_to): nothing to accept or reject");
  if (!DECISION.repQueues.includes(from)) return result(409, `contact is routed to ${from}, not to a rep: nothing to accept or reject`);

  const at = new Date(now).toISOString();
  const props = {};
  let to = from;
  let o = null;
  if (decision === "accept") {
    Object.assign(props, { rep_decision: "accept", accepted_at: at, decision_queue: from, decision_note: note, hs_lead_status: DECISION.acceptStatus });
    const stage = forward(p.lifecyclestage, DECISION.acceptLifecycle);
    if (stage) props.lifecyclestage = stage;
    if (!blank(p.recycle_date)) props.recycle_date = "";
  } else {
    o = outcome(reason);
    to = o.queue || from;
    Object.assign(props, { rep_decision: "reject", rejected_at: at, rejection_reason: reason, decision_queue: from, decision_note: note });
    if (to !== from) props.routed_to = to;
    if (o.leadStatus) props.hs_lead_status = o.leadStatus;
    if (o.recycleDays) props.recycle_date = recycleDate(now, o.recycleDays);
    else if (o.queue && !blank(p.recycle_date)) props.recycle_date = "";
  }

  // the rep has handled the lead, so the first-touch task of the queue that decided is done (the watchdog then records speed to lead).
  // Only exception: the SDR says "not the buyer" and keeps the lead, so the SDR keeps the task to find the buyer.
  const line = `Rep decision: ${decision}${reason ? ` (${reason})` : ""} (${at}).`;
  const keepsTask = o !== null && o.queue === from;
  const task_updates = keepsTask
    ? []
    : openFirstTouch(tasks, from).map((t) => {
        const body = String(prop(t, "hs_task_body"));
        return { id: String(t.id), properties: { hs_task_status: "COMPLETED", hs_task_body: body ? `${body}\n${line}` : line } };
      });

  const deal_updates = o?.closeDeal
    ? deals
        .filter((d) => !DECISION.closedStages.includes(prop(d, "dealstage")))
        .map((d) => ({ id: String(d.id), properties: { dealstage: "closedlost", closed_lost_reason: note ? `${reason}: ${note}` : reason, closedate: at } }))
    : [];

  // back to the SDR: open an SDR first-touch task (the watchdog watches it), unless one is already open
  let new_task = null;
  if (to === "sdr" && from !== "sdr" && openFirstTouch(tasks, "sdr").length === 0) {
    const name = [p.firstname, p.lastname].filter((x) => !blank(x)).join(" ") || p.email || `contact ${contact.id}`;
    new_task = {
      hs_timestamp: new Date(now + DECISION.sdrDueHours * 3600e3).toISOString(),
      hs_task_subject: `[sdr] First touch: ${name}${blank(p.company) ? "" : `, ${p.company}`}`,
      hs_task_body: [`Rejected by ${from}: ${reason} (${at}).`, note ? `Rep's note: "${note}"` : "No note from the rep.", "Find the buyer at this company."].join("\n"),
      hs_task_status: "NOT_STARTED",
      hs_task_priority: "MEDIUM",
      hs_task_type: "TODO",
    };
    // one HubSpot user on the free portal: the SDR task gets the same owner the routing workflow gave the contact
    if (!blank(p.hubspot_owner_id)) new_task.hubspot_owner_id = String(p.hubspot_owner_id);
  }

  return {
    status: 200,
    changed: true,
    message: `${decision}${reason ? ` (${reason})` : ""}: ${from} -> ${to}`,
    decision,
    reason,
    from,
    to,
    contact_update: { id: String(contact.id), properties: props },
    deal_updates,
    task_updates,
    new_task,
  };
}

if (typeof module !== "undefined") module.exports = { DECISION, validate, outcome, recycleDate, plan };
