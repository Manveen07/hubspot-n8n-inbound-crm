// The people provider and email verifier for account coverage (feature 11), as a fixture: pure, no I/O.
// It answers from CSV text (people-fixture.csv in the repo; deploy.py pastes the text into the Code node). A real provider
// and verifier would replace these three functions and nothing else.
//
// Columns: person (one id per human, so a mover has two rows), domain, email, firstname, lastname, jobtitle,
// email_status (valid | invalid | catch_all | unknown), reports_to_email, from, until (ISO times; blank = always).
// A row is true from `from` (inclusive) until `until` (exclusive): a new hire has `from` in the future, a mover has an
// `until` on the old row and the same `from` on the new one.
// It also takes rows already parsed (a people list from an enrichment tool, mapped by coverage_offline.js): there `person`
// defaults to the email, `domain` to the email's domain, and { strict: true } gives no verdict (null) on an email it does not
// list, so a recheck of a contact the list never saw writes nothing.

function cvParseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') (cell += '"'), (i += 1);
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push(cell), (cell = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) row.push(cell), rows.push(row);
  const [head, ...body] = rows.filter((r) => r.some((c) => c.trim() !== ""));
  return (body || []).map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

function cvpTime(v) {
  return v ? (/^\d+$/.test(v) ? Number(v) : Date.parse(v)) : NaN;
}

function coverageProvider(source, { strict = false } = {}) {
  const low = (v) => String(v ?? "").trim().toLowerCase();
  const rows = (Array.isArray(source) ? source : cvParseCsv(source)).map((r) => {
    const email = low(r.email);
    return { ...r, person: r.person || email, domain: low(r.domain) || email.split("@")[1] || "", email, reports_to_email: low(r.reports_to_email) };
  });
  const active = (r, now) => !(cvpTime(r.from) > now) && !(cvpTime(r.until) <= now);
  const person = (r) => ({ email: r.email, firstname: r.firstname, lastname: r.lastname, jobtitle: r.jobtitle, email_status: r.email_status || "unknown", reports_to_email: r.reports_to_email });
  return {
    // the people who work at this domain on this date, in file order
    findPeople(domain, now) {
      const d = String(domain).toLowerCase();
      return rows.filter((r) => r.domain === d && active(r, now)).map(person);
    },
    verifyEmail(email, now) {
      const r = rows.find((x) => x.email === String(email).toLowerCase());
      if (!r && strict) return null;
      return { status: r?.email_status || "unknown", checked_at: new Date(now).toISOString() };
    },
    // where the person behind this email works now: { domain, email }, { domain: "", email: "" } when they are nowhere the
    // provider knows, or null when the provider does not know the email (no verdict)
    currentCompany(email, now) {
      const r = rows.find((x) => x.email === String(email).toLowerCase());
      if (!r) return null;
      const cur = rows.find((x) => x.person === r.person && active(x, now));
      return cur ? { domain: cur.domain, email: cur.email } : { domain: "", email: "" };
    },
  };
}

if (typeof module !== "undefined") module.exports = { coverageProvider, cvParseCsv };
