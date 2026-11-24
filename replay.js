// Offline replay: routes leads.csv in order, carrying company ownership forward the way HubSpot would.
// Run: node replay.js   (prints one line per lead)
const fs = require("node:fs");
const path = require("node:path");
const { route, companyPlan, dealPlan, attribution } = require("./route.js");

function readCsv(file) {
  const text = fs.readFileSync(file, "utf8").replace(/\r/g, "");
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((x) => x !== ""));
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

// Simulates HubSpot's state across submissions: contacts (queue, deals, first/last touch), companies by domain (account_queue).
// pass 2 of the same leads = every submission is a duplicate.
function replay(leads, state = { contacts: {}, companies: {} }, { duplicates = false, now = 0 } = {}) {
  return leads.map((l) => {
    const email = l.email.trim().toLowerCase();
    const domain = (l.domain || email.split("@")[1] || "").trim().toLowerCase();
    const contact = state.contacts[email];
    const company = state.companies[domain];
    const r = route(l, {
      existingContactQueue: contact?.queue,
      existingAccountQueue: company?.properties.account_queue,
      existingLifecycle: contact?.lifecycle,
    });
    if (!r.ok) return { id: l.id, ...r };
    const co = companyPlan(r, company);
    if (co.action === "create") state.companies[domain] = { id: `c-${domain}`, properties: { ...co.properties } };
    if (co.action === "update") Object.assign(state.companies[domain].properties, co.properties);
    const deal = dealPlan(r, { duplicate: duplicates, openDeals: contact?.deals || 0, now: 0 });
    const touch = attribution(l, contact?.touch, now);
    state.contacts[email] = {
      queue: r.queue,
      lifecycle: r.lifecycle || contact?.lifecycle,
      deals: (contact?.deals || 0) + (deal ? 1 : 0),
      touch: { ...contact?.touch, ...touch },
    };
    return { id: l.id, ...r, company_action: co.action, deal, task_created: Boolean(r.task) && !duplicates, touch };
  });
}

module.exports = { readCsv, replay };

if (require.main === module) {
  for (const r of replay(readCsv(path.join(__dirname, "leads.csv")))) {
    console.log(`${r.id}  ${String(r.queue).padEnd(13)} score ${String(r.score).padStart(3)}  ${r.reasons.slice(2).join("; ")}`);
  }
}
