// Outbound reply hand-off: pure functions, no I/O.
// deploy.py pastes this file (plus its glue) into the hand-off workflow's Code nodes, so the tests here test what runs in n8n.
// Design: docs/specs/2026-12-01-outbound-reply-handoff-design.md

const HANDOFF = {
  source: "agency", // handoff_source on every contact the agency hands over
  labels: ["positive", "info_request", "wrong_person", "neutral", "negative", "unsubscribe", "out_of_office"],
  handoffLabels: ["positive", "info_request", "neutral"], // a rep task + thread note
  noteOnlyLabels: ["negative", "unsubscribe"], // a thread note, no task
  // the 4 queues a hand-off goes to, in deploy.py QUEUES order
  repQueues: ["enterprise_ae", "midmarket_ae", "smb_ae", "sdr"],
  aeQueues: ["enterprise_ae", "midmarket_ae", "smb_ae"], // copy of route.js CONFIG.aeQueues (a test checks)
  managerQueue: "sales_manager",
  agencyQueue: "agency",
  // same thresholds as route.js segment() (a test checks)
  sizeBands: [
    { min: 1000, queue: "enterprise_ae" },
    { min: 100, queue: "midmarket_ae" },
    { min: 1, queue: "smb_ae" },
  ],
  unknownSizeQueue: "sdr",
  answerHours: { positive: 4, info_request: 4, neutral: 24 }, // task due = received_at + hours
  priority: { positive: "MEDIUM", info_request: "MEDIUM", neutral: "LOW" },
  escalatedPriority: "HIGH", // HIGH on a hand-off task means "late"
  managerDueHours: 4,
  referralDueHours: 48,
  // outcome code -> whether a reason is required
  outcomes: {
    worked: { reason: false },
    meeting_booked: { reason: false },
    not_a_fit: { reason: true },
    wrong_person: { reason: true },
    already_in_pipeline: { reason: true },
    no_response_from_prospect: { reason: true },
  },
  // never "[queue] First touch: " (that prefix belongs to the inbound watchdog, decision, hygiene and funnel)
  subjects: {
    handoff: /^\[(enterprise_ae|midmarket_ae|smb_ae|sdr)\] Hand-off: /,
    manager: /^\[sales_manager\] Escalated hand-off: /,
    referral: /^\[agency\] Referral: /,
  },
  // written into the rep task body; the next run reads it back, so a task is escalated or measured only once
  escalatedMarker: "Hand-off late: escalated",
  measuredMarker: "First answer:",
  freeMailDomains: ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "proton.me", "aol.com"], // copy of route.js CONFIG.freeMailDomains (a test checks)
  // demo records only: this test portal also holds real companies and contacts
  demoDomain: /(^|\.)example\.com$/,
  demoFreeMail: /^not\.a\.real\.lead\.[a-z0-9]+@gmail\.com$/,
  textMax: 5000, // characters kept of reply_text and of each thread email
  threadMax: 20, // thread emails kept (the newest)
  noteMax: 60000, // characters in one thread note
  logMax: 200, // agency_reply_log lines kept
  reasonMax: 500, // outcome reason characters
  futureSkewMin: 5, // a received_at up to this many minutes ahead is clock skew, not the future
  earliestReceived: Date.UTC(2020, 0, 1), // a received_at before this is refused
  // the funnel report's outbound section: the stored labels it counts, and the one it cannot (answered at the door, never stored)
  reportLabels: ["positive", "info_request", "neutral", "wrong_person", "negative", "unsubscribe"],
  notStored: ["out_of_office"],
  reportReadMax: 100, // agency contacts and tasks one report run reads (one search page, one batch read); more = truncated
};

// HubSpot and the agency send dates as ISO strings or as epoch milliseconds in a string (same as sla.js toMs)
function handoffToMs(v) {
  if (v === "" || v === null || v === undefined) return NaN;
  // only all digits or an ISO date-time: "-5", "1.5" or "Dec 1" would otherwise become a date years away
  const s = String(v).trim();
  return /^\d+$/.test(s) ? Number(s) : /^\d{4}-\d{2}-\d{2}T/.test(s) ? Date.parse(s) : NaN;
}

// the one demo test: the domain is on example.com, or the whole email is a made-up personal address
function isDemoReplyEmail(email) {
  const m = /^[^@\s]+@([^@\s]+)$/.exec(String(email ?? "").trim().toLowerCase());
  if (!m) return false;
  return HANDOFF.demoDomain.test(m[1]) || HANDOFF.demoFreeMail.test(m[0]);
}

function text(v) {
  return v === null || v === undefined ? "" : String(v).trim();
}

// a whole number above 0, as a number or an all-digit string; anything else is null
function wholeSize(v) {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    return n > 0 ? n : null;
  }
  return null;
}

function cleanDomain(v) {
  return text(v).toLowerCase().replace(/^www\./, "");
}

// the check at the door: every reason a body is refused, plus the cleaned reply
function validateReply(body = {}, now = Date.now()) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];

  // a string or a number only: an object would be stored as "[object Object]"
  const reply_id = ["string", "number"].includes(typeof b.reply_id) ? text(b.reply_id) : "";
  if (!reply_id) errors.push("reply_id required");

  const received_at = handoffToMs(b.received_at);
  // out of Date's range (an epoch like 1e20) is not a time either: toISOString would throw
  const badTime = !Number.isFinite(received_at) || Number.isNaN(new Date(received_at).getTime());
  if (badTime) errors.push("received_at missing or not a time");
  else if (received_at > now + HANDOFF.futureSkewMin * 60000) errors.push("received_at is in the future");
  // epoch seconds read as milliseconds land in 1970 and would be handed over decades overdue
  else if (received_at < HANDOFF.earliestReceived) errors.push("received_at is too old to be a reply time (epoch seconds? send ISO or milliseconds)");

  const campaign = text(b.campaign);
  if (!campaign) errors.push("campaign required");

  const label = typeof b.label === "string" ? b.label.trim() : "";
  if (!HANDOFF.labels.includes(label)) errors.push(`label must be one of ${HANDOFF.labels.join(", ")}`);

  const email = text(b.email).toLowerCase();
  const emailOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
  const emailDomain = emailOk ? email.split("@")[1] : "";
  const emailDemo = emailOk && isDemoReplyEmail(email);
  if (!emailOk) errors.push("email missing or malformed");
  else if (!emailDemo) errors.push("demo portal: email must be on example.com");

  let company_domain = cleanDomain(b.company_domain);
  if (!company_domain) company_domain = HANDOFF.freeMailDomains.includes(emailDomain) ? "" : emailDomain;
  if (emailDemo && company_domain && !HANDOFF.demoDomain.test(company_domain)) errors.push("demo portal: company_domain must be on example.com");

  let thread = [];
  if (b.thread !== undefined && b.thread !== null) {
    if (!Array.isArray(b.thread)) errors.push("thread must be a list");
    else
      thread = b.thread.slice(-HANDOFF.threadMax).map((t) => ({
        from: text(t?.from),
        at: text(t?.at),
        text: text(t?.text).slice(0, HANDOFF.textMax),
      }));
  }

  return {
    ok: errors.length === 0,
    errors,
    dry_run: b.dry_run === true,
    reply: {
      reply_id,
      received_at,
      received_iso: badTime ? "" : new Date(received_at).toISOString(),
      campaign,
      label,
      email,
      first_name: text(b.first_name),
      last_name: text(b.last_name),
      title: text(b.title),
      company_name: text(b.company_name),
      company_domain,
      company_size: wholeSize(b.company_size),
      reply_text: text(b.reply_text).slice(0, HANDOFF.textMax),
      thread,
    },
  };
}

// who answers: the contact's rep queue, else the company's owner, else the size band, else sdr
function ownerFor({ contactQueue, accountQueue, size } = {}) {
  if (HANDOFF.repQueues.includes(contactQueue)) return { queue: contactQueue, why: "contact" };
  if (HANDOFF.repQueues.includes(accountQueue)) return { queue: accountQueue, why: "company" };
  const n = wholeSize(size);
  if (n === null) return { queue: HANDOFF.unknownSizeQueue, why: "size unknown" };
  return { queue: HANDOFF.sizeBands.find((band) => n >= band.min).queue, why: "size" };
}

// ---- what one reply writes ----

function isBlank(v) {
  return v === null || v === undefined || String(v).trim() === "";
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// reply text inside a task body or a log field stays on one line, so it can never start a line of its own
function oneLine(s) {
  return String(s ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();
}

function logField(s) {
  return oneLine(s).replace(/\|/g, "/");
}

// agency_reply_log line: reply_id|received ISO|campaign|label
function replyLogLine(reply) {
  return [reply.reply_id, reply.received_iso, reply.campaign, reply.label].map(logField).join("|");
}

function logLines(contact) {
  return String(contact?.properties?.agency_reply_log ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}

function loggedIds(contact) {
  return logLines(contact).map((l) => l.split("|")[0]);
}

// one form of a reply id for every comparison (log, note header, task line): the log's form
const canonId = logField;

function unescapeHtml(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

// the ids of every "Reply <id> (<label>, <campaign>, <received>)" header of a thread note, in canonical form.
// A header is always its own <p>...</p>, and text is escaped, so no line of a prospect's reply can be read as a header.
// The header is read from its end (label from a fixed list, received has no comma), so the id may hold any character.
const HEADER = new RegExp(`<p>Reply ([^<\\n]*) \\((?:${HANDOFF.labels.join("|")}), [^<\\n]*, [^,<\\n]*\\)</p>`, "g");
function noteReplyIds(note) {
  const body = String(note?.properties?.hs_note_body ?? "");
  return [...body.matchAll(HEADER)].map((m) => canonId(unescapeHtml(m[1])));
}

function bodyLine(body, key) {
  const m = new RegExp(`^${key}: (.*)$`, "m").exec(body);
  return m ? m[1].trim() : null;
}

// the hand-off lines of a rep or referral task body; null when "Hand-off id:" was edited away
function handoffRecord(task) {
  const body = String(task?.properties?.hs_task_body ?? "");
  const handoff_id = bodyLine(body, "Hand-off id");
  if (!handoff_id) return null;
  const outcome = bodyLine(body, "Outcome");
  return {
    handoff_id,
    campaign: bodyLine(body, "Campaign") ?? "",
    label: bodyLine(body, "Label") ?? "",
    received_at: handoffToMs(bodyLine(body, "Received") ?? ""),
    outcome: outcome ? outcome.split(" ")[0] : null,
  };
}

function knownReplyIds({ contact = null, tasks = [], notes = [] } = {}) {
  const ids = [...loggedIds(contact), ...(notes || []).flatMap(noteReplyIds), ...(tasks || []).map((t) => handoffRecord(t)?.handoff_id).filter(Boolean).map(canonId)];
  return [...new Set(ids)];
}

const para = (s) => `<p>${s}</p>`;

// one reply's block of the thread note, added after earlierBody; HTML-escaped and kept under HANDOFF.noteMax
function handoffNoteBody(reply, earlierBody = "") {
  const head = para(escapeHtml(`Reply ${oneLine(reply.reply_id)} (${reply.label}, ${oneLine(reply.campaign)}, ${reply.received_iso})`));
  const said = para(`They wrote: ${escapeHtml(reply.reply_text || "(no text)")}`);
  // a reply added to an existing note brings only itself: the note already holds the earlier emails
  const emails = (earlierBody ? [] : reply.thread || []).map((t) => para(`Earlier, from ${escapeHtml(t.from || "unknown")} at ${escapeHtml(t.at || "unknown time")}: ${escapeHtml(t.text)}`));
  const cutLine = (n) => para(`${n} of ${emails.length} earlier emails left out to keep this note under ${HANDOFF.noteMax} characters.`);
  let earlier = String(earlierBody || "");
  // older thread emails go first
  let kept = emails.slice();
  const size = () => earlier.length + head.length + said.length + kept.join("").length + (kept.length < emails.length ? cutLine(emails.length).length : 0);
  while (kept.length && size() > HANDOFF.noteMax) kept.shift();
  // still too long: the earlier replies are cut at a paragraph end, and the note says so
  if (size() > HANDOFF.noteMax) {
    const notice = para(`Earlier part of this note cut to stay under ${HANDOFF.noteMax} characters.`);
    const room = Math.max(0, HANDOFF.noteMax - (size() - earlier.length) - notice.length);
    const cut = earlier.slice(0, room);
    const end = cut.lastIndexOf("</p>");
    earlier = (end >= 0 ? cut.slice(0, end + 4) : "") + notice;
  }
  const dropped = emails.length - kept.length;
  return (earlier + head + (dropped ? cutLine(dropped) : "") + kept.join("") + said).slice(0, HANDOFF.noteMax);
}

function planReply({ reply, contact = null, company = null, tasks = [], notes = [], ownerId = null, now } = {}) {
  const r = reply;
  const cp = contact?.properties || {};
  const nothing = (status, message) => ({
    status,
    changed: false,
    message,
    queue: null,
    why: null,
    company: { action: "none" },
    contact_properties: {},
    note: { action: "none" },
    note_sets_handoff_note_id: false,
    tasks: [],
    contact_mark: {},
  });

  if (r.label === "out_of_office") return nothing("ignored", `${r.reply_id}: out_of_office, nothing written`);
  const companyDomain = cleanDomain(company?.properties?.domain);
  if (!isDemoReplyEmail(r.email) || (company && !HANDOFF.demoDomain.test(companyDomain)) || (contact && !isDemoReplyEmail(cp.email)))
    return nothing("refused", "demo portal: this reply, its contact or its company is not a demo record; nothing written");
  const replyId = canonId(r.reply_id);
  if (loggedIds(contact).includes(replyId)) return nothing("duplicate", `${r.reply_id} already stored; nothing written`);

  // open only while its rep task is still open: a task completed with no outcome leaves handoff_status = open,
  // and a later reply must reach a rep again. No task found (its id line was edited away) still counts as open.
  const currentTask = (tasks || []).find(
    (t) => HANDOFF.subjects.handoff.test(String(t.properties?.hs_task_subject ?? "")) && canonId(handoffRecord(t)?.handoff_id ?? "") === canonId(cp.handoff_id ?? "")
  );
  const open = cp.handoff_status === "open" && (!currentTask || currentTask.properties?.hs_task_status !== "COMPLETED");
  const isHandoff = HANDOFF.handoffLabels.includes(r.label) && !open;
  const status = open ? "appended" : isHandoff ? "handoff" : r.label === "wrong_person" ? "referral" : "note_only";

  // who answers
  const size = r.company_size ?? wholeSize(company?.properties?.numberofemployees);
  const owner = ownerFor({ contactQueue: cp.routed_to, accountQueue: company?.properties?.account_queue, size });
  const queue = isHandoff ? owner.queue : open ? cp.handoff_queue || null : null;
  const why = isHandoff ? owner.why : null;

  // names for the task subjects
  const first = r.first_name || text(cp.firstname);
  const last = r.last_name || text(cp.lastname);
  const name = [first, last].filter(Boolean).join(" ") || r.email;
  const companyName = r.company_name || text(cp.company);
  const who = `${name}${companyName ? `, ${companyName}` : ""}`;
  const lines = (textMax) => [
    `Hand-off id: ${oneLine(r.reply_id)}`,
    `Campaign: ${oneLine(r.campaign)}`,
    `Label: ${r.label}`,
    `Received: ${r.received_iso}`,
    `They wrote: "${oneLine(r.reply_text).slice(0, textMax)}"`,
  ];
  const owned = ownerId ? { hubspot_owner_id: String(ownerId) } : {};

  const planned = [];
  if (isHandoff)
    planned.push({
      hs_task_subject: `[${queue}] Hand-off: ${who}`,
      hs_task_body: lines(500).join("\n"),
      hs_timestamp: new Date(r.received_at + HANDOFF.answerHours[r.label] * 3600e3).toISOString(),
      hs_task_priority: HANDOFF.priority[r.label],
      hs_task_status: "NOT_STARTED",
      hs_task_type: "TODO",
      ...owned,
    });
  if (r.label === "wrong_person")
    planned.push({
      hs_task_subject: `[${HANDOFF.agencyQueue}] Referral: ${who}`,
      hs_task_body: [...lines(Infinity), "The person who replied says someone else is the buyer. Read the reply and contact the person they name."].join("\n"),
      hs_timestamp: new Date(now + HANDOFF.referralDueHours * 3600e3).toISOString(),
      hs_task_priority: "MEDIUM",
      hs_task_status: "NOT_STARTED",
      hs_task_type: "TODO",
      ...owned,
    });

  // company: none for a free-mail email, free-mail or blank domain; create; or fill a blank owner on a hand-off (R3)
  let companyPlan = { action: "none" };
  const domain = r.company_domain;
  const aeOwner = isHandoff && HANDOFF.aeQueues.includes(queue);
  const emailFree = HANDOFF.freeMailDomains.includes(r.email.split("@")[1]); // route.js checks the email, not company_domain
  if (domain && !emailFree && !HANDOFF.freeMailDomains.includes(domain)) {
    if (!company) {
      const properties = { domain, name: r.company_name || domain };
      if (r.company_size !== null) properties.numberofemployees = String(r.company_size);
      if (aeOwner) {
        properties.account_queue = queue;
        if (ownerId) properties.hubspot_owner_id = String(ownerId);
      }
      companyPlan = { action: "create", properties };
    } else {
      const have = company.properties || {};
      const properties = {};
      if (aeOwner && isBlank(have.account_queue)) {
        properties.account_queue = queue;
        if (ownerId && isBlank(have.hubspot_owner_id)) properties.hubspot_owner_id = String(ownerId);
      }
      companyPlan = Object.keys(properties).length ? { action: "update", id: String(company.id), properties } : { action: "link", id: String(company.id) };
    }
  }

  // contact: fill blanks only; routed_to only when it has none
  const contact_properties = { email: r.email };
  for (const [k, v] of [["firstname", r.first_name], ["lastname", r.last_name], ["jobtitle", r.title], ["company", r.company_name]])
    if (v && isBlank(cp[k])) contact_properties[k] = v;
  if (isBlank(cp.routed_to)) {
    if (r.label === "wrong_person") contact_properties.routed_to = HANDOFF.agencyQueue;
    else if (HANDOFF.handoffLabels.includes(r.label) && HANDOFF.repQueues.includes(queue)) contact_properties.routed_to = queue;
  }
  if (ownerId && planned.length && isBlank(cp.hubspot_owner_id)) contact_properties.hubspot_owner_id = String(ownerId);

  // thread note: a new one, or the open hand-off's note gets this reply added
  const threadNote = open && !isBlank(cp.handoff_note_id) ? (notes || []).find((n) => String(n.id) === String(cp.handoff_note_id)) : null;
  let note = threadNote
    ? { action: "append", id: String(threadNote.id), properties: { hs_note_body: handoffNoteBody(r, threadNote.properties?.hs_note_body) } }
    : { action: "create", properties: { hs_note_body: handoffNoteBody(r), hs_timestamp: r.received_iso } };
  // R5: a created note is the thread of a hand-off (a new one, or an open one whose note was missing), never of a referral or note-only reply
  let noteIsThread = note.action === "create" && (isHandoff || open);

  // written last
  const contact_mark = { handoff_source: HANDOFF.source, agency_reply_log: [...logLines(contact), replyLogLine(r)].slice(-HANDOFF.logMax).join("\n") };
  if (isHandoff)
    Object.assign(contact_mark, {
      handoff_id: r.reply_id,
      handoff_status: "open",
      handoff_queue: queue,
      handoff_campaign: r.campaign,
      handoff_outcome: "",
      handoff_outcome_reason: "",
      handoff_outcome_at: "",
      minutes_to_first_answer: "",
    });
  if (r.label === "wrong_person" && !open) contact_mark.handoff_queue = HANDOFF.agencyQueue;
  if (HANDOFF.noteOnlyLabels.includes(r.label)) contact_mark.agency_do_not_contact = "true";

  // resumed: an earlier run stored part of this reply and died before the log line; write only what is missing
  let finalStatus = status;
  let finalTasks = planned;
  const storedNote = (notes || []).find((n) => noteReplyIds(n).includes(replyId));
  const storedKinds = (tasks || [])
    .filter((t) => { const id = handoffRecord(t)?.handoff_id; return id && canonId(id) === replyId; })
    .map((t) => String(t.properties?.hs_task_subject ?? ""));
  if (storedNote || storedKinds.length) {
    finalStatus = "resumed";
    if (storedNote) {
      note = { action: "none" };
      if (isHandoff || open) contact_mark.handoff_note_id = String(storedNote.id);
      noteIsThread = false;
    }
    const kindOf = (subject) => (HANDOFF.subjects.handoff.test(subject) ? "handoff" : HANDOFF.subjects.referral.test(subject) ? "referral" : null);
    const have = new Set(storedKinds.map(kindOf).filter(Boolean));
    finalTasks = planned.filter((t) => !have.has(kindOf(t.hs_task_subject)));
  }

  const message =
    finalStatus === "resumed"
      ? `${r.reply_id}: an earlier run stored part of it; writing the rest`
      : status === "handoff"
        ? `${r.reply_id}: hand-off to ${queue} (${why})`
        : status === "appended"
          ? `${r.reply_id}: added to the open hand-off${queue ? ` of ${queue}` : ""}`
          : status === "referral"
            ? `${r.reply_id}: wrong person, referral task for the agency`
            : `${r.reply_id}: ${r.label}, note only, agency do-not-contact`;

  return {
    status: finalStatus,
    changed: true,
    message,
    queue,
    why,
    company: companyPlan,
    contact_properties,
    note,
    note_sets_handoff_note_id: noteIsThread,
    tasks: finalTasks,
    contact_mark,
  };
}

// ---- the rep's outcome for a hand-off (a branch of the rep decision webhook) ----

// body: { email | contact_id, handoff_id, outcome, reason (required for all but worked and meeting_booked), dry_run }
function validateOutcome(body = {}) {
  const b = body && typeof body === "object" ? body : {};
  const errors = [];
  const email = text(b.email).toLowerCase();
  const contactId = text(b.contact_id);
  const handoff_id = text(b.handoff_id);
  const outcome = text(b.outcome).toLowerCase();
  const reason = text(b.reason).slice(0, HANDOFF.reasonMax);
  if (contactId && !/^\d+$/.test(contactId)) errors.push("contact_id must be a HubSpot id (digits)");
  else if (!contactId && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.push("email or contact_id required");
  if (!handoff_id) errors.push("handoff_id required");
  const codes = Object.keys(HANDOFF.outcomes);
  if (!codes.includes(outcome)) errors.push(`outcome must be one of ${codes.join(", ")}`);
  else if (HANDOFF.outcomes[outcome].reason && !reason) errors.push(`reason required for ${outcome}`);
  return { ok: errors.length === 0, errors, email, contact_id: contactId || null, handoff_id, outcome, reason, dry_run: b.dry_run === true };
}

// the body with its "Outcome:" marker set to line (the marker is written once: a changed outcome replaces it)
function withOutcomeLine(body, line) {
  const kept = String(body ?? "").split("\n").filter((l) => !/^Outcome: /.test(l)).join("\n");
  return kept ? `${kept}\n${line}` : line;
}

// input: validateOutcome() output; contact/tasks: fresh HubSpot reads by id ({ id, properties }); contact null when not found
function planOutcome({ input, contact, tasks = [], now } = {}) {
  const nothing = (status, message) => ({ status, changed: false, message, outcome: input.outcome, reason: input.reason, contact_update: null, task_updates: [], new_task: null });
  if (!contact) return nothing(404, "no contact with that email or id");
  const cp = contact.properties || {};
  if (!isDemoReplyEmail(cp.email)) return nothing(409, "demo portal: this contact is not a demo record; nothing written");
  if (text(cp.handoff_id) !== input.handoff_id) return nothing(409, `no hand-off ${input.handoff_id} on this contact`);
  if (cp.handoff_outcome === input.outcome)
    return nothing(200, `already recorded: ${input.outcome} at ${cp.handoff_outcome_at || "unknown time"}; nothing changed`);

  const at = new Date(now).toISOString();
  const id = canonId(input.handoff_id);
  const mine = (t) => { const rec = handoffRecord(t); return rec !== null && canonId(rec.handoff_id) === id; };
  const prop = (t, k) => String(t?.properties?.[k] ?? "");

  // the rep task: completed if still open, and the Outcome line once (a resend after a died run finds it already there)
  const line = `Outcome: ${input.outcome}${input.reason ? ` (${oneLine(input.reason)})` : ""} ${at}`;
  const repTasks = (tasks || []).filter((t) => HANDOFF.subjects.handoff.test(prop(t, "hs_task_subject")) && mine(t));
  const task_updates = [];
  for (const t of repTasks) {
    const open = prop(t, "hs_task_status") !== "COMPLETED";
    const has = prop(t, "hs_task_body").split("\n").some((l) => l.startsWith(line.slice(0, -at.length)));
    if (!open && has) continue;
    const properties = { hs_task_body: withOutcomeLine(prop(t, "hs_task_body"), line) };
    task_updates.push({ id: String(t.id), properties: open ? { hs_task_status: "COMPLETED", ...properties } : properties });
  }

  const properties = { handoff_outcome: input.outcome, handoff_outcome_reason: input.reason, handoff_outcome_at: at, handoff_status: "closed" };
  // wrong_person: back to the agency, with a referral task carrying what the rep task holds and the rep's reason (R6)
  let new_task = null;
  if (input.outcome === "wrong_person") {
    properties.handoff_queue = HANDOFF.agencyQueue;
    const referred = (tasks || []).some((t) => HANDOFF.subjects.referral.test(prop(t, "hs_task_subject")) && mine(t));
    if (!referred) {
      const repBody = prop(repTasks[0], "hs_task_body");
      const rec = repTasks[0] ? handoffRecord(repTasks[0]) : null;
      const name = [cp.firstname, cp.lastname].map(text).filter(Boolean).join(" ") || text(cp.email) || `contact ${contact.id}`;
      new_task = {
        hs_task_subject: `[${HANDOFF.agencyQueue}] Referral: ${name}${isBlank(cp.company) ? "" : `, ${text(cp.company)}`}`,
        hs_task_body: [
          `Hand-off id: ${oneLine(input.handoff_id)}`,
          `Campaign: ${rec?.campaign || oneLine(cp.handoff_campaign)}`,
          `Label: ${rec?.label ?? ""}`,
          `Received: ${bodyLine(repBody, "Received") ?? ""}`,
          `They wrote: ${bodyLine(repBody, "They wrote") ?? "(the rep task's reply text was not found)"}`,
          `Rep's reason: ${oneLine(input.reason)}`,
          "The rep says the person who replied is not the buyer. Read the reply and contact the person they name.",
        ].join("\n"),
        hs_timestamp: new Date(now + HANDOFF.referralDueHours * 3600e3).toISOString(),
        hs_task_priority: "MEDIUM",
        hs_task_status: "NOT_STARTED",
        hs_task_type: "TODO",
      };
      if (!isBlank(cp.hubspot_owner_id)) new_task.hubspot_owner_id = String(cp.hubspot_owner_id);
    }
  }

  return {
    status: 200,
    changed: true,
    message: `${input.outcome}: hand-off ${input.handoff_id} closed${new_task ? ", referral task for the agency" : ""}`,
    outcome: input.outcome,
    reason: input.reason,
    contact_update: { id: String(contact.id), properties },
    task_updates,
    new_task,
  };
}

// ---- the watchdog's hand-off part (pasted with handoff_sla_glue.js into the watchdog's "Plan hand-offs" Code node) ----

// a marker counts only at the start of a line: the reply text sits on one "They wrote:" line, so it cannot forge one
function hasMarkerLine(body, marker) {
  return String(body ?? "").split("\n").some((l) => l.startsWith(marker));
}

function handoffMedian(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// tasks: fresh reads of the tasks the inbound watchdog's searches found; contactOf: task id -> contact id;
// contacts: contact id -> { id, properties } (handoff_id is read to tell the latest hand-off from an older one)
function watchHandoffs({ tasks = [], contactOf = {}, contacts = {}, now } = {}) {
  const stamp = new Date(now).toISOString();
  const out = {
    overdue_ids: [],
    escalated_ids: [],
    already_escalated_ids: [],
    answered_ids: [],
    unreadable_ids: [],
    non_demo_ids: [],
    answer_records: [],
    task_creates: [],
    task_updates: [],
    contact_updates: [],
  };
  const latest = {}; // contact id -> its latest answer record (one contact, two answered tasks in one run)
  for (const t of tasks || []) {
    const p = t?.properties || {};
    const subject = String(p.hs_task_subject ?? "");
    if (!HANDOFF.subjects.handoff.test(subject)) continue;
    const id = String(t.id);
    // R7: readable first, so an edited task is listed and never escalated
    const rec = handoffRecord(t);
    if (!rec || !Number.isFinite(rec.received_at)) {
      out.unreadable_ids.push(id);
      continue;
    }
    const body = String(p.hs_task_body ?? "");
    const contactId = contactOf[id] ? String(contactOf[id]) : null;
    // demo records only: a hand-off task with no contact, or on a contact that is not a demo record, is listed and left alone
    if (!isDemoReplyEmail(contactId ? contacts[contactId]?.properties?.email : null)) {
      out.non_demo_ids.push(id);
      continue;
    }

    if (p.hs_task_status !== "COMPLETED") {
      const due = handoffToMs(p.hs_timestamp);
      if (!Number.isFinite(due) || due >= now) continue;
      out.overdue_ids.push(id);
      if (hasMarkerLine(body, HANDOFF.escalatedMarker)) {
        out.already_escalated_ids.push(id);
        continue;
      }
      const late = Math.round((now - due) / 60000);
      const line = `${HANDOFF.escalatedMarker} ${stamp} (due ${new Date(due).toISOString()}, ${late} min late; priority was ${p.hs_task_priority || "none"}).`;
      const queue = /^\[([^\]]+)\]/.exec(subject)[1];
      out.escalated_ids.push(id);
      // the manager task is listed first: the workflow creates it before it marks the rep task
      out.task_creates.push({
        contact_id: contactId,
        properties: {
          hs_task_subject: `[${HANDOFF.managerQueue}] Escalated hand-off: ${subject.replace(HANDOFF.subjects.handoff, "")}`,
          hs_task_body: `${body}\nRep queue: ${queue}\nLate: ${late} min`,
          hs_timestamp: new Date(now + HANDOFF.managerDueHours * 3600e3).toISOString(),
          hs_task_priority: HANDOFF.escalatedPriority,
          hs_task_status: "NOT_STARTED",
          hs_task_type: "TODO",
        },
      });
      out.task_updates.push({ id, properties: { hs_task_priority: HANDOFF.escalatedPriority, hs_task_body: `${body}\n${line}` } });
      continue;
    }

    out.answered_ids.push(id);
    if (hasMarkerLine(body, HANDOFF.measuredMarker)) continue;
    const done = handoffToMs(p.hs_task_completion_date);
    if (!Number.isFinite(done)) continue;
    const minutes = Math.max(0, Math.round((done - rec.received_at) / 60000));
    const r = { taskId: id, contactId, handoffId: rec.handoff_id, minutes, completedAt: done };
    out.answer_records.push(r);
    const line = `${HANDOFF.measuredMarker} ${minutes} min (completed ${new Date(done).toISOString()}, recorded ${stamp}).`;
    out.task_updates.push({ id, properties: { hs_task_body: `${body}\n${line}` } });
    // the contact holds the latest hand-off only: an older hand-off is measured on its task, not on the contact
    const current = contactId ? contacts[contactId]?.properties?.handoff_id : null;
    if (current && canonId(current) === canonId(rec.handoff_id) && (!latest[contactId] || done > latest[contactId].completedAt)) latest[contactId] = r;
  }
  out.contact_updates = Object.values(latest).map((r) => ({ id: r.contactId, properties: { minutes_to_first_answer: String(r.minutes) } }));
  return out;
}

// the one line each watchdog run leaves behind for the hand-offs (run output only: nothing is sent to a person)
function handoffSummaryLine(p, run) {
  const med = handoffMedian(p.answer_records.map((r) => r.minutes));
  return (
    `Hand-off watchdog ${run.now_iso}${run.test_clock ? " (test clock)" : ""}: ` +
    `${p.overdue_ids.length} overdue hand-offs, ${p.escalated_ids.length} escalated now (${p.task_creates.length} manager tasks), ${p.already_escalated_ids.length} already escalated; ` +
    `${p.answered_ids.length} answered, ${p.answer_records.length} first answers recorded${med === null ? "" : ` (median ${med} min)`}; ` +
    `${p.unreadable_ids.length} unreadable${(p.non_demo_ids || []).length ? `; ${p.non_demo_ids.length} not on a demo contact, left alone` : ""}.`
  );
}

// ---- the funnel report's outbound section (pasted with handoff_report_glue.js into the funnel workflow's "Outbound section" Code node) ----
// One hand-off = one rep task, reached through a counted contact. Read-only: nothing here is written anywhere.

function handoffPct(r) {
  return r === null ? "n/a" : `${Math.round(r * 100)}%`;
}

function outboundRow(campaign, replies, handoffs, referrals, now) {
  const count = (xs, f) => xs.filter(f).length;
  const answered = handoffs.filter((h) => h.completed);
  // a completed task with no completion time: the rep answered, the clock is unknown (counted in time, as funnel.js slaOf does)
  const inTime = count(answered, (h) => !Number.isFinite(h.done) || h.done <= h.due);
  const late = answered.length - inTime;
  const open = handoffs.filter((h) => !h.completed);
  const overdue = count(open, (h) => h.due < now);
  const minutes = answered.filter((h) => Number.isFinite(h.done)).map((h) => Math.max(0, Math.round((h.done - h.received) / 60000)));
  const judged = inTime + late + overdue;
  return {
    campaign,
    replies: Object.fromEntries(HANDOFF.reportLabels.map((l) => [l, count(replies, (r) => r.label === l)])),
    replies_total: count(replies, (r) => HANDOFF.reportLabels.includes(r.label)),
    handoffs: handoffs.length,
    answered: answered.length,
    answered_in_time: inTime,
    answered_late: late,
    open_overdue: overdue,
    pending: open.length - overdue,
    in_time_rate: judged ? inTime / judged : null,
    median_minutes_to_first_answer: handoffMedian(minutes),
    outcomes: Object.fromEntries(Object.keys(HANDOFF.outcomes).map((o) => [o, count(handoffs, (h) => h.outcome === o)])),
    answered_no_outcome: count(answered, (h) => !(h.outcome in HANDOFF.outcomes)),
    referrals: referrals.length,
  };
}

// contacts / tasks: fresh HubSpot reads by id; contactTasks: contact id -> [task ids]; now / since: the report window (ms)
function outboundReport({ contacts = [], tasks = [], contactTasks = {}, now, since } = {}) {
  const agency = (contacts || []).filter((c) => c?.properties?.handoff_source === HANDOFF.source);
  // the outbound section's only demo guard: its search has no email filter (R12's gmail contact would not match one)
  const counted = agency.filter((c) => isDemoReplyEmail(c.properties.email));
  const inWindow = (ms) => Number.isFinite(ms) && ms >= since && ms <= now;

  const replies = counted
    .flatMap(logLines)
    .map((l) => { const [, received, campaign, label] = l.split("|"); return { received: handoffToMs(received), campaign: campaign ?? "", label: label ?? "" }; })
    .filter((r) => inWindow(r.received));

  // tasks only through a counted contact, each task once
  const byId = Object.fromEntries((tasks || []).map((t) => [String(t.id), t]));
  const ids = new Set(counted.flatMap((c) => (contactTasks[String(c.id)] || []).map(String)));
  const mine = [...ids].map((id) => byId[id]).filter(Boolean);
  const subject = (t) => String(t.properties?.hs_task_subject ?? "");
  const records = (re) =>
    mine
      .filter((t) => re.test(subject(t)))
      .map((t) => ({ t, rec: handoffRecord(t) }))
      .filter(({ rec }) => rec && inWindow(rec.received_at));
  // the campaign in the log's form on both sides, so a "|" in a name cannot split one campaign into two rows
  const handoffs = records(HANDOFF.subjects.handoff).map(({ t, rec }) => ({
    campaign: logField(rec.campaign),
    received: rec.received_at,
    due: handoffToMs(t.properties.hs_timestamp),
    completed: t.properties.hs_task_status === "COMPLETED",
    done: handoffToMs(t.properties.hs_task_completion_date),
    outcome: rec.outcome,
  }));
  const referrals = records(HANDOFF.subjects.referral).map(({ rec }) => ({ campaign: logField(rec.campaign) }));

  const names = [...new Set([...replies, ...handoffs, ...referrals].map((x) => x.campaign))];
  const of = (xs, name) => xs.filter((x) => x.campaign === name);
  const campaigns = names
    .map((n) => outboundRow(n, of(replies, n), of(handoffs, n), of(referrals, n), now))
    .sort((a, b) => b.replies_total - a.replies_total || a.campaign.localeCompare(b.campaign));
  return {
    window: { since: new Date(since).toISOString(), now: new Date(now).toISOString() },
    scope: { read: (contacts || []).length, counted: counted.length, excluded_non_demo: agency.length - counted.length, not_stored: [...HANDOFF.notStored] },
    campaigns,
    totals: outboundRow("all", replies, handoffs, referrals, now),
  };
}

// inbound: funnel.js build() of the same window; outbound: outboundReport()
function comparisonLine(inbound, outbound) {
  const c = inbound.stages.counts;
  const s = inbound.sla.overall;
  const t = outbound.totals;
  const med = (m) => (m === null || m === undefined ? "median n/a" : `median ${m} min`);
  return (
    `Inbound vs outbound, same window: inbound ${c.lead} leads, ${c.mql} MQL, first touch inside the SLA ${handoffPct(s.hit_rate)} (${med(s.median_minutes)}); ` +
    `outbound ${t.replies_total} replies, ${t.handoffs} hand-offs, first answer inside the deadline ${handoffPct(t.in_time_rate)} (${med(t.median_minutes_to_first_answer)}).`
  );
}

function outboundMarkdown(o, comparison = "") {
  const rows = [...o.campaigns, o.totals];
  const L = [];
  L.push("## Outbound replies handed over");
  L.push("");
  L.push("Agency replies on synthetic data (made-up prospects on example.com and made-up personal addresses). Not production numbers.");
  L.push("");
  L.push("| Campaign | Replies | Positive | Info request | Neutral | Wrong person | Negative | Unsubscribe | Hand-offs | Answered in time | Median min to first answer | Referrals |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const c of rows) {
    const r = c.replies;
    const judged = c.answered_in_time + c.answered_late + c.open_overdue;
    L.push(
      `| ${c.campaign} | ${c.replies_total} | ${r.positive} | ${r.info_request} | ${r.neutral} | ${r.wrong_person} | ${r.negative} | ${r.unsubscribe} | ` +
        `${c.handoffs} | ${c.answered_in_time}/${judged} (${handoffPct(c.in_time_rate)}) | ${c.median_minutes_to_first_answer ?? "n/a"} | ${c.referrals} |`
    );
  }
  L.push("");
  L.push("| Campaign | Worked | Meeting booked | Not a fit | Wrong person | Already in pipeline | No response from prospect | Answered, no outcome |");
  L.push("|---|---|---|---|---|---|---|---|");
  for (const c of rows) {
    const x = c.outcomes;
    L.push(`| ${c.campaign} | ${x.worked} | ${x.meeting_booked} | ${x.not_a_fit} | ${x.wrong_person} | ${x.already_in_pipeline} | ${x.no_response_from_prospect} | ${c.answered_no_outcome} |`);
  }
  L.push("");
  L.push(
    `Scope: ${o.scope.counted} agency contacts counted; ${o.scope.excluded_non_demo} non-demo records left out` +
      `${o.scope.truncated ? "; TRUNCATED: more agency contacts or tasks than one run reads" : ""}. ` +
      "out_of_office replies are ignored at the door and not stored, so they are not counted."
  );
  if (comparison) {
    L.push("");
    L.push(comparison);
  }
  return L.join("\n");
}

function outboundSummaryLine(o) {
  const t = o.totals;
  const med = t.median_minutes_to_first_answer;
  return (
    `Outbound ${t.replies_total} replies, ${t.handoffs} hand-offs: ${t.answered_in_time} answered in time, ${t.answered_late} late, ` +
    `${t.open_overdue} open and overdue, ${t.pending} pending (in time ${handoffPct(t.in_time_rate)}); ` +
    `${med === null ? "no first answers" : `median ${med} min to first answer`}; ${t.referrals} referrals; ` +
    `excluded non-demo: ${o.scope.excluded_non_demo}${o.scope.truncated ? "; TRUNCATED: more agency contacts or tasks than one run reads" : ""}.`
  );
}

if (typeof module !== "undefined")
  module.exports = { HANDOFF, handoffToMs, isDemoReplyEmail, validateReply, ownerFor, planReply, handoffNoteBody, replyLogLine, knownReplyIds, handoffRecord, validateOutcome, planOutcome, watchHandoffs, handoffSummaryLine,
    outboundReport, comparisonLine, outboundMarkdown, outboundSummaryLine };
