"""Builds the 11 n8n workflows (routing, setup, reset, SLA watchdog, rep decision, data hygiene, funnel report, outbound reply
hand-off, buying committee, account coverage, targeting capture) from this folder and pushes them through n8n's API.

Source of truth: route.js + glue.js (the routing code), sla.js + sla_glue.js (the watchdog code),
decision.js + decision_glue.js (the rep decision code), hygiene.js + hygiene_glue.js (the nightly hygiene code),
funnel.js + funnel_glue.js (the weekly funnel report), handoff.js + handoff_glue.js (the outbound reply hand-off),
committee.js + committee_*glue.js (the buying committee, its rep override and report section), coverage.js + seats.json +
coverage_provider.js + people-fixture.csv + coverage_*glue.js / capture_glue.js (account coverage and the targeting capture) and
the node lists below. Never edit the workflows in the n8n UI;
change this file, run it, and commit. It re-reads each workflow after the push and checks the live code matches.
Reads everything instance-specific from .env (never printed; key names in .env.example): N8N_URL, N8N_API_KEY,
the HubSpot credential (N8N_HUBSPOT_CRED_ID / N8N_HUBSPOT_CRED_NAME), the webhook key and the 11 workflow ids.
Where .env is: $INBOUND_ENV_FILE, else .env in this folder, else ../../.env. Run: python3 deploy.py
A workflow id missing from .env: this file creates that workflow (inactive), prints the id to add, and stops.
python3 deploy.py --export: offline, rebuilds every *-workflow.json export from this folder; never reads .env or calls n8n.
"""

import json
import os
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
# --export builds the exports offline: env() and call() refuse to run, cred() returns the placeholder
OFFLINE = "--export" in sys.argv
# .env key per workflow. The schedules of the watchdog (feature 5, hourly), hygiene (feature 7, nightly), funnel
# report (feature 8, weekly), buying committee (feature 10, nightly) and account coverage (feature 11, nightly) stay OFF: this file never
# activates them, it is the owner's call; they run as manual executions through n8n's MCP server. Rep decision (feature 6), the
# outbound reply hand-off and the targeting capture (feature 11) are webhook only, no schedule, so they are kept ACTIVE (a
# webhook listens only on an active workflow).
ID_KEYS = {
    "ROUTING_ID": "INBOUND_WF_ROUTING_ID",
    "SETUP_ID": "INBOUND_WF_SETUP_ID",
    "RESET_ID": "INBOUND_WF_RESET_ID",
    "WATCHDOG_ID": "INBOUND_WF_WATCHDOG_ID",
    "DECISION_ID": "INBOUND_WF_DECISION_ID",
    "HYGIENE_ID": "INBOUND_WF_HYGIENE_ID",
    "FUNNEL_ID": "INBOUND_WF_FUNNEL_ID",
    "HANDOFF_ID": "INBOUND_WF_HANDOFF_ID",
    "COMMITTEE_ID": "INBOUND_WF_COMMITTEE_ID",
    "COVERAGE_ID": "INBOUND_WF_COVERAGE_ID",
    "CAPTURE_ID": "INBOUND_WF_CAPTURE_ID",
}
FOLDER = "Inbound routing (portfolio demo)"
# the exported *-workflow.json files carry this instead of the real credential, so they hold nothing instance-specific
CRED_PLACEHOLDER = {
    "hubspotAppToken": {"id": "HUBSPOT_CREDENTIAL_ID", "name": "HubSpot service key"}
}
API = "https://api.hubapi.com"
# availableInMCP: the setup, reset and watchdog workflows are run as manual executions through n8n's MCP server
SETTINGS = {"executionOrder": "v1", "availableInMCP": True}
QUEUES = [
    "enterprise_ae",
    "midmarket_ae",
    "smb_ae",
    "sdr",
    "partnerships",
    "nurture",
    "disqualified",
    "sales_manager",  # outbound hand-off: tag of the manager task, never written to a contact by code
    "agency",  # outbound hand-off: a new contact whose first reply is wrong_person
]
# outbound reply hand-off (handoff.js HANDOFF.repQueues + agencyQueue, HANDOFF.outcomes; a test checks the setup export)
HANDOFF_QUEUES = QUEUES[:4] + ["agency"]
# committee.js COMMITTEE.sources (a test checks); enrichment = the coverage job (feature 11) wrote it on a contact it created
BUYING_ROLE_SOURCES = ["title_rule", "behaviour", "rep", "enrichment"]
# account coverage (feature 11): coverage.js COVERAGE and seats.json (a test checks the setup export against them)
SEAT_IDS = [s["id"] for s in json.loads((HERE / "seats.json").read_text(encoding="utf-8"))]
SEAT_SOURCES = ["title_rule", "enrichment", "rep"]
EMAIL_STATUSES = ["valid", "invalid", "catch_all", "unknown"]
TARGETS = ["abm", "sequence", "signals"]
TARGET_FIELD = "abm_target"  # COVERAGE.targetField; Task 11 may switch to HubSpot's own hs_is_target_account
HANDOFF_OUTCOMES = [
    "worked",
    "meeting_booked",
    "not_a_fit",
    "wrong_person",
    "already_in_pipeline",
    "no_response_from_prospect",
]
SR = '$("Score and route").first().json'
# feature 4: first-touch / last-touch attribution fields on the contact (written by glue.js via attribution() in route.js)
TOUCH_PROPS = [
    f"{t}_touch_{f}"
    for t in ("first", "last")
    for f in ("source", "medium", "campaign", "at")
]
# feature 7: the routing's "Find contact" reads the rep's last decision so a reject holds the lead where it sent it
HOLD_PROPS = ["rep_decision", "rejection_reason", "recycle_date"]
# feature 7: same lists as HYGIENE.seniorities / HYGIENE.functions in hygiene.js (hygiene.test.js checks the setup workflow)
SENIORITIES = ["exec", "vp", "director", "manager", "ic", "student", "unknown"]
FUNCTIONS = ["sales", "marketing", "revops-ops", "it", "finance", "founder", "other"]


# feature 6: same codes as DECISION.reasons in decision.js (decision.test.js checks the setup workflow against it)
REJECT_REASONS = [
    "not_the_buyer",
    "no_budget",
    "bad_timing",
    "too_small",
    "duplicate",
    "spam_or_competitor",
]


def decision_code() -> str:
    pure = (
        (HERE / "decision.js")
        .read_text(encoding="utf-8")
        .split("\nif (typeof module")[0]
    )
    return pure + "\n" + (HERE / "decision_glue.js").read_text(encoding="utf-8")


def sla_code() -> str:
    sla = (HERE / "sla.js").read_text(encoding="utf-8").split("\nif (typeof module")[0]
    return sla + "\n" + (HERE / "sla_glue.js").read_text(encoding="utf-8")


def hygiene_code() -> str:
    pure = (
        (HERE / "hygiene.js")
        .read_text(encoding="utf-8")
        .split("\nif (typeof module")[0]
    )
    return pure + "\n" + (HERE / "hygiene_glue.js").read_text(encoding="utf-8")


def funnel_code() -> str:
    pure = (
        (HERE / "funnel.js").read_text(encoding="utf-8").split("\nif (typeof module")[0]
    )
    return pure + "\n" + (HERE / "funnel_glue.js").read_text(encoding="utf-8")


def handoff_code(glue: str) -> str:
    """handoff.js without its module.exports line, then the named glue file (one Code node of the hand-off workflow)."""
    pure = (
        (HERE / "handoff.js").read_text(encoding="utf-8").split("\nif (typeof module")[0]
    )
    return pure + "\n" + (HERE / glue).read_text(encoding="utf-8")


# ---------- shared-secret header on the three webhooks that listen (routing, rep decision, outbound hand-off) ----------
# The caller sends INBOUND_DEMO_WEBHOOK_KEY (repo .env) as `x-demo-key`. The workflow holds only the key's SHA-256; the
# exported copies in this repo hold a placeholder instead, so neither the key nor its hash is ever committed.
KEY_NAME = "INBOUND_DEMO_WEBHOOK_KEY"
KEY_PLACEHOLDER = "__KEY_SHA256__"


def key_hash() -> str:
    import hashlib

    key = env().get(KEY_NAME, "")
    assert len(key) >= 32, f"{KEY_NAME} missing or short in the repo .env"
    return hashlib.sha256(key.encode()).hexdigest()


def check_key_code() -> str:
    pure = (
        (HERE / "webhook_key.js")
        .read_text(encoding="utf-8")
        .split("\nif (typeof module")[0]
    )
    # the body is passed on (Check input reads $json.body); the headers, with the key, are not
    return (
        pure
        + f"\nreturn {{ json: {{ key_ok: keyOk($json.headers, '{KEY_PLACEHOLDER}'), body: $json.body }} }};\n"
    )


def key_nodes(x: int, y: int) -> list[tuple[dict, list[int]]]:
    return [
        (code("Check key", check_key_code(), each=True), [x, y]),
        (if_true("Key ok?", "={{ $json.key_ok }}"), [x + 110, y]),
        (
            respond(
                "Respond 401",
                j('{ status: 401, error: "missing or wrong x-demo-key header" }'),
                401,
            ),
            [x + 220, y + 260],
        ),
    ]


def route_code() -> str:
    route = (
        (HERE / "route.js").read_text(encoding="utf-8").split("\nif (typeof module")[0]
    )
    return route + "\n" + (HERE / "glue.js").read_text(encoding="utf-8")


# ---------- n8n API ----------
def env_path() -> Path:
    tries = [
        os.environ.get("INBOUND_ENV_FILE"),
        HERE / ".env",
        HERE.parents[1] / ".env",
    ]
    for p in tries:
        if p and Path(p).is_file():
            return Path(p)
    raise SystemExit(
        "no .env found: copy .env.example to .env in this folder and fill it in (or set INBOUND_ENV_FILE)"
    )


def env() -> dict[str, str]:
    if OFFLINE:
        raise SystemExit("offline export must not read .env or call n8n")
    out = {}
    for line in env_path().read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def workflow_id(var: str) -> str:
    """The workflow id for ROUTING_ID, SETUP_ID, ...; "" if its .env key is not set yet."""
    return env().get(ID_KEYS[var], "")


def cred() -> dict:
    """The n8n credential every HubSpot node uses (an n8n "HubSpot App Token" credential, made in the n8n UI)."""
    if OFFLINE:
        return CRED_PLACEHOLDER
    e = env()
    cid, name = e.get("N8N_HUBSPOT_CRED_ID", ""), e.get("N8N_HUBSPOT_CRED_NAME", "")
    if not cid or not name:
        raise SystemExit(
            "N8N_HUBSPOT_CRED_ID / N8N_HUBSPOT_CRED_NAME missing in .env: make a HubSpot App Token credential in n8n "
            "(a private app / service key with CRM scopes) and put its id and name there"
        )
    return {"hubspotAppToken": {"id": cid, "name": name}}


def call(method: str, path: str, body: dict | None = None) -> dict:
    if OFFLINE:
        raise SystemExit("offline export must not read .env or call n8n")
    e = env()
    req = urllib.request.Request(
        e["N8N_URL"].rstrip("/") + "/api/v1" + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            "X-N8N-API-KEY": e["N8N_API_KEY"],
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read())
    except (
        urllib.error.HTTPError
    ) as err:  # status and body only, never the URL or headers
        raise SystemExit(
            f"{method} {path.split('?')[0]} -> {err.code}: {err.read()[:600]!r}"
        ) from None


# ---------- node builders ----------
def code(name: str, js: str, each: bool = False) -> dict:
    mode = "runOnceForEachItem" if each else "runOnceForAllItems"
    return {
        "name": name,
        "type": "n8n-nodes-base.code",
        "typeVersion": 2,
        "parameters": {"mode": mode, "language": "javaScript", "jsCode": js},
    }


def hubspot(
    name: str,
    method: str,
    url: str,
    body: str | None = None,
    never_error: bool = False,
    pace_ms: int = 0,
) -> dict:
    p: dict = {
        "method": method,
        "url": url,
        "authentication": "predefinedCredentialType",
        "nodeCredentialType": "hubspotAppToken",
    }
    if body:
        p |= {
            "sendBody": True,
            "contentType": "json",
            "specifyBody": "json",
            "jsonBody": body,
        }
    if never_error:
        p["options"] = {
            "response": {"response": {"neverError": True, "fullResponse": True}}
        }
    if pace_ms:  # one request per item, spaced out: HubSpot search allows ~5 requests a second per portal
        p.setdefault("options", {})["batching"] = {
            "batch": {"batchSize": 1, "batchInterval": pace_ms}
        }
    return {
        "name": name,
        "type": "n8n-nodes-base.httpRequest",
        "typeVersion": 4.5,
        "parameters": p,
        "credentials": cred(),
    }


def cond(left: str, op: dict, right=None) -> dict:
    c = {"leftValue": left, "operator": op}
    if right is not None:
        c["rightValue"] = right
    return {
        "options": {
            "caseSensitive": True,
            "leftValue": "",
            "typeValidation": "strict",
            "version": 2,
        },
        "conditions": [c],
        "combinator": "and",
    }


def if_true(name: str, left: str) -> dict:
    return {
        "name": name,
        "type": "n8n-nodes-base.if",
        "typeVersion": 2.2,
        "parameters": {
            "conditions": cond(
                left, {"type": "boolean", "operation": "true", "singleValue": True}
            )
        },
    }


def switch(name: str, left: str, keys: list[str], fallback: str) -> dict:
    rules = [
        {
            "conditions": cond(left, {"type": "string", "operation": "equals"}, k),
            "renameOutput": True,
            "outputKey": k,
        }
        for k in keys
    ]
    return {
        "name": name,
        "type": "n8n-nodes-base.switch",
        "typeVersion": 3.2,
        "parameters": {
            "rules": {"values": rules},
            "options": {"fallbackOutput": "extra", "renameFallbackOutput": fallback},
        },
    }


def respond(name: str, body: str, status: int | str | None = None) -> dict:
    p: dict = {"respondWith": "json", "responseBody": body}
    if status:
        p["options"] = {"responseCode": status}
    return {
        "name": name,
        "type": "n8n-nodes-base.respondToWebhook",
        "typeVersion": 1.5,
        "parameters": p,
    }


def j(expr: str) -> str:
    return "={{ JSON.stringify(" + expr + ") }}"


CHECK_JS = r"""
const b = $json.body || {};
const email = String(b.email || '').trim().toLowerCase();
const errors = [];
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.push('email missing or malformed');
if (!String(b.source || '').trim()) errors.push('source missing');
return { json: { ok: errors.length === 0, errors, email, domain: (String(b.domain || '').trim() || email.split('@')[1] || '').toLowerCase() } };
"""

CONTACT_ID = '$("Upsert contact").first().json.results[0].id'
FOUND = '($("Find contact").first().json.results || [])[0]'
# the company this lead belongs to: the one found, or the one just created
COMPANY_ID = f'({SR}.company.id || ($("Create company").isExecuted ? $("Create company").first().json.id : ""))'
PREPARE_DEAL_JS = """
const sr = $('Score and route').first().json;
const contactId = $('Upsert contact').first().json.results[0].id;
const companyId = sr.company.id || ($('Create company').isExecuted ? $('Create company').first().json.id : null);
const associations = [{ to: { id: contactId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 3 }] }];
if (companyId) associations.push({ to: { id: companyId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 5 }] });
return [{ json: { body: { properties: sr.deal, associations } } }];
"""

RESPONSE_JS = """
const sr = $('Score and route').first().json;
const created = $('Create company').isExecuted ? $('Create company').first().json.id : null;
return [{ json: {
  queue: sr.queue, score: sr.score, reasons: sr.reasons, held: sr.held, duplicate: sr.duplicate,
  contact_id: $('Upsert contact').first().json.results[0].id,
  company_action: sr.company_action, company_id: sr.company.id || created || null, company_matches: sr.company_matches,
  deal_id: $('Create deal').isExecuted ? $('Create deal').first().json.id : null, open_deals: sr.open_deals,
  task_id: $('Create task').isExecuted ? $('Create task').first().json.id : null,
  touch: sr.touch, first_touch_written: sr.first_touch_written, stored_touch: sr.stored_touch,
} }];
"""


def routing_nodes() -> tuple[list[dict], dict]:
    contact_search = j(
        '{ filterGroups: [{ filters: [{ propertyName: "email", operator: "EQ", value: $json.email }] }],'
        f" properties: {json.dumps(['routed_to', 'lifecyclestage', 'last_submission_id', *TOUCH_PROPS, *HOLD_PROPS])}, limit: 1 }}"
    )
    company_search = j(
        '{ filterGroups: [{ filters: [{ propertyName: "domain", operator: "EQ", value: $("Check input").first().json.domain }] }],'
        ' properties: ["domain", "name", "account_queue", "numberofemployees", "country"],'
        ' sorts: [{ propertyName: "createdate", direction: "ASCENDING" }], limit: 1 }'
    )
    nodes = [
        (
            {
                "name": "Form submission",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {
                    "httpMethod": "POST",
                    "path": "inbound-lead-demo",
                    "responseMode": "responseNode",
                    "options": {},
                },
            },
            [0, 300],
        ),
        *key_nodes(60, 300),
        (code("Check input", CHECK_JS, each=True), [220, 300]),
        (if_true("Valid?", "={{ $json.ok }}"), [440, 300]),
        (respond("Respond 400", j("{ errors: $json.errors }"), 400), [660, 500]),
        (
            hubspot(
                "Find contact",
                "POST",
                f"{API}/crm/v3/objects/contacts/search",
                contact_search,
            ),
            [660, 200],
        ),
        # feature 8 (gap b): an existing contact's deals, read by association, so "has an open deal" doesn't wait on a count
        (if_true("Existing contact?", f"={{{{ Boolean({FOUND}) }}}}"), [770, 200]),
        (
            hubspot(
                "Contact deals",
                "GET",
                f"={API}/crm/v4/objects/contacts/{{{{ {FOUND}.id }}}}/associations/deals?limit=100",
                never_error=True,
            ),
            [880, 60],
        ),
        (
            hubspot(
                "Deal stages",
                "POST",
                f"{API}/crm/v3/objects/deals/batch/read",
                j(
                    '{ properties: ["dealstage"], inputs: (($("Contact deals").first().json.body || {}).results || []).map(r => ({ id: String(r.toObjectId) })) }'
                ),
                never_error=True,
            ),
            [990, 60],
        ),
        (
            hubspot(
                "Find company",
                "POST",
                f"{API}/crm/v3/objects/companies/search",
                company_search,
            ),
            [1100, 200],
        ),
        (hubspot("Get owner", "GET", f"{API}/crm/v3/owners/?limit=1"), [1210, 200]),
        (code("Score and route", route_code()), [1320, 200]),
        (
            hubspot(
                "Upsert contact",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/upsert",
                j(
                    f'{{ inputs: [{{ idProperty: "email", id: {SR}.email, properties: {SR}.properties }}] }}'
                ),
            ),
            [1980, 200],
        ),
        # company first, contact second: HubSpot's own "create a company for every new email domain" setting
        # then finds this company and links to it instead of making a duplicate (seen live 22 Nov)
        (
            switch(
                "Company action",
                f"={{{{ {SR}.company_action }}}}",
                ["create", "update", "link"],
                "none",
            ),
            [1540, 200],
        ),
        (
            hubspot(
                "Create company",
                "POST",
                f"{API}/crm/v3/objects/companies",
                j(f"{{ properties: {SR}.company.properties }}"),
            ),
            [1760, 60],
        ),
        (
            hubspot(
                "Update company",
                "PATCH",
                f"={API}/crm/v3/objects/companies/{{{{ {SR}.company.id }}}}",
                j(f"{{ properties: {SR}.company.properties }}"),
            ),
            [1760, 220],
        ),
        (if_true("Has a company?", f"={{{{ Boolean({COMPANY_ID}) }}}}"), [2200, 200]),
        (
            hubspot(
                "Link contact to company",
                "PUT",
                f"={API}/crm/v4/objects/contact/{{{{ {CONTACT_ID} }}}}/associations/default/company/{{{{ {COMPANY_ID} }}}}",
            ),
            [2420, 140],
        ),
        (if_true("Needs a deal?", f"={{{{ {SR}.needs_deal }}}}"), [2640, 200]),
        (code("Prepare deal", PREPARE_DEAL_JS), [2860, 100]),
        (
            hubspot(
                "Create deal", "POST", f"{API}/crm/v3/objects/deals", j("$json.body")
            ),
            [3080, 100],
        ),
        (if_true("Needs a task?", f"={{{{ {SR}.needs_task }}}}"), [3300, 200]),
        (
            hubspot(
                "Create task",
                "POST",
                f"{API}/crm/v3/objects/tasks",
                j(
                    f'{{ properties: {SR}.task, associations: [{{ to: {{ id: {CONTACT_ID} }}, types: [{{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 204 }}] }}] }}'
                ),
            ),
            [3520, 100],
        ),
        (code("Build response", RESPONSE_JS), [3740, 200]),
        (respond("Respond routed", j("$json")), [3960, 200]),
    ]
    edges = [
        ("Form submission", 0, "Check key"),
        ("Check key", 0, "Key ok?"),
        ("Key ok?", 0, "Check input"),
        ("Key ok?", 1, "Respond 401"),
        ("Check input", 0, "Valid?"),
        ("Valid?", 0, "Find contact"),
        ("Valid?", 1, "Respond 400"),
        ("Find contact", 0, "Existing contact?"),
        ("Existing contact?", 0, "Contact deals"),
        ("Existing contact?", 1, "Find company"),
        ("Contact deals", 0, "Deal stages"),
        ("Deal stages", 0, "Find company"),
        ("Find company", 0, "Get owner"),
        ("Get owner", 0, "Score and route"),
        ("Score and route", 0, "Company action"),
        ("Company action", 0, "Create company"),
        ("Company action", 1, "Update company"),
        ("Company action", 2, "Upsert contact"),
        ("Company action", 3, "Upsert contact"),
        ("Create company", 0, "Upsert contact"),
        ("Update company", 0, "Upsert contact"),
        ("Upsert contact", 0, "Has a company?"),
        ("Has a company?", 0, "Link contact to company"),
        ("Has a company?", 1, "Needs a deal?"),
        ("Link contact to company", 0, "Needs a deal?"),
        ("Needs a deal?", 0, "Prepare deal"),
        ("Needs a deal?", 1, "Needs a task?"),
        ("Prepare deal", 0, "Create deal"),
        ("Create deal", 0, "Needs a task?"),
        ("Needs a task?", 0, "Create task"),
        ("Needs a task?", 1, "Build response"),
        ("Create task", 0, "Build response"),
        ("Build response", 0, "Respond routed"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


PROPS = [
    (
        "contacts",
        {
            "name": "routed_to",
            "label": "Routed to",
            "type": "enumeration",
            "fieldType": "select",
            "groupName": "contactinformation",
            "options": [
                {"label": q, "value": q, "displayOrder": i}
                for i, q in enumerate(QUEUES)
            ],
        },
    ),
    (
        "contacts",
        {
            "name": "lead_score",
            "label": "Lead score",
            "type": "number",
            "fieldType": "number",
            "groupName": "contactinformation",
        },
    ),
    (
        "contacts",
        {
            "name": "routing_reason",
            "label": "Routing reason",
            "type": "string",
            "fieldType": "textarea",
            "groupName": "contactinformation",
        },
    ),
    (
        "contacts",
        {
            "name": "last_submission_id",
            "label": "Last form submission ID",
            "type": "string",
            "fieldType": "text",
            "groupName": "contactinformation",
        },
    ),
    *(
        (
            "contacts",
            {
                "name": name,
                "label": name.replace("_", " ").capitalize().replace(" at", " date"),
                "type": "datetime" if name.endswith("_at") else "string",
                "fieldType": "date" if name.endswith("_at") else "text",
                "groupName": "contactinformation",
            },
        )
        for name in TOUCH_PROPS
    ),
    (
        "contacts",
        {
            "name": "minutes_to_first_touch",
            "label": "Minutes to first touch",
            "description": "Minutes from the routing task being opened (the form submission) to a rep completing it. Written by the SLA watchdog.",
            "type": "number",
            "fieldType": "number",
            "groupName": "contactinformation",
        },
    ),
    # feature 6: rep accept / reject
    (
        "contacts",
        {
            "name": "rep_decision",
            "label": "Rep decision",
            "description": "accept or reject, written by the rep decision workflow. The latest decision wins.",
            "type": "enumeration",
            "fieldType": "select",
            "groupName": "contactinformation",
            "options": [
                {"label": d, "value": d, "displayOrder": i}
                for i, d in enumerate(["accept", "reject"])
            ],
        },
    ),
    (
        "contacts",
        {
            "name": "rejection_reason",
            "label": "Rejection reason",
            "type": "enumeration",
            "fieldType": "select",
            "groupName": "contactinformation",
            "options": [
                {"label": r, "value": r, "displayOrder": i}
                for i, r in enumerate(REJECT_REASONS)
            ],
        },
    ),
    *(
        (
            "contacts",
            {
                "name": name,
                "label": label,
                "type": "datetime",
                "fieldType": "date",
                "groupName": "contactinformation",
            },
        )
        for name, label in (
            ("accepted_at", "Accepted at"),
            ("rejected_at", "Rejected at"),
        )
    ),
    (
        "contacts",
        {
            "name": "recycle_date",
            "label": "Recycle date",
            "description": "When a lead rejected to nurture is due to be looked at again.",
            "type": "date",
            "fieldType": "date",
            "groupName": "contactinformation",
        },
    ),
    (
        "contacts",
        {
            "name": "decision_queue",
            "label": "Decision queue",
            "description": "The queue the lead was in when the rep accepted or rejected it.",
            "type": "enumeration",
            "fieldType": "select",
            "groupName": "contactinformation",
            "options": [
                {"label": q, "value": q, "displayOrder": i}
                for i, q in enumerate(QUEUES)
            ],
        },
    ),
    (
        "contacts",
        {
            "name": "decision_note",
            "label": "Decision note",
            "type": "string",
            "fieldType": "textarea",
            "groupName": "contactinformation",
        },
    ),
    # feature 7: data hygiene
    *(
        (
            "contacts",
            {
                "name": name,
                "label": label,
                "description": desc,
                "type": "enumeration",
                "fieldType": "select",
                "groupName": "contactinformation",
                "options": [
                    {"label": v, "value": v, "displayOrder": i}
                    for i, v in enumerate(values)
                ],
            },
        )
        for name, label, desc, values in (
            (
                "title_seniority",
                "Seniority (from title)",
                "Mapped from the job title by the nightly data-hygiene job.",
                SENIORITIES,
            ),
            (
                "title_function",
                "Function (from title)",
                "Mapped from the job title by the nightly data-hygiene job.",
                FUNCTIONS,
            ),
        )
    ),
    (
        "contacts",
        {
            "name": "recycled_at",
            "label": "Recycled at",
            "description": "When the data-hygiene job moved this lead from nurture back to sdr on its recycle date.",
            "type": "datetime",
            "fieldType": "date",
            "groupName": "contactinformation",
        },
    ),
    # outbound reply hand-off: 12 contact fields (no company field). fields.md has a row for each.
    *(
        (
            "contacts",
            {
                "name": name,
                "label": label,
                "description": desc,
                "type": typ,
                "fieldType": field_type,
                "groupName": "contactinformation",
            }
            | (
                {
                    "options": [
                        {"label": v, "value": v, "displayOrder": i}
                        for i, v in enumerate(values)
                    ]
                }
                if values
                else {}
            ),
        )
        for name, label, desc, typ, field_type, values in (
            ("handoff_source", "Hand-off source", "agency on every contact the outbound agency handed over.",
             "enumeration", "select", ["agency"]),
            ("agency_reply_log", "Agency reply log", "One line per stored reply: reply_id|received|campaign|label, newest last, 200 lines kept.",
             "string", "textarea", None),
            ("handoff_id", "Hand-off id", "The reply_id that opened the latest hand-off.",
             "string", "text", None),
            ("handoff_status", "Hand-off status", "open while the rep owes an answer and outcome; closed once the outcome is recorded.",
             "enumeration", "select", ["open", "closed"]),
            ("handoff_queue", "Hand-off queue", "The queue the latest hand-off went to.",
             "enumeration", "select", HANDOFF_QUEUES),
            ("handoff_campaign", "Hand-off campaign", "Campaign of the latest hand-off.",
             "string", "text", None),
            ("handoff_note_id", "Hand-off note id", "HubSpot id of the latest hand-off's thread note.",
             "string", "text", None),
            ("minutes_to_first_answer", "Minutes to first answer", "Whole minutes from the reply to the rep completing the hand-off task. Written by the SLA watchdog.",
             "number", "number", None),
            ("handoff_outcome", "Hand-off outcome", "What came of the latest hand-off, recorded by the rep.",
             "enumeration", "select", HANDOFF_OUTCOMES),
            ("handoff_outcome_reason", "Hand-off outcome reason", "Free text, 500 characters.",
             "string", "text", None),
            ("handoff_outcome_at", "Hand-off outcome at", "When the outcome was recorded.",
             "datetime", "date", None),
        )
    ),
    (
        "contacts",
        {
            "name": "agency_do_not_contact",
            "label": "Agency do not contact",
            "description": "true after a negative or unsubscribe reply to the outbound agency.",
            "type": "bool",
            "fieldType": "booleancheckbox",
            "groupName": "contactinformation",
            "options": [
                {"label": "Yes", "value": "true", "displayOrder": 0},
                {"label": "No", "value": "false", "displayOrder": 1},
            ],
        },
    ),
    # feature 10: where a contact's buying role (HubSpot's own hs_buying_role, which needs no create) came from, and why
    (
        "contacts",
        {
            "name": "buying_role_source",
            "label": "Buying role source",
            "description": "Who set hs_buying_role: title_rule or behaviour (the nightly committee job's guess), rep (a person; the job never overwrites it) or enrichment (the coverage job, on a contact it created; also never overwritten).",
            "type": "enumeration",
            "fieldType": "select",
            "groupName": "contactinformation",
            "options": [
                {"label": v, "value": v, "displayOrder": i}
                for i, v in enumerate(BUYING_ROLE_SOURCES)
            ],
        },
    ),
    (
        "contacts",
        {
            "name": "buying_role_reason",
            "label": "Buying role reason",
            "description": "Why the committee job guessed this role, or when a rep set it. Its first sentence is how the job notices a role changed by hand.",
            "type": "string",
            "fieldType": "textarea",
            "groupName": "contactinformation",
        },
    ),
    (
        "companies",
        {
            "name": "account_queue",
            "label": "Account queue",
            "type": "enumeration",
            "fieldType": "select",
            "groupName": "companyinformation",
            "options": [
                {"label": q, "value": q, "displayOrder": i}
                for i, q in enumerate(QUEUES[:3])
            ],
        },
    ),
    # feature 11: account coverage. Seats, email status, reporting lines, job change and targeting on the contact; the target
    # account flag and an AE's fill request on the company. fields.md has a row for each.
    *(
        (
            "contacts",
            {
                "name": name,
                "label": label,
                "description": desc,
                "type": typ,
                "fieldType": field_type,
                "groupName": "contactinformation",
            }
            | (
                {
                    "options": [
                        {"label": v, "value": v, "displayOrder": i}
                        for i, v in enumerate(values)
                    ]
                }
                if values
                else {}
            ),
        )
        for name, label, desc, typ, field_type, values in (
            (
                "committee_seat",
                "Committee seat",
                "The seats this person holds at their target account (seats.json). Written by the coverage job, or by a rep (then the job never touches it).",
                "enumeration",
                "checkbox",
                SEAT_IDS,
            ),
            (
                "committee_seat_source",
                "Committee seat source",
                "Who set committee_seat: title_rule or enrichment (the coverage job) or rep (a person; the job never overwrites it).",
                "enumeration",
                "select",
                SEAT_SOURCES,
            ),
            (
                "email_status",
                "Email status",
                "The verifier's answer for the work email. Verified = valid and checked within 90 days; catch_all counts as unverified.",
                "enumeration",
                "select",
                EMAIL_STATUSES,
            ),
            (
                "email_checked_at",
                "Email checked at",
                "When the work email was last checked. The coverage job rechecks seat holders older than 90 days, oldest first.",
                "datetime",
                "date",
                None,
            ),
            (
                "reports_to_email",
                "Reports to (email)",
                "The manager's email, kept only when the manager is a contact at the same company. The AE page draws the org chart from it.",
                "string",
                "text",
                None,
            ),
            (
                "job_change",
                "Job change",
                "left: the people provider says this person works elsewhere now. The contact stays at the old company as the record.",
                "enumeration",
                "select",
                ["left"],
            ),
            (
                "former_seat",
                "Former seat",
                "The seats this person held when they left.",
                "enumeration",
                "checkbox",
                SEAT_IDS,
            ),
            (
                "targeting",
                "Targeting",
                "abm, sequence, signals for a verified seat holder; signals only when the email is not verified. Written after its event posts.",
                "enumeration",
                "checkbox",
                TARGETS,
            ),
            (
                "targeting_event_at",
                "Targeting event at",
                "When the coverage job last posted this person's targeting event.",
                "datetime",
                "date",
                None,
            ),
        )
    ),
    (
        "companies",
        {
            "name": TARGET_FIELD,
            "label": "Target account (ABM)",
            "description": "A demo company the coverage job keeps three seats filled at. Chosen, never inherited from ownership.",
            "type": "bool",
            "fieldType": "booleancheckbox",
            "groupName": "companyinformation",
            "options": [
                {"label": "Yes", "value": "true", "displayOrder": 0},
                {"label": "No", "value": "false", "displayOrder": 1},
            ],
        },
    ),
    (
        "companies",
        {
            "name": "coverage_requested",
            "label": "Coverage requested",
            "description": "Seats an AE asked to be filled (rep decision webhook). The coverage job fills them first and clears each once it is filled.",
            "type": "enumeration",
            "fieldType": "checkbox",
            "groupName": "companyinformation",
            "options": [
                {"label": v, "value": v, "displayOrder": i}
                for i, v in enumerate(SEAT_IDS)
            ],
        },
    ),
]


PORTAL_CHECK_JS = """
const r = (n) => $(n).first().json;
const role = r('Read buying role field');
const b = role.body || {};
const labels = (n) => ({ status: r(n).statusCode, results: ((r(n).body || {}).results || []).map((x) => ({ category: x.category, typeId: x.typeId, label: x.label ?? null })) });
return [{ json: {
  buying_role: { status: role.statusCode, name: b.name ?? null, type: b.type ?? null, fieldType: b.fieldType ?? null, hubspotDefined: b.hubspotDefined ?? null,
    readOnlyValue: b.modificationMetadata?.readOnlyValue ?? null, options: (b.options || []).map((o) => ({ value: o.value, label: o.label, hidden: o.hidden })) },
  deal_contact_labels: labels('Read deal-contact labels'),
  task_deal_labels: labels('Read task-deal labels'),
  target_account: ((t) => ({ status: t.statusCode, exists: t.statusCode === 200, name: (t.body || {}).name ?? null, type: (t.body || {}).type ?? null,
    fieldType: (t.body || {}).fieldType ?? null, hubspotDefined: (t.body || {}).hubspotDefined ?? null,
    readOnlyValue: (t.body || {}).modificationMetadata?.readOnlyValue ?? null }))(r('Read target account field')),
} }];
"""


def setup_nodes() -> tuple[list[dict], dict]:
    defs = json.dumps([{"objectType": o, "def": d} for o, d in PROPS])
    updates = json.dumps(
        [
            {"name": d["name"], "options": d["options"]}
            for o, d in PROPS
            # buying_role_source gained enrichment (feature 11) after it was created live
            if o == "contacts" and d["name"] in ("routed_to", "decision_queue", "buying_role_source")
        ]
    )
    nodes = [
        (
            {
                "name": "Run once",
                "type": "n8n-nodes-base.manualTrigger",
                "typeVersion": 1,
                "parameters": {},
            },
            [0, 0],
        ),
        (
            code("Property definitions", f"return {defs}.map(p => ({{ json: p }}));"),
            [220, 0],
        ),
        (
            hubspot(
                "Create property",
                "POST",
                "={{ 'https://api.hubapi.com/crm/v3/properties/' + $json.objectType }}",
                j("$json.def"),
                never_error=True,
            ),
            [440, 0],
        ),
        # a create on a field that already exists fails (409, never-error) and leaves its old options:
        # the selects that gained sales_manager and agency get the full new option list by a PATCH
        (code("Option updates", f"return {updates}.map(u => ({{ json: u }}));"), [660, 0]),
        (
            hubspot(
                "Update options",
                "PATCH",
                f"={{{{ '{API}/crm/v3/properties/contacts/' + $json.name }}}}",
                j("{ options: $json.options }"),
                never_error=True,
            ),
            [880, 0],
        ),
        # feature 10: read-only portal check, run before the committee relies on them: HubSpot's own buying role field
        # (exists? which values? writable by the API?) and the association labels between deals, contacts and tasks
        (
            hubspot(
                "Read buying role field",
                "GET",
                f"{API}/crm/v3/properties/contacts/hs_buying_role",
                never_error=True,
            ),
            [220, 300],
        ),
        (
            hubspot(
                "Read deal-contact labels",
                "GET",
                f"{API}/crm/v4/associations/deals/contacts/labels",
                never_error=True,
            ),
            [440, 300],
        ),
        (
            hubspot(
                "Read task-deal labels",
                "GET",
                f"{API}/crm/v4/associations/tasks/deals/labels",
                never_error=True,
            ),
            [660, 300],
        ),
        # feature 11: does this portal have HubSpot's own target-account flag? (read only; builder call 3 in the coverage plan)
        (
            hubspot(
                "Read target account field",
                "GET",
                f"{API}/crm/v3/properties/companies/hs_is_target_account",
                never_error=True,
            ),
            [880, 300],
        ),
        (code("Portal check", PORTAL_CHECK_JS), [1100, 300]),
    ]
    edges = [
        ("Run once", 0, "Property definitions"),
        ("Run once", 0, "Read buying role field"),
        ("Property definitions", 0, "Create property"),
        ("Create property", 0, "Option updates"),
        ("Option updates", 0, "Update options"),
        ("Read buying role field", 0, "Read deal-contact labels"),
        ("Read deal-contact labels", 0, "Read task-deal labels"),
        ("Read task-deal labels", 0, "Read target account field"),
        ("Read target account field", 0, "Portal check"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


# ---------- reset: archive the demo records so the live replay can start clean ----------
# Matches only the exact emails and domains in leads.csv, hygiene-leads.csv, funnel-leads.csv, handoff-replies.csv, committee-leads.csv,
# coverage-leads.csv and people-fixture.csv (all on reserved
# example.com subdomains, or a made-up not.a.real.lead.* gmail.com address) plus the smoke lead. Deals, tasks and notes linked to
# those contacts go too. Searches go 100 emails / 30 domains at a time, so the 300 funnel leads fit in one run.
# HubSpot archive = recycle bin, restorable for 90 days.
SMOKE = {
    "email": "sam@smoketest-demo.example.com",
    "domain": "smoketest-demo.example.com",
}
DEMO_CSVS = (
    "leads.csv",
    "hygiene-leads.csv",  # feature 7's extra messy leads
    "funnel-leads.csv",  # feature 8's 300 synthetic leads (funnel_data.js)
    "handoff-replies.csv",  # outbound hand-off's 24 seeded replies (their notes are archived through the contacts)
    "committee-leads.csv",  # buying committee's 10 leads at 4 made-up companies (its tasks go with the deal's form contact)
    "coverage-leads.csv",  # account coverage's 5 leads at 2 more made-up companies
    "people-fixture.csv",  # every person the fixture people provider knows: the coverage job may create any valid one of them
)

DEMO_SEARCHES_JS = """
const recs = __RECS__;
const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const search = (objectType, prop, values) => ({ json: { objectType, prop, values,
  body: { filterGroups: [{ filters: [{ propertyName: prop, operator: 'IN', values }] }], properties: [prop], limit: 100 } } });
return [...chunk(recs.emails, 100).map((v) => search('contacts', 'email', v)), ...chunk(recs.domains, 30).map((v) => search('companies', 'domain', v))];
"""

# guard: every record found must carry one of the exact demo emails / domains asked for, and be on example.com; else stop
FOUND_JS = r"""
const asked = $('Demo records').all().map((i) => i.json);
const found = { contacts: new Set(), companies: new Set() };
let more = false;
$('Find demo records').all().forEach((it, i) => {
  const a = asked[i];
  const r = it.json;
  if (r.statusCode !== 200) throw new Error(`Find demo records (${a.objectType}): HubSpot answered ${r.statusCode}`);
  const want = new Set(a.values);
  for (const x of r.body.results || []) {
    const v = String(x.properties?.[a.prop] || '').trim().toLowerCase();
    // contacts: one of the exact demo emails (L02's made-up gmail.com address included); companies: also on example.com
    if (!want.has(v) || (a.objectType === 'companies' && !/(^|\.)example\.com$/.test(v))) throw new Error(`reset found a record outside the demo list (${a.objectType} ${x.id}): stopped, nothing archived`);
    found[a.objectType].add(String(x.id));
  }
  if (Number(r.body.total || 0) > (r.body.results || []).length) more = true;
});
const contacts = [...found.contacts];
const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const link_reads = chunk(contacts, 100).flatMap((ids) => ['deals', 'tasks', 'notes'].map((to) => ({ to, inputs: ids.map((id) => ({ id })) })));
return [{ json: { contacts, companies: [...found.companies], more, link_reads } }];
"""

LINK_READS_JS = """
return $('Found').first().json.link_reads.map((r) => ({ json: r }));
"""

PLAN_ARCHIVE_JS = """
const f = $('Found').first().json;
const linked = { deals: new Set(), tasks: new Set(), notes: new Set() };
if ($('Read links').isExecuted) {
  const plans = $('Link reads').all().map((i) => i.json);
  $('Read links').all().forEach((it, i) => {
    const r = it.json;
    if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`Read links: HubSpot answered ${r.statusCode}`);
    for (const x of (r.body || {}).results || []) for (const t of x.to || []) linked[plans[i].to].add(String(t.toObjectId));
  });
}
const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const plan = { contacts: f.contacts, companies: f.companies, deals: [...linked.deals], tasks: [...linked.tasks], notes: [...linked.notes] };
const batches = Object.entries(plan).flatMap(([objectType, ids]) => chunk(ids, 100).map((part) => ({ objectType, ids: part })));
return [{ json: { counts: Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, v.length])), batches, more: f.more } }];
"""

ARCHIVE_BATCHES_JS = """
return $('Plan archive').first().json.batches.map((b) => ({ json: b }));
"""

SUMMARY_JS = """
const p = $('Plan archive').first().json;
const statuses = $('Archive').isExecuted ? $('Archive').all().map((i, n) => ({ objectType: $('Archive batches').all()[n].json.objectType, status: i.json.statusCode })) : [];
const failed = statuses.filter((s) => s.status !== 204 && s.status !== 200);
return [{ json: { archived: p.counts, batches: statuses.length, failed, more: p.more,
  summary: `Reset: archived ${Object.entries(p.counts).map(([k, v]) => `${v} ${k}`).join(', ')}${failed.length ? `; ${failed.length} batches FAILED` : ''}${p.more ? '; more demo records remain: run reset again' : ''}.` } }];
"""


def demo_records() -> dict:
    import csv

    rows = []
    for name in DEMO_CSVS:
        with (HERE / name).open(encoding="utf-8") as f:
            rows += list(csv.DictReader(f))
    emails = sorted({r["email"].strip().lower() for r in rows} | {SMOKE["email"]})
    domains = {(r["domain"] or r["email"].split("@")[1]).strip().lower() for r in rows}
    domains = sorted(
        (domains | {SMOKE["domain"]})
        - {"gmail.com", "yahoo.com", "outlook.com", "hotmail.com"}
    )
    assert all(d.endswith("example.com") for d in domains), (
        "reset may only touch example.com demo domains"
    )
    assert all(
        e.split("@")[1] in domains
        or e.split("@")[1] in {"gmail.com", "yahoo.com", "outlook.com", "hotmail.com"}
        for e in emails
    )
    return {"emails": emails, "domains": domains}


def reset_nodes() -> tuple[list[dict], list]:
    recs = json.dumps(demo_records())
    nodes = [
        (
            {
                "name": "Run reset",
                "type": "n8n-nodes-base.manualTrigger",
                "typeVersion": 1,
                "parameters": {},
            },
            [0, 0],
        ),
        (code("Demo records", DEMO_SEARCHES_JS.replace("__RECS__", recs)), [220, 0]),
        (
            hubspot(
                "Find demo records",
                "POST",
                "={{ 'https://api.hubapi.com/crm/v3/objects/' + $json.objectType + '/search' }}",
                j("$json.body"),
                never_error=True,
                pace_ms=250,
            ),
            [440, 0],
        ),
        (code("Found", FOUND_JS), [660, 0]),
        (if_true("Any demo contacts?", "={{ $json.link_reads.length > 0 }}"), [880, 0]),
        (code("Link reads", LINK_READS_JS), [1100, -100]),
        (
            hubspot(
                "Read links",
                "POST",
                "={{ 'https://api.hubapi.com/crm/v4/associations/contacts/' + $json.to + '/batch/read' }}",
                j("{ inputs: $json.inputs }"),
                never_error=True,
                pace_ms=150,
            ),
            [1320, -100],
        ),
        (code("Plan archive", PLAN_ARCHIVE_JS), [1540, 0]),
        (if_true("Anything to archive?", "={{ $json.batches.length > 0 }}"), [1760, 0]),
        (code("Archive batches", ARCHIVE_BATCHES_JS), [1980, -100]),
        (
            hubspot(
                "Archive",
                "POST",
                "={{ 'https://api.hubapi.com/crm/v3/objects/' + $json.objectType + '/batch/archive' }}",
                j("{ inputs: $json.ids.map(id => ({ id })) }"),
                never_error=True,
                pace_ms=150,
            ),
            [2200, -100],
        ),
        (code("Summary", SUMMARY_JS), [2420, 0]),
    ]
    edges = [
        ("Run reset", 0, "Demo records"),
        ("Demo records", 0, "Find demo records"),
        ("Find demo records", 0, "Found"),
        ("Found", 0, "Any demo contacts?"),
        ("Any demo contacts?", 0, "Link reads"),
        ("Any demo contacts?", 1, "Plan archive"),
        ("Link reads", 0, "Read links"),
        ("Read links", 0, "Plan archive"),
        ("Plan archive", 0, "Anything to archive?"),
        ("Anything to archive?", 0, "Archive batches"),
        ("Anything to archive?", 1, "Summary"),
        ("Archive batches", 0, "Archive"),
        ("Archive", 0, "Summary"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


# ---------- feature 5: SLA watchdog + speed to lead ----------
# Hourly schedule (left OFF) + a test webhook that is only ever run as a manual execution while the workflow is inactive.
# Test body: { now } moves the clock, { complete_task_ids } marks tasks done, { read_task_ids } reads tasks back.
RUN = '$("Run settings").first().json'
HO_PLAN = '$("Plan hand-offs").first().json'
TASK_PROPS = [
    "hs_task_subject",
    "hs_task_status",
    "hs_task_priority",
    "hs_task_body",
    "hs_timestamp",
    "hs_createdate",
    "hs_task_completion_date",
]

RUN_SETTINGS_JS = """
const body = $('Test run').isExecuted ? ($('Test run').first().json.body || {}) : {};
return [{ json: runSettings(body, Date.now()) }];
"""

COLLECT_JS = """
const run = $('Run settings').first().json;
const found = (node) => ($(node).isExecuted ? $(node).first().json.results || [] : []).map((t) => String(t.id));
const ids = run.mode === 'read' ? run.read_task_ids : [...found('Find open tasks'), ...found('Find completed tasks')];
return [{ json: { ids: [...new Set(ids)].slice(0, 100) } }];
"""

WATCH_SUMMARY_JS = """
const run = $('Run settings').first().json;
if (run.mode === 'complete') {
  const res = $('Complete tasks').first().json;
  const done = (res.results || []).map((t) => String(t.id));
  return [{ json: { mode: 'complete', summary: `SLA watchdog test: marked ${done.length} tasks completed`, completed_task_ids: done } }];
}
const p = $('Plan').first().json;
return [{ json: { ...p, wrote: { tasks: $('Update tasks').isExecuted, contacts: $('Update contacts').isExecuted }, handoff: $('Plan hand-offs').first().json } }];
"""


def watchdog_nodes() -> tuple[list[dict], list]:
    open_search = j(
        '{ filterGroups: [{ filters: [{ propertyName: "hs_task_status", operator: "NEQ", value: "COMPLETED" },'
        f' {{ propertyName: "hs_timestamp", operator: "LT", value: String({RUN}.now) }}] }}],'
        f' properties: {json.dumps(TASK_PROPS)}, sorts: [{{ propertyName: "hs_timestamp", direction: "DESCENDING" }}], limit: 50 }}'
    )
    done_search = j(
        '{ filterGroups: [{ filters: [{ propertyName: "hs_task_status", operator: "EQ", value: "COMPLETED" },'
        f' {{ propertyName: "hs_task_completion_date", operator: "GTE", value: String({RUN}.completed_since) }}] }}],'
        f' properties: {json.dumps(TASK_PROPS)}, sorts: [{{ propertyName: "hs_task_completion_date", direction: "DESCENDING" }}], limit: 50 }}'
    )
    ids = '$("Collect tasks").first().json.ids'
    nodes = [
        (
            {
                "name": "Every hour",
                "type": "n8n-nodes-base.scheduleTrigger",
                "typeVersion": 1.2,
                "parameters": {
                    "rule": {"interval": [{"field": "hours", "hoursInterval": 1}]}
                },
            },
            [0, 100],
        ),
        (
            {
                "name": "Test run",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {
                    "httpMethod": "POST",
                    "path": "inbound-sla-watchdog-test",
                    "responseMode": "lastNode",
                    "options": {},
                },
            },
            [0, 300],
        ),
        (
            code(
                "Run settings",
                sla_code().split("\n// ---- n8n glue")[0] + RUN_SETTINGS_JS,
            ),
            [220, 200],
        ),
        (
            switch("Mode", f"={{{{ {RUN}.mode }}}}", ["complete", "read"], "watch"),
            [440, 200],
        ),
        (
            hubspot(
                "Complete tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/update",
                j(
                    f'{{ inputs: {RUN}.complete_task_ids.map(id => ({{ id, properties: {{ hs_task_status: "COMPLETED" }} }})) }}'
                ),
            ),
            [660, 0],
        ),
        (
            hubspot(
                "Find open tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/search",
                open_search,
            ),
            [660, 400],
        ),
        (
            hubspot(
                "Find completed tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/search",
                done_search,
            ),
            [880, 400],
        ),
        (code("Collect tasks", COLLECT_JS), [1100, 200]),
        (if_true("Any tasks?", f"={{{{ {ids}.length > 0 }}}}"), [1320, 200]),
        (
            hubspot(
                "Read tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/read",
                j(
                    f"{{ properties: {json.dumps(TASK_PROPS)}, inputs: {ids}.map(id => ({{ id }})) }}"
                ),
            ),
            [1540, 100],
        ),
        (
            hubspot(
                "Contacts of tasks",
                "POST",
                f"{API}/crm/v4/associations/tasks/contacts/batch/read",
                j(f"{{ inputs: {ids}.map(id => ({{ id }})) }}"),
                never_error=True,
            ),
            [1760, 100],
        ),
        (
            hubspot(
                "Read contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/read",
                j(
                    '{ properties: ["email", "createdate", "minutes_to_first_touch", "handoff_id", "minutes_to_first_answer"], inputs:[...new Set(((($("Contacts of tasks").first().json.body || {}).results) || [])'
                    ".flatMap(r => (r.to || []).map(t => String(t.toObjectId))))].map(id => ({ id })) }"
                ),
                never_error=True,
            ),
            [1980, 100],
        ),
        (code("Plan", sla_code()), [2200, 200]),
        (
            if_true(
                "Task updates?", '={{ $("Plan").first().json.task_updates.length > 0 }}'
            ),
            [2420, 200],
        ),
        (
            hubspot(
                "Update tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/update",
                j('{ inputs: $("Plan").first().json.task_updates }'),
            ),
            [2640, 100],
        ),
        (
            if_true(
                "Contact updates?",
                '={{ $("Plan").first().json.contact_updates.length > 0 }}',
            ),
            [2860, 200],
        ),
        (
            hubspot(
                "Update contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/update",
                j('{ inputs: $("Plan").first().json.contact_updates }'),
            ),
            [3080, 100],
        ),
        # the outbound hand-offs: same reads, own plan; the manager task is created before the rep task gets its marker,
        # so a run that dies in between repeats an escalation rather than losing one
        (code("Plan hand-offs", handoff_code("handoff_sla_glue.js")), [3300, 200]),
        (if_true("Manager tasks?", f"={{{{ {HO_PLAN}.task_creates.length > 0 }}}}"), [3520, 200]),
        (
            hubspot(
                "Create manager tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/create",
                j(
                    f"{{ inputs: {HO_PLAN}.task_creates.map(t => t.contact_id ? {{ properties: t.properties,"
                    ' associations: [{ to: { id: t.contact_id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 204 }] }] }'
                    " : { properties: t.properties }) }"
                ),
            ),
            [3740, 100],
        ),
        (if_true("Hand-off task updates?", f"={{{{ {HO_PLAN}.task_updates.length > 0 }}}}"), [3960, 200]),
        (
            hubspot(
                "Update hand-off tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/update",
                j(f"{{ inputs: {HO_PLAN}.task_updates }}"),
            ),
            [4180, 100],
        ),
        (if_true("Hand-off contact updates?", f"={{{{ {HO_PLAN}.contact_updates.length > 0 }}}}"), [4400, 200]),
        (
            hubspot(
                "Update hand-off contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/update",
                j(f"{{ inputs: {HO_PLAN}.contact_updates }}"),
            ),
            [4620, 100],
        ),
        (code("Summary", WATCH_SUMMARY_JS), [4840, 200]),
    ]
    edges = [
        ("Every hour", 0, "Run settings"),
        ("Test run", 0, "Run settings"),
        ("Run settings", 0, "Mode"),
        ("Mode", 0, "Complete tasks"),
        ("Mode", 1, "Collect tasks"),
        ("Mode", 2, "Find open tasks"),
        ("Complete tasks", 0, "Summary"),
        ("Find open tasks", 0, "Find completed tasks"),
        ("Find completed tasks", 0, "Collect tasks"),
        ("Collect tasks", 0, "Any tasks?"),
        ("Any tasks?", 0, "Read tasks"),
        ("Any tasks?", 1, "Plan"),
        ("Read tasks", 0, "Contacts of tasks"),
        ("Contacts of tasks", 0, "Read contacts"),
        ("Read contacts", 0, "Plan"),
        ("Plan", 0, "Task updates?"),
        ("Task updates?", 0, "Update tasks"),
        ("Task updates?", 1, "Contact updates?"),
        ("Update tasks", 0, "Contact updates?"),
        ("Contact updates?", 0, "Update contacts"),
        ("Contact updates?", 1, "Plan hand-offs"),
        ("Update contacts", 0, "Plan hand-offs"),
        ("Plan hand-offs", 0, "Manager tasks?"),
        ("Manager tasks?", 0, "Create manager tasks"),
        ("Manager tasks?", 1, "Hand-off task updates?"),
        ("Create manager tasks", 0, "Hand-off task updates?"),
        ("Hand-off task updates?", 0, "Update hand-off tasks"),
        ("Hand-off task updates?", 1, "Hand-off contact updates?"),
        ("Update hand-off tasks", 0, "Hand-off contact updates?"),
        ("Hand-off contact updates?", 0, "Update hand-off contacts"),
        ("Hand-off contact updates?", 1, "Summary"),
        ("Update hand-off contacts", 0, "Summary"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


# ---------- feature 6: rep accept / reject ----------
# POST /webhook/inbound-rep-decision { email | contact_id, decision, reason, note, dry_run }. Reads by id (not search),
# so a resend seconds later sees the first write. Writes deals and tasks first and the contact last: the contact's
# rep_decision is what makes a resend a no-op, so it is written only after everything else landed.
DECIDE = '$("Decide").first().json'
DECISION_CONTACT_PROPS = [
    "email",
    "firstname",
    "lastname",
    "company",
    "routed_to",
    "hs_lead_status",
    "lifecyclestage",
    "hubspot_owner_id",
    "rep_decision",
    "accepted_at",
    "rejected_at",
    "rejection_reason",
    "recycle_date",
    "decision_queue",
    "decision_note",
    "minutes_to_first_touch",
]
DEAL_PROPS = [
    "dealname",
    "dealstage",
    "pipeline",
    "amount",
    "closedate",
    "closed_lost_reason",
]
DECISION_TASK_PROPS = [
    "hs_task_subject",
    "hs_task_status",
    "hs_task_priority",
    "hs_task_body",
    "hs_timestamp",
    "hs_task_completion_date",
]

CHECK_DECISION_JS = """
return [{ json: validate($('Rep decision').first().json.body || {}) }];
"""

DECISION_RESPONSE_JS = """
const d = $('Decide').first().json;
const ran = (n) => $(n).isExecuted;
return [{ json: { ...d, written: {
  contact: ran('Update contact'),
  deals_closed: ran('Close deals') ? d.deal_updates.map((x) => x.id) : [],
  tasks_completed: ran('Complete tasks') ? d.task_updates.map((x) => x.id) : [],
  task_created: ran('Create SDR task') ? $('Create SDR task').first().json.id : null,
} } }];
"""


def assoc_inputs(kind: str, node: str = "Read contact") -> str:
    return (
        f'((($("{node}").first().json.body || {{}}).associations || {{}}).{kind} || {{ results: [] }})'
        ".results.map(a => ({ id: String(a.id) }))"
    )


# ---------- the rep's outcome for an outbound hand-off: its own branch of the rep decision webhook ----------
# POST /webhook/inbound-rep-decision { email | contact_id, handoff_id, outcome, reason, dry_run }. A body with handoff_id or
# outcome takes this branch; any other body takes the inbound accept / reject path, unchanged. Reads by id or email (not
# search); writes the rep task and the referral first and the contact last (its handoff_outcome makes a resend a no-op).
DOUT = '$("Decide outcome").first().json'
OUTCOME_CONTACT_PROPS = [
    "email",
    "firstname",
    "lastname",
    "company",
    "routed_to",
    "hubspot_owner_id",
    "handoff_source",
    "handoff_id",
    "handoff_status",
    "handoff_queue",
    "handoff_campaign",
    "handoff_outcome",
    "handoff_outcome_reason",
    "handoff_outcome_at",
]

CHECK_OUTCOME_JS = """
return [{ json: validateOutcome($('Rep decision').first().json.body || {}) }];
"""

OUTCOME_RESPONSE_JS = """
const d = $('Decide outcome').first().json;
const ran = (n) => $(n).isExecuted;
return [{ json: { ...d, written: {
  contact: ran('Update hand-off contact'),
  tasks_completed: ran('Complete hand-off tasks') ? d.task_updates.map((x) => x.id) : [],
  referral_task: ran('Create referral task') ? String($('Create referral task').first().json.id) : null,
} } }];
"""


def outcome_nodes() -> tuple[list[tuple[dict, list[int]]], list]:
    contact_url = (
        f"={{{{ '{API}/crm/v3/objects/contacts/' + encodeURIComponent($json.contact_id || $json.email)"
        " + '?' + ($json.contact_id ? '' : 'idProperty=email&')"
        f" + 'properties={','.join(OUTCOME_CONTACT_PROPS)}&associations=tasks' }}}}"
    )
    y = 800
    nodes = [
        (
            if_true(
                "Hand-off outcome?",
                "={{ Boolean($json.body && typeof $json.body === 'object'"
                " && ('handoff_id' in $json.body || 'outcome' in $json.body)) }}",
            ),
            [150, 680],
        ),
        (
            code(
                "Check outcome",
                handoff_code("handoff_outcome_glue.js").split("\n// ---- n8n glue")[0]
                + CHECK_OUTCOME_JS,
            ),
            [220, y],
        ),
        (if_true("Outcome valid?", "={{ $json.ok }}"), [440, y]),
        (
            respond(
                "Respond 400 outcome", j("{ status: 400, errors: $json.errors }"), 400
            ),
            [660, y + 200],
        ),
        (
            hubspot("Read hand-off contact", "GET", contact_url, never_error=True),
            [660, y],
        ),
        (
            hubspot(
                "Read hand-off tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/read",
                j(
                    f"{{ properties: {json.dumps(DECISION_TASK_PROPS)}, inputs: {assoc_inputs('tasks', 'Read hand-off contact')} }}"
                ),
                never_error=True,
            ),
            [880, y],
        ),
        (code("Decide outcome", handoff_code("handoff_outcome_glue.js")), [1100, y]),
        (if_true("Write outcome?", "={{ $json.write }}"), [1320, y]),
        (
            respond("Respond outcome", j("$json"), "={{ $json.status }}"),
            [1540, y + 200],
        ),
        (
            if_true(
                "Outcome task updates?", f"={{{{ {DOUT}.task_updates.length > 0 }}}}"
            ),
            [1540, y],
        ),
        (
            hubspot(
                "Complete hand-off tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/update",
                j(f"{{ inputs: {DOUT}.task_updates }}"),
            ),
            [1760, y - 100],
        ),
        (if_true("Referral?", f"={{{{ Boolean({DOUT}.new_task) }}}}"), [1980, y]),
        (
            hubspot(
                "Create referral task",
                "POST",
                f"{API}/crm/v3/objects/tasks",
                j(
                    f'{{ properties: {DOUT}.new_task, associations: [{{ to: {{ id: {DOUT}.contact_id }}, types: [{{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 204 }}] }}] }}'
                ),
            ),
            [2200, y - 100],
        ),
        (
            hubspot(
                "Update hand-off contact",
                "PATCH",
                f"={API}/crm/v3/objects/contacts/{{{{ {DOUT}.contact_id }}}}",
                j(f"{{ properties: {DOUT}.contact_update.properties }}"),
            ),
            [2420, y],
        ),
        (code("Build outcome response", OUTCOME_RESPONSE_JS), [2640, y]),
        (respond("Respond outcome recorded", j("$json")), [2860, y]),
    ]
    edges = [
        ("Hand-off outcome?", 0, "Check outcome"),
        ("Hand-off outcome?", 1, "Check decision"),
        ("Check outcome", 0, "Outcome valid?"),
        ("Outcome valid?", 0, "Read hand-off contact"),
        ("Outcome valid?", 1, "Respond 400 outcome"),
        ("Read hand-off contact", 0, "Read hand-off tasks"),
        ("Read hand-off tasks", 0, "Decide outcome"),
        ("Decide outcome", 0, "Write outcome?"),
        ("Write outcome?", 0, "Outcome task updates?"),
        ("Write outcome?", 1, "Respond outcome"),
        ("Outcome task updates?", 0, "Complete hand-off tasks"),
        ("Outcome task updates?", 1, "Referral?"),
        ("Complete hand-off tasks", 0, "Referral?"),
        ("Referral?", 0, "Create referral task"),
        ("Referral?", 1, "Update hand-off contact"),
        ("Create referral task", 0, "Update hand-off contact"),
        ("Update hand-off contact", 0, "Build outcome response"),
        ("Build outcome response", 0, "Respond outcome recorded"),
    ]
    return nodes, edges


def decision_nodes() -> tuple[list[dict], list]:
    contact_url = (
        "={{ 'https://api.hubapi.com/crm/v3/objects/contacts/' + encodeURIComponent($json.contact_id || $json.email)"
        " + '?' + ($json.contact_id ? '' : 'idProperty=email&')"
        f" + 'properties={','.join(DECISION_CONTACT_PROPS)}&associations=deals,tasks' }}}}"
    )
    out_nodes, out_edges = outcome_nodes()
    role_n, role_e = role_nodes()
    cov_n, cov_e = coverage_decision_nodes()
    # feature 10: a body that is not a hand-off outcome but has buying_role takes the role branch; any other, the inbound path
    out_edges = [("Hand-off outcome?", 1, "Buying role?") if e == ("Hand-off outcome?", 1, "Check decision") else e for e in out_edges]
    # feature 11: then a seat body, then a fill request; only what is left reaches the inbound path
    role_e = [("Buying role?", 1, "Seat?") if e == ("Buying role?", 1, "Check decision") else e for e in role_e]
    nodes = [
        (
            {
                "name": "Rep decision",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {
                    "httpMethod": "POST",
                    "path": "inbound-rep-decision",
                    "responseMode": "responseNode",
                    "options": {},
                },
            },
            [0, 300],
        ),
        *key_nodes(60, 300),
        (
            code(
                "Check decision",
                decision_code().split("\n// ---- n8n glue")[0] + CHECK_DECISION_JS,
            ),
            [220, 300],
        ),
        (if_true("Valid?", "={{ $json.ok }}"), [440, 300]),
        (
            respond("Respond 400", j("{ status: 400, errors: $json.errors }"), 400),
            [660, 500],
        ),
        (hubspot("Read contact", "GET", contact_url, never_error=True), [660, 200]),
        (
            hubspot(
                "Read deals",
                "POST",
                f"{API}/crm/v3/objects/deals/batch/read",
                j(
                    f"{{ properties: {json.dumps(DEAL_PROPS)}, inputs: {assoc_inputs('deals')} }}"
                ),
                never_error=True,
            ),
            [880, 200],
        ),
        (
            hubspot(
                "Read tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/read",
                j(
                    f"{{ properties: {json.dumps(DECISION_TASK_PROPS)}, inputs: {assoc_inputs('tasks')} }}"
                ),
                never_error=True,
            ),
            [1100, 200],
        ),
        (code("Decide", decision_code()), [1320, 200]),
        (if_true("Write?", "={{ $json.write }}"), [1540, 200]),
        (respond("Respond", j("$json"), "={{ $json.status }}"), [1760, 420]),
        (
            if_true("Deal updates?", f"={{{{ {DECIDE}.deal_updates.length > 0 }}}}"),
            [1760, 100],
        ),
        (
            hubspot(
                "Close deals",
                "POST",
                f"{API}/crm/v3/objects/deals/batch/update",
                j(f"{{ inputs: {DECIDE}.deal_updates }}"),
            ),
            [1980, 0],
        ),
        (
            if_true("Task updates?", f"={{{{ {DECIDE}.task_updates.length > 0 }}}}"),
            [2200, 100],
        ),
        (
            hubspot(
                "Complete tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/update",
                j(f"{{ inputs: {DECIDE}.task_updates }}"),
            ),
            [2420, 0],
        ),
        (
            if_true("New SDR task?", f"={{{{ Boolean({DECIDE}.new_task) }}}}"),
            [2640, 100],
        ),
        (
            hubspot(
                "Create SDR task",
                "POST",
                f"{API}/crm/v3/objects/tasks",
                j(
                    f'{{ properties: {DECIDE}.new_task, associations: [{{ to: {{ id: {DECIDE}.contact_id }}, types: [{{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 204 }}] }}] }}'
                ),
            ),
            [2860, 0],
        ),
        (
            hubspot(
                "Update contact",
                "PATCH",
                f"={API}/crm/v3/objects/contacts/{{{{ {DECIDE}.contact_id }}}}",
                j(f"{{ properties: {DECIDE}.contact_update.properties }}"),
            ),
            [3080, 100],
        ),
        (code("Build response", DECISION_RESPONSE_JS), [3300, 100]),
        (respond("Respond decided", j("$json")), [3520, 100]),
        *out_nodes,
        *role_n,
        *cov_n,
    ]
    edges = [
        ("Rep decision", 0, "Check key"),
        ("Check key", 0, "Key ok?"),
        ("Key ok?", 0, "One kind"),
        ("Key ok?", 1, "Respond 401"),
        ("One kind", 0, "One change?"),
        ("One change?", 0, "Hand-off outcome?"),
        ("One change?", 1, "Respond 400 kind"),
        *out_edges,
        *role_e,
        *cov_e,
        ("Check decision", 0, "Valid?"),
        ("Valid?", 0, "Read contact"),
        ("Valid?", 1, "Respond 400"),
        ("Read contact", 0, "Read deals"),
        ("Read deals", 0, "Read tasks"),
        ("Read tasks", 0, "Decide"),
        ("Decide", 0, "Write?"),
        ("Write?", 0, "Deal updates?"),
        ("Write?", 1, "Respond"),
        ("Deal updates?", 0, "Close deals"),
        ("Deal updates?", 1, "Task updates?"),
        ("Close deals", 0, "Task updates?"),
        ("Task updates?", 0, "Complete tasks"),
        ("Task updates?", 1, "New SDR task?"),
        ("Complete tasks", 0, "New SDR task?"),
        ("New SDR task?", 0, "Create SDR task"),
        ("New SDR task?", 1, "Update contact"),
        ("Create SDR task", 0, "Update contact"),
        ("Update contact", 0, "Build response"),
        ("Build response", 0, "Respond decided"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


# ---------- feature 7: nightly data hygiene ----------
# Nightly schedule (left OFF) + a test webhook run only as a manual execution while the workflow is inactive.
# Test body: {} cleans now, { dry_run: true } plans without writing, { seed: { duplicates, contacts } } plants test mess.
HRUN = '$("Run settings").first().json'
HIDS = '$("Collect ids").first().json'
HPLAN = '$("Plan").first().json'
HYGIENE_CONTACT_PROPS = [
    "email",
    "firstname",
    "lastname",
    "company",
    "jobtitle",
    "country",
    "routed_to",
    "lead_score",
    "routing_reason",
    "last_submission_id",
    "first_touch_source",
    "last_touch_source",
    "hubspot_owner_id",
    "hs_lead_status",
    "lifecyclestage",
    "title_seniority",
    "title_function",
    "rep_decision",
    "rejection_reason",
    "decision_queue",
    "decision_note",
    "recycle_date",
    "recycled_at",
]
HYGIENE_COMPANY_PROPS = [
    "domain",
    "name",
    "numberofemployees",
    "country",
    "account_queue",
    "hubspot_owner_id",
    "createdate",
]

HYGIENE_SETTINGS_JS = """
const body = $('Test run').isExecuted ? ($('Test run').first().json.body || {}) : {};
return [{ json: runSettings(body, Date.now()) }];
"""

# Scope (fixed 24 Nov after the first live run): the job looks only at companies linked to routed contacts, plus any company that
# shares one of their domains (the duplicates). It never scans the whole portal: this test portal also holds real companies.
LINKED_IDS_JS = """
const contact_ids = ($('Find contacts').first().json.results || []).map((r) => String(r.id));
const linked = (node) => {
  if (!contact_ids.length) return [];
  const r = $(node).first().json;
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
  return ((r.body || {}).results || []).flatMap((x) => (x.to || []).map((t) => String(t.toObjectId)));
};
const task_ids = [...new Set(linked('Tasks of contacts'))];
const linked_company_ids = [...new Set(linked('Companies of contacts'))];
return [{ json: { contact_ids, task_ids: task_ids.slice(0, 100), linked_company_ids: linked_company_ids.slice(0, 100),
  truncated_tasks: task_ids.length > 100, truncated_linked: linked_company_ids.length > 100 } }];
"""

COLLECT_IDS_JS = """
const linked = $('Linked ids').first().json;
const read = (node, asked) => {
  if (!asked) return {};
  const r = $(node).first().json;
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
  return r.body || {};
};
const domains = [...new Set((read('Linked companies', linked.linked_company_ids.length).results || []).map((c) => String(c.properties?.domain || '').trim().toLowerCase()).filter(Boolean))];
const same = read('Same-domain companies', domains.length);
// the companies the contacts link to, plus every other company with one of their domains (a copy may not be linked to anyone)
const company_ids = [...new Set([...linked.linked_company_ids, ...(same.results || []).map((r) => String(r.id))])];
return [{ json: {
  contact_ids: linked.contact_ids, task_ids: linked.task_ids, domains, company_ids: company_ids.slice(0, 100),
  truncated: { contacts: Number($('Find contacts').first().json.total || 0) > 100, tasks: linked.truncated_tasks, companies: linked.truncated_linked || company_ids.length > 100 || Number(same.total || 0) > 100 },
} }];
"""

SEED_SUMMARY_JS = """
const made = $('Seed companies').isExecuted ? ($('Seed companies').first().json.results || []).map((c) => ({ id: String(c.id), domain: c.properties?.domain || null })) : [];
const set = $('Seed contacts').isExecuted ? ($('Seed contacts').first().json.results || []).map((c) => String(c.id)) : [];
return [{ json: { mode: 'seed', summary: `Data hygiene test seed: ${made.length} duplicate companies made, ${set.length} contacts set`, seeded_companies: made, seeded_contacts: set } }];
"""

HYGIENE_SUMMARY_JS = """
const p = $('Plan').first().json;
const ran = (n) => $(n).isExecuted;
if (ran('Archive copies')) {
  const a = $('Archive copies').first().json;
  if (a.statusCode !== 204 && a.statusCode !== 200) throw new Error(`Archive copies: HubSpot answered ${a.statusCode}`);
}
return [{ json: { ...p, wrote: {
  companies_updated: ran('Update companies') ? p.company_updates.map((x) => x.id) : [],
  contacts_linked: ran('Link contacts') ? p.association_inputs.contacts.length : 0,
  deals_linked: ran('Link deals') ? p.association_inputs.deals.length : 0,
  archived: ran('Archive copies') ? p.archive_company_ids : [],
  tasks_created: ran('Create recycle tasks') ? ($('Create recycle tasks').first().json.results || []).map((t) => String(t.id)) : [],
  contacts_updated: ran('Update contacts') ? p.contact_updates.map((x) => x.id) : [],
} } }];
"""


def hygiene_nodes() -> tuple[list[dict], list]:
    contacts_found = '($("Find contacts").first().json.results || []).map(r => ({ id: String(r.id) }))'
    ids_of = lambda k: f"{HIDS}.{k}.map(id => ({{ id }}))"  # noqa: E731
    wants = lambda k: f"={{{{ {HPLAN}.write && {HPLAN}.{k}.length > 0 }}}}"  # noqa: E731
    nodes = [
        (
            {
                "name": "Every night",
                "type": "n8n-nodes-base.scheduleTrigger",
                "typeVersion": 1.2,
                "parameters": {
                    "rule": {
                        "interval": [
                            {"field": "days", "daysInterval": 1, "triggerAtHour": 2}
                        ]
                    }
                },
            },
            [0, 100],
        ),
        (
            {
                "name": "Test run",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {
                    "httpMethod": "POST",
                    "path": "inbound-hygiene-test",
                    "responseMode": "lastNode",
                    "options": {},
                },
            },
            [0, 300],
        ),
        (
            code(
                "Run settings",
                hygiene_code().split("\n// ---- n8n glue")[0] + HYGIENE_SETTINGS_JS,
            ),
            [220, 200],
        ),
        (switch("Mode", f"={{{{ {HRUN}.mode }}}}", ["seed"], "clean"), [440, 200]),
        # test path: plant the mess HubSpot's auto-create and CSV imports make, on demo records only
        (
            if_true("Seed companies?", f"={{{{ {HRUN}.seed.companies.length > 0 }}}}"),
            [660, -200],
        ),
        (
            hubspot(
                "Seed companies",
                "POST",
                f"{API}/crm/v3/objects/companies/batch/create",
                j(f"{{ inputs: {HRUN}.seed.companies }}"),
            ),
            [880, -300],
        ),
        (
            if_true("Seed contacts?", f"={{{{ {HRUN}.seed.contacts.length > 0 }}}}"),
            [1100, -200],
        ),
        (
            hubspot(
                "Seed contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/update",
                j(f"{{ inputs: {HRUN}.seed.contacts }}"),
            ),
            [1320, -300],
        ),
        (code("Seed summary", SEED_SUMMARY_JS), [1540, -200]),
        # clean path: find, then re-read everything by id (HubSpot search lags a few seconds behind writes; reads by id do not)
        (
            hubspot(
                "Find contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/search",
                j(
                    '{ filterGroups: [{ filters: [{ propertyName: "last_submission_id", operator: "HAS_PROPERTY" }] }],'
                    ' properties: ["email"], sorts: [{ propertyName: "createdate", direction: "ASCENDING" }], limit: 100 }'
                ),
            ),
            [660, 400],
        ),
        (
            hubspot(
                "Read contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/read",
                j(
                    f"{{ properties: {json.dumps(HYGIENE_CONTACT_PROPS)}, inputs: {contacts_found} }}"
                ),
                never_error=True,
            ),
            [880, 400],
        ),
        (
            hubspot(
                "Companies of contacts",
                "POST",
                f"{API}/crm/v4/associations/contacts/companies/batch/read",
                j(f"{{ inputs: {contacts_found} }}"),
                never_error=True,
            ),
            [1100, 400],
        ),
        (
            hubspot(
                "Tasks of contacts",
                "POST",
                f"{API}/crm/v4/associations/contacts/tasks/batch/read",
                j(f"{{ inputs: {contacts_found} }}"),
                never_error=True,
            ),
            [1320, 400],
        ),
        (code("Linked ids", LINKED_IDS_JS), [1540, 400]),
        (
            hubspot(
                "Linked companies",
                "POST",
                f"{API}/crm/v3/objects/companies/batch/read",
                j(
                    '{ properties: ["domain"], inputs: $("Linked ids").first().json.linked_company_ids.map(id => ({ id })) }'
                ),
                never_error=True,
            ),
            [1650, 600],
        ),
        (
            hubspot(
                "Same-domain companies",
                "POST",
                f"{API}/crm/v3/objects/companies/search",
                j(
                    '{ filterGroups: [{ filters: [{ propertyName: "domain", operator: "IN", values: [...new Set((($("Linked companies").first().json.body || {}).results || [])'
                    '.map(c => String((c.properties || {}).domain || "").trim().toLowerCase()).filter(Boolean))] }] }],'
                    ' properties: ["domain"], sorts: [{ propertyName: "createdate", direction: "ASCENDING" }], limit: 100 }'
                ),
                never_error=True,
            ),
            [1760, 600],
        ),
        (code("Collect ids", COLLECT_IDS_JS), [1870, 400]),
        (
            hubspot(
                "Read tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/read",
                j(
                    f'{{ properties: ["hs_task_subject", "hs_task_status", "hs_timestamp"], inputs: {ids_of("task_ids")} }}'
                ),
                never_error=True,
            ),
            [1980, 400],
        ),
        (
            hubspot(
                "Read companies",
                "POST",
                f"{API}/crm/v3/objects/companies/batch/read",
                j(
                    f"{{ properties: {json.dumps(HYGIENE_COMPANY_PROPS)}, inputs: {ids_of('company_ids')} }}"
                ),
                never_error=True,
            ),
            [2200, 400],
        ),
        (
            hubspot(
                "Contacts of companies",
                "POST",
                f"{API}/crm/v4/associations/companies/contacts/batch/read",
                j(f"{{ inputs: {ids_of('company_ids')} }}"),
                never_error=True,
            ),
            [2420, 400],
        ),
        (
            hubspot(
                "Deals of companies",
                "POST",
                f"{API}/crm/v4/associations/companies/deals/batch/read",
                j(f"{{ inputs: {ids_of('company_ids')} }}"),
                never_error=True,
            ),
            [2640, 400],
        ),
        (code("Plan", hygiene_code()), [2860, 400]),
        # writes: fill the kept company, move links to it, archive the copies last (a failure leaves the copy in place);
        # recycle tasks before the contact (the contact's routed_to = sdr is what makes the next run skip it)
        (if_true("Company updates?", wants("company_updates")), [3080, 400]),
        (
            hubspot(
                "Update companies",
                "POST",
                f"{API}/crm/v3/objects/companies/batch/update",
                j(f"{{ inputs: {HPLAN}.company_updates }}"),
            ),
            [3300, 300],
        ),
        (if_true("Link contacts?", wants("association_inputs.contacts")), [3520, 400]),
        (
            hubspot(
                "Link contacts",
                "POST",
                f"{API}/crm/v4/associations/companies/contacts/batch/associate/default",
                j(f"{{ inputs: {HPLAN}.association_inputs.contacts }}"),
            ),
            [3740, 300],
        ),
        (if_true("Link deals?", wants("association_inputs.deals")), [3960, 400]),
        (
            hubspot(
                "Link deals",
                "POST",
                f"{API}/crm/v4/associations/companies/deals/batch/associate/default",
                j(f"{{ inputs: {HPLAN}.association_inputs.deals }}"),
            ),
            [4180, 300],
        ),
        (if_true("Archive copies?", wants("archive_company_ids")), [4400, 400]),
        (
            hubspot(
                "Archive copies",
                "POST",
                f"{API}/crm/v3/objects/companies/batch/archive",
                j(f"{{ inputs: {HPLAN}.archive_company_ids.map(id => ({{ id }})) }}"),
                never_error=True,
            ),
            [4620, 300],
        ),
        (if_true("Recycle tasks?", wants("new_tasks")), [4840, 400]),
        (
            hubspot(
                "Create recycle tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/create",
                j(
                    f"{{ inputs: {HPLAN}.new_tasks.map(t => ({{ properties: t.properties,"
                    ' associations: [{ to: { id: t.contact_id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 204 }] }] })) }'
                ),
            ),
            [5060, 300],
        ),
        (if_true("Contact updates?", wants("contact_updates")), [5280, 400]),
        (
            hubspot(
                "Update contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/update",
                j(f"{{ inputs: {HPLAN}.contact_updates }}"),
            ),
            [5500, 300],
        ),
        (code("Summary", HYGIENE_SUMMARY_JS), [5720, 400]),
    ]
    edges = [
        ("Every night", 0, "Run settings"),
        ("Test run", 0, "Run settings"),
        ("Run settings", 0, "Mode"),
        ("Mode", 0, "Seed companies?"),
        ("Mode", 1, "Find contacts"),
        ("Seed companies?", 0, "Seed companies"),
        ("Seed companies?", 1, "Seed contacts?"),
        ("Seed companies", 0, "Seed contacts?"),
        ("Seed contacts?", 0, "Seed contacts"),
        ("Seed contacts?", 1, "Seed summary"),
        ("Seed contacts", 0, "Seed summary"),
    ]
    chain = [
        "Find contacts",
        "Read contacts",
        "Companies of contacts",
        "Tasks of contacts",
        "Linked ids",
        "Linked companies",
        "Same-domain companies",
        "Collect ids",
        "Read tasks",
        "Read companies",
        "Contacts of companies",
        "Deals of companies",
        "Plan",
    ]
    edges += [(a, 0, b) for a, b in zip(chain, chain[1:])]
    writes = [
        ("Company updates?", "Update companies"),
        ("Link contacts?", "Link contacts"),
        ("Link deals?", "Link deals"),
        ("Archive copies?", "Archive copies"),
        ("Recycle tasks?", "Create recycle tasks"),
        ("Contact updates?", "Update contacts"),
    ]
    edges.append(("Plan", 0, writes[0][0]))
    for i, (gate, node) in enumerate(writes):
        after = writes[i + 1][0] if i + 1 < len(writes) else "Summary"
        edges += [(gate, 0, node), (gate, 1, after), (node, 0, after)]
    return [n | {"position": pos} for n, pos in nodes], edges


# ---------- feature 8: weekly funnel report ----------
# Weekly schedule (left OFF) + a test webhook run only as a manual execution while the workflow is inactive.
# Test body: {} reports now, { now, since, plant } moves the clock / window or injects a fake record (never written),
# { close_deals: [{ deal_id, stage, reason }] } is the test path that moves demo deals to closed won / lost.
# The report path reads only: one search (demo contacts, by filter), then batch reads by id. It never writes.
FRUN = '$("Run settings").first().json'
# demo contacts only, by search filter: example.com emails that the routing touched, created inside the window
FUNNEL_FILTERS = (
    '[{ filters: [{ propertyName: "email", operator: "CONTAINS_TOKEN", value: "*example.com" },'
    ' { propertyName: "last_submission_id", operator: "HAS_PROPERTY" },'
    f' {{ propertyName: "createdate", operator: "GTE", value: String({FRUN}.since) }}] }}]'
)

FUNNEL_SETTINGS_JS = """
const body = $('Test run').isExecuted ? ($('Test run').first().json.body || {}) : {};
return [{ json: runSettings(body, Date.now()) }];
"""

PAGES_JS = """
return pages($('Count contacts').first().json.total).map((p) => ({ json: p }));
"""

CONTACT_IDS_JS = """
const total = Number($('Count contacts').first().json.total || 0);
const ids = [];
for (const it of $('Find contacts').all()) {
  const r = it.json;
  if (r.statusCode !== 200) throw new Error(`Find contacts: HubSpot answered ${r.statusCode}`);
  for (const x of (r.body || {}).results || []) ids.push(String(x.id));
}
return [{ json: { ids: [...new Set(ids)], total, truncated: total > FUNNEL.maxPages * 100 } }];
"""

PLAN_READS_JS = """
const ids = $('Contact ids').first().json.ids;
const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const U = FUNNEL.readUrls;
return chunk(ids, 100).flatMap((part) => {
  const inputs = part.map((id) => ({ id }));
  return [
    { kind: 'contacts', url: U.contacts, body: { properties: FUNNEL.contactProps, inputs } },
    { kind: 'contact_deals', url: U.contact_deals, body: { inputs } },
    { kind: 'contact_tasks', url: U.contact_tasks, body: { inputs } },
  ];
}).map((x) => ({ json: x }));
"""

LINK_IDS_JS = """
const plans = $('Plan reads').all().map((i) => i.json);
const deal_ids = new Set();
const task_ids = new Set();
$('Read links').all().forEach((it, i) => {
  const r = it.json;
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`Read links (${plans[i].kind}): HubSpot answered ${r.statusCode}`);
  if (plans[i].kind === 'contacts') return;
  const into = plans[i].kind === 'contact_deals' ? deal_ids : task_ids;
  for (const x of (r.body || {}).results || []) for (const t of x.to || []) into.add(String(t.toObjectId));
});
return [{ json: { deal_ids: [...deal_ids], task_ids: [...task_ids] } }];
"""

PLAN_RECORD_READS_JS = """
const l = $('Link ids').first().json;
const chunk = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const U = FUNNEL.readUrls;
return [
  ...chunk(l.deal_ids, 100).map((p) => ({ kind: 'deals', url: U.deals, body: { properties: FUNNEL.dealProps, inputs: p.map((id) => ({ id })) } })),
  ...chunk(l.task_ids, 100).map((p) => ({ kind: 'tasks', url: U.tasks, body: { properties: FUNNEL.taskProps, inputs: p.map((id) => ({ id })) } })),
].map((x) => ({ json: x }));
"""

PLAN_MOVES_JS = """
const run = $('Run settings').first().json;
const body = (node) => {
  const r = $(node).first().json;
  return r.statusCode === 200 || r.statusCode === 207 ? r.body || {} : null;
};
const dc = body('Deal contacts');
if (!dc) throw new Error('Deal contacts: HubSpot read failed');
const dealContacts = Object.fromEntries((dc.results || []).map((r) => [String(r.from?.id), (r.to || []).map((t) => String(t.toObjectId))]));
const asked = Object.values(dealContacts).flat();
const ce = asked.length ? body('Deal contact emails') : { results: [] };
if (!ce) throw new Error('Deal contact emails: HubSpot read failed');
const contactEmails = Object.fromEntries((ce.results || []).map((c) => [String(c.id), c.properties?.email || '']));
const rd = body('Read deals to move');
if (!rd) throw new Error('Read deals to move: HubSpot read failed');
const m = dealMoves(run.close_deals, { deals: rd.results || [], dealContacts, contactEmails, now: run.now });
return [{ json: { mode: 'close_deals', ...m } }];
"""

# the outbound section, after "Report": agency contacts by one search filter (no email filter: R12's gmail contact must be
# found; outboundReport does the demo check in code), then batch reads by id. Reads only.
OUTBOUND_SEARCH = j(
    '{ filterGroups: [{ filters: [{ propertyName: "handoff_source", operator: "EQ", value: "agency" }] }],'
    ' properties: ["email"], limit: 100 }'
)
OUTBOUND_CONTACT_PROPS = [
    "email",
    "handoff_source",
    "agency_reply_log",
    "handoff_id",
    "handoff_status",
    "handoff_campaign",
    "handoff_outcome",
    "minutes_to_first_answer",
]
OUTBOUND_TASK_PROPS = [
    "hs_task_subject",
    "hs_task_status",
    "hs_task_body",
    "hs_timestamp",
    "hs_task_completion_date",
]
OUTBOUND_INPUTS = '$("Outbound ids").first().json.ids.map(id => ({ id }))'
OUTBOUND_TASK_INPUTS = (
    '[...new Set(((($("Outbound task links").first().json.body || {}).results) || [])'
    ".flatMap(r => (r.to || []).map(t => String(t.toObjectId))))].slice(0, 100).map(id => ({ id }))"
)

OUTBOUND_IDS_JS = """
const r = $('Find outbound contacts').first().json;
if (r.statusCode !== 200) throw new Error(`Find outbound contacts: HubSpot answered ${r.statusCode}`);
const b = r.body || {};
return [{ json: { ids: [...new Set((b.results || []).map((x) => String(x.id)))], total: Number(b.total || 0) } }];
"""

MOVES_SUMMARY_JS = """
const m = $('Plan moves').first().json;
const moved = $('Move deals').isExecuted ? ($('Move deals').first().json.results || []).map((d) => ({ id: String(d.id), dealstage: d.properties?.dealstage })) : [];
return [{ json: { ...m, moved, summary: `Funnel test path: ${moved.length} demo deals moved, ${m.skipped.length} already there, ${m.refused.length} refused` } }];
"""


def funnel_nodes() -> tuple[list[dict], list]:
    pure = funnel_code().split("\n// ---- n8n glue")[0]
    search = lambda limit, after: j(  # noqa: E731
        f'{{ filterGroups: {FUNNEL_FILTERS}, properties: ["email"],'
        f' sorts: [{{ propertyName: "createdate", direction: "ASCENDING" }}], limit: {limit}{after} }}'
    )
    deal_inputs = f"{FRUN}.close_deals.map(d => ({{ id: d.deal_id }}))"
    nodes = [
        (
            {
                "name": "Every week",
                "type": "n8n-nodes-base.scheduleTrigger",
                "typeVersion": 1.2,
                "parameters": {
                    "rule": {
                        "interval": [
                            {
                                "field": "weeks",
                                "weeksInterval": 1,
                                "triggerAtDay": [1],
                                "triggerAtHour": 7,
                            }
                        ]
                    }
                },
            },
            [0, 100],
        ),
        (
            {
                "name": "Test run",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {
                    "httpMethod": "POST",
                    "path": "inbound-funnel-report-test",
                    "responseMode": "lastNode",
                    "options": {},
                },
            },
            [0, 300],
        ),
        (code("Run settings", pure + FUNNEL_SETTINGS_JS), [220, 200]),
        (
            switch("Mode", f"={{{{ {FRUN}.mode }}}}", ["close_deals"], "report"),
            [440, 200],
        ),
        # report path: reads only
        (
            hubspot(
                "Count contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/search",
                search(1, ""),
            ),
            [660, 400],
        ),
        (code("Pages", pure + PAGES_JS), [880, 400]),
        (
            hubspot(
                "Find contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/search",
                search(100, ", after: $json.after"),
                never_error=True,
                pace_ms=300,
            ),
            [1100, 400],
        ),
        (code("Contact ids", pure + CONTACT_IDS_JS), [1320, 400]),
        (if_true("Any contacts?", "={{ $json.ids.length > 0 }}"), [1540, 400]),
        (code("Plan reads", pure + PLAN_READS_JS), [1760, 300]),
        (
            hubspot(
                "Read links",
                "POST",
                "={{ $json.url }}",
                j("$json.body"),
                never_error=True,
                pace_ms=150,
            ),
            [1980, 300],
        ),
        (code("Link ids", LINK_IDS_JS), [2200, 300]),
        (
            if_true(
                "Any deals or tasks?",
                "={{ $json.deal_ids.length + $json.task_ids.length > 0 }}",
            ),
            [2420, 300],
        ),
        (code("Plan record reads", pure + PLAN_RECORD_READS_JS), [2640, 200]),
        (
            hubspot(
                "Read records",
                "POST",
                "={{ $json.url }}",
                j("$json.body"),
                never_error=True,
                pace_ms=150,
            ),
            [2860, 200],
        ),
        (code("Report", funnel_code()), [3080, 400]),
        # outbound section: reads only
        (
            hubspot(
                "Find outbound contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/search",
                OUTBOUND_SEARCH,
                never_error=True,
            ),
            [3300, 400],
        ),
        (code("Outbound ids", OUTBOUND_IDS_JS), [3520, 400]),
        (if_true("Any outbound?", "={{ $json.ids.length > 0 }}"), [3740, 400]),
        (
            hubspot(
                "Read outbound contacts",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/read",
                j(
                    f"{{ properties: {json.dumps(OUTBOUND_CONTACT_PROPS)}, inputs: {OUTBOUND_INPUTS} }}"
                ),
                never_error=True,
            ),
            [3960, 300],
        ),
        (
            hubspot(
                "Outbound task links",
                "POST",
                f"{API}/crm/v4/associations/contacts/tasks/batch/read",
                j(f"{{ inputs: {OUTBOUND_INPUTS} }}"),
                never_error=True,
            ),
            [4180, 300],
        ),
        (
            hubspot(
                "Read outbound tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/read",
                j(
                    f"{{ properties: {json.dumps(OUTBOUND_TASK_PROPS)}, inputs: {OUTBOUND_TASK_INPUTS} }}"
                ),
                never_error=True,
            ),
            [4400, 300],
        ),
        (code("Outbound section", handoff_code("handoff_report_glue.js")), [4620, 400]),
        # committee section (feature 10): the committee job's read chain without tasks, then counts. Reads only
        *committee_read_nodes(4840, 600, with_tasks=False)[0],
        (code("Committee section", committee_code("committee_reads_glue.js", "committee_report_glue.js")), [7040, 400]),
        # coverage section (feature 11): the coverage job's target-account reads by id (no provider, no capture), then counts. Reads only
        *coverage_report_nodes(7260, 400),
        # test path: move demo deals to closed won / lost (guarded in dealMoves: every contact on the deal is example.com)
        (
            hubspot(
                "Deal contacts",
                "POST",
                f"{API}/crm/v4/associations/deals/contacts/batch/read",
                j(f"{{ inputs: {deal_inputs} }}"),
                never_error=True,
            ),
            [660, -100],
        ),
        (
            hubspot(
                "Read deals to move",
                "POST",
                f"{API}/crm/v3/objects/deals/batch/read",
                j(
                    f'{{ properties: ["dealstage", "dealname"], inputs: {deal_inputs} }}'
                ),
                never_error=True,
            ),
            [880, -100],
        ),
        (
            hubspot(
                "Deal contact emails",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/read",
                j(
                    '{ properties: ["email"], inputs: [...new Set(((($("Deal contacts").first().json.body || {}).results) || [])'
                    ".flatMap(r => (r.to || []).map(t => String(t.toObjectId))))].map(id => ({ id })) }"
                ),
                never_error=True,
            ),
            [1100, -100],
        ),
        (code("Plan moves", pure + PLAN_MOVES_JS), [1320, -100]),
        (if_true("Any moves?", "={{ $json.updates.length > 0 }}"), [1540, -100]),
        (
            hubspot(
                "Move deals",
                "POST",
                f"{API}/crm/v3/objects/deals/batch/update",
                j('{ inputs: $("Plan moves").first().json.updates }'),
            ),
            [1760, -200],
        ),
        (code("Moves summary", MOVES_SUMMARY_JS), [1980, -100]),
    ]
    edges = [
        ("Every week", 0, "Run settings"),
        ("Test run", 0, "Run settings"),
        ("Run settings", 0, "Mode"),
        ("Mode", 0, "Deal contacts"),
        ("Mode", 1, "Count contacts"),
        ("Count contacts", 0, "Pages"),
        ("Pages", 0, "Find contacts"),
        ("Find contacts", 0, "Contact ids"),
        ("Contact ids", 0, "Any contacts?"),
        ("Any contacts?", 0, "Plan reads"),
        ("Any contacts?", 1, "Report"),
        ("Plan reads", 0, "Read links"),
        ("Read links", 0, "Link ids"),
        ("Link ids", 0, "Any deals or tasks?"),
        ("Any deals or tasks?", 0, "Plan record reads"),
        ("Any deals or tasks?", 1, "Report"),
        ("Plan record reads", 0, "Read records"),
        ("Read records", 0, "Report"),
        ("Report", 0, "Find outbound contacts"),
        ("Find outbound contacts", 0, "Outbound ids"),
        ("Outbound ids", 0, "Any outbound?"),
        ("Any outbound?", 0, "Read outbound contacts"),
        ("Any outbound?", 1, "Outbound section"),
        ("Read outbound contacts", 0, "Outbound task links"),
        ("Outbound task links", 0, "Read outbound tasks"),
        ("Read outbound tasks", 0, "Outbound section"),
        ("Outbound section", 0, "Find open deals"),
        *committee_read_nodes(4840, 600, with_tasks=False)[1],
        ("Any open deals?", 1, "Committee section"),
        ("Read committee contacts", 0, "Committee section"),
        ("Committee section", 0, "Find target accounts"),
        ("Find target accounts", 0, "Target ids"),
        ("Target ids", 0, "Any targets?"),
        ("Any targets?", 0, "Contacts of targets"),
        ("Any targets?", 1, "Coverage section"),
        ("Contacts of targets", 0, "Coverage contact reads"),
        ("Coverage contact reads", 0, "Read coverage contacts"),
        ("Read coverage contacts", 0, "Coverage section"),
        ("Deal contacts", 0, "Read deals to move"),
        ("Read deals to move", 0, "Deal contact emails"),
        ("Deal contact emails", 0, "Plan moves"),
        ("Plan moves", 0, "Any moves?"),
        ("Any moves?", 0, "Move deals"),
        ("Any moves?", 1, "Moves summary"),
        ("Move deals", 0, "Moves summary"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


# ---------- feature 10: buying committee ----------
# Nightly schedule (left OFF, 03:00, after hygiene) + a test webhook run only as a manual execution while the workflow is
# inactive. Test body: {} runs now, { dry_run: true } plans and returns the read-back without writing, { now } moves the clock.
# Reads: open deals (one search), then batch reads by id. Writes: committee tasks first, then roles (hs_buying_role,
# buying_role_source, buying_role_reason) on demo contacts only. The same read chain feeds the funnel report's committee section.
def committee_code(*glues: str) -> str:
    """hygiene.js's rules (seniorityOf / functionOf), committee.js's, then the named glue files, for one Code node."""
    pure = lambda f: (HERE / f).read_text(encoding="utf-8").split("\nif (typeof module")[0]  # noqa: E731
    return "\n".join([pure("hygiene.js"), pure("committee.js")] + [(HERE / g).read_text(encoding="utf-8") for g in glues])


COMMITTEE_CONTACT_PROPS = [
    "email",
    "firstname",
    "lastname",
    "jobtitle",
    "routed_to",
    "last_submission_id",
    "handoff_source",
    "agency_reply_log",
    "handoff_outcome",
    "hs_buying_role",
    "buying_role_source",
    "buying_role_reason",
]
OPEN_DEALS_SEARCH = j(
    '{ filterGroups: [{ filters: [{ propertyName: "pipeline", operator: "EQ", value: "default" },'
    ' { propertyName: "dealstage", operator: "NOT_IN", values: ["closedwon", "closedlost"] }] }],'
    ' properties: ["dealname", "dealstage", "pipeline"], sorts: [{ propertyName: "createdate", direction: "DESCENDING" }], limit: 100 }'
)
DEAL_INPUTS = '$("Open deal ids").first().json.ids.map(id => ({ id }))'
COMPANY_INPUTS = '$("Committee company ids").first().json.company_ids.map(id => ({ id }))'

# these Code nodes never throw: a failed read is passed on as `error`, and committeeReads() throws it where it is caught
# (the funnel report keeps every other section; the committee job stops before writing)
OPEN_DEAL_IDS_JS = """
const r = $('Find open deals').first().json;
if (r.statusCode !== 200) return [{ json: { error: `Find open deals: HubSpot answered ${r.statusCode}`, deals: [], ids: [], total: 0, truncated: false } }];
const b = r.body || {};
const deals = (b.results || []).map((d) => ({ id: String(d.id), properties: d.properties || {} }));
return [{ json: { deals, ids: deals.map((d) => d.id), total: Number(b.total || 0), truncated: Number(b.total || 0) > deals.length } }];
"""

COMMITTEE_COMPANY_IDS_JS = """
const r = $('Companies of deals').first().json;
if (r.statusCode !== 200 && r.statusCode !== 207) return [{ json: { error: `Companies of deals: HubSpot answered ${r.statusCode}`, company_ids: [] } }];
const company_ids = [...new Set(((r.body || {}).results || []).flatMap((x) => (x.to || []).map((t) => String(t.toObjectId))))].slice(0, 100);
return [{ json: { company_ids } }];
"""

# only contacts of demo companies (and of deals that have a demo company) are read: a real company's people are never asked for
COMMITTEE_CONTACT_READS_JS = """
try {
const ok = (node) => {
  const r = $(node).first().json;
  if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`${node}: HubSpot answered ${r.statusCode}`);
  return r.body || {};
};
const pairs = (node) => (ok(node).results || []).map((r) => [String(r.from?.id), (r.to || []).map((t) => String(t.toObjectId))]);
const ids = $('Committee company ids').first().json.company_ids;
const demo = new Set(ids.length ? (ok('Read deal companies').results || []).filter((c) => isDemoDomain(cprop(c, 'domain'))).map((c) => String(c.id)) : []);
const wanted = new Set();
if (ids.length) for (const [co, cs] of pairs('Contacts of companies')) if (demo.has(co)) cs.forEach((x) => wanted.add(x));
const dealCos = Object.fromEntries(pairs('Companies of deals'));
for (const [deal, cs] of pairs('Contacts of deals')) if ((dealCos[deal] || []).some((co) => demo.has(co))) cs.forEach((x) => wanted.add(x));
const all = [...wanted];
const chunks = Array.from({ length: Math.ceil(all.length / 100) }, (_, i) => all.slice(i * 100, i * 100 + 100));
return (chunks.length ? chunks : [[]]).map((part) => ({ json: { with_tasks: __TASKS__, body: { properties: __PROPS__, inputs: part.map((id) => ({ id })) } } }));
} catch (e) {
  return [{ json: { with_tasks: __TASKS__, error: String(e.message), body: { properties: [], inputs: [] } } }];
}
"""

COMMITTEE_SETTINGS_JS = """
const body = $('Test run').isExecuted ? ($('Test run').first().json.body || {}) : {};
return [{ json: committeeSettings(body, Date.now()) }];
"""

ROLE_BATCHES_JS = """
return $('Plan').first().json.role_batches.map((inputs) => ({ json: { inputs } }));
"""

COMMITTEE_SUMMARY_JS = """
const p = $('Plan').first().json;
const ran = (n) => $(n).isExecuted;
return [{ json: { ...p, wrote: {
  tasks_created: ran('Create tasks') ? ($('Create tasks').first().json.results || []).map((t) => String(t.id)) : [],
  roles_updated: ran('Update roles') ? p.role_updates.map((u) => u.id) : [],
} } }];
"""


def committee_read_nodes(x: int, y: int, with_tasks: bool) -> tuple[list[tuple[dict, list[int]]], list, str, str]:
    """The read chain from open deals to their committees. Returns (nodes, edges, first node, last node)."""
    contact_reads = committee_code() + COMMITTEE_CONTACT_READS_JS.replace(
        "__TASKS__", "true" if with_tasks else "false"
    ).replace("__PROPS__", json.dumps(COMMITTEE_CONTACT_PROPS))
    step = 220
    nodes = [
        (hubspot("Find open deals", "POST", f"{API}/crm/v3/objects/deals/search", OPEN_DEALS_SEARCH, never_error=True), [x, y]),
        (code("Open deal ids", OPEN_DEAL_IDS_JS), [x + step, y]),
        (if_true("Any open deals?", "={{ $json.ids.length > 0 }}"), [x + 2 * step, y]),
        (
            hubspot("Companies of deals", "POST", f"{API}/crm/v4/associations/deals/companies/batch/read",
                    j(f"{{ inputs: {DEAL_INPUTS} }}"), never_error=True),
            [x + 3 * step, y - 100],
        ),
        (
            hubspot("Contacts of deals", "POST", f"{API}/crm/v4/associations/deals/contacts/batch/read",
                    j(f"{{ inputs: {DEAL_INPUTS} }}"), never_error=True),
            [x + 4 * step, y - 100],
        ),
        (code("Committee company ids", COMMITTEE_COMPANY_IDS_JS), [x + 5 * step, y - 100]),
        (
            hubspot("Read deal companies", "POST", f"{API}/crm/v3/objects/companies/batch/read",
                    j(f'{{ properties: ["domain", "name", "account_queue", "numberofemployees"], inputs: {COMPANY_INPUTS} }}'),
                    never_error=True),
            [x + 6 * step, y - 100],
        ),
        (
            hubspot("Contacts of companies", "POST", f"{API}/crm/v4/associations/companies/contacts/batch/read",
                    j(f"{{ inputs: {COMPANY_INPUTS} }}"), never_error=True),
            [x + 7 * step, y - 100],
        ),
        (code("Committee contact reads", contact_reads), [x + 8 * step, y - 100]),
        (
            hubspot("Read committee contacts", "POST", f"{API}/crm/v3/objects/contacts/batch/read", j("$json.body"),
                    never_error=True, pace_ms=150),
            [x + 9 * step, y - 100],
        ),
    ]
    chain = [n["name"] for n, _ in nodes]
    edges = [(a, 0, b) for a, b in zip(chain[2:], chain[3:])] + [(chain[0], 0, chain[1]), (chain[1], 0, chain[2])]
    last = chain[-1]
    if with_tasks:
        nodes += [
            (
                hubspot("Tasks of deals", "POST", f"{API}/crm/v4/associations/deals/tasks/batch/read",
                        j(f"{{ inputs: {DEAL_INPUTS} }}"), never_error=True),
                [x + 10 * step, y - 100],
            ),
            (
                hubspot("Read deal tasks", "POST", f"{API}/crm/v3/objects/tasks/batch/read",
                        j(
                            '{ properties: ["hs_task_subject", "hs_task_status", "hs_task_body"], inputs: [...new Set(((($("Tasks of deals").first().json.body || {}).results) || [])'
                            ".flatMap(r => (r.to || []).map(t => String(t.toObjectId))))].slice(0, 100).map(id => ({ id })) }"
                        ),
                        never_error=True),
                [x + 11 * step, y - 100],
            ),
        ]
        edges += [(last, 0, "Tasks of deals"), ("Tasks of deals", 0, "Read deal tasks")]
        last = "Read deal tasks"
    return nodes, edges, "Find open deals", last


def committee_nodes() -> tuple[list[dict], list]:
    plan = '$("Plan").first().json'
    reads, read_edges, first, last = committee_read_nodes(660, 300, with_tasks=True)
    nodes = [
        (
            {
                "name": "Every night",
                "type": "n8n-nodes-base.scheduleTrigger",
                "typeVersion": 1.2,
                "parameters": {"rule": {"interval": [{"field": "days", "daysInterval": 1, "triggerAtHour": 3}]}},
            },
            [0, 100],
        ),
        (
            {
                "name": "Test run",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {"httpMethod": "POST", "path": "inbound-committee-test", "responseMode": "lastNode", "options": {}},
            },
            [0, 300],
        ),
        (code("Run settings", committee_code() + COMMITTEE_SETTINGS_JS), [220, 200]),
        *reads,
        (code("Plan", committee_code("committee_reads_glue.js", "committee_glue.js")), [3300, 300]),
        # tasks first, roles last: a run that dies after the tasks is finished by the next one (the marker stops a second task)
        (if_true("New tasks?", f"={{{{ {plan}.write && {plan}.new_tasks.length > 0 }}}}"), [3520, 300]),
        (
            hubspot(
                "Create tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/create",
                j(
                    f"{{ inputs: {plan}.new_tasks.map(t => ({{ properties: t.properties, associations: ["
                    '{ to: { id: t.deal_id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 216 }] },'
                    ' ...(t.contact_id ? [{ to: { id: t.contact_id }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 204 }] }] : [])] })) }'
                ),
            ),
            [3740, 200],
        ),
        (if_true("Role updates?", f"={{{{ {plan}.write && {plan}.role_updates.length > 0 }}}}"), [3960, 300]),
        (code("Role batches", ROLE_BATCHES_JS), [4180, 200]),
        (
            hubspot("Update roles", "POST", f"{API}/crm/v3/objects/contacts/batch/update", j("{ inputs: $json.inputs }")),
            [4400, 200],
        ),
        (code("Summary", COMMITTEE_SUMMARY_JS), [4620, 300]),
    ]
    edges = [
        ("Every night", 0, "Run settings"),
        ("Test run", 0, "Run settings"),
        ("Run settings", 0, first),
        *read_edges,
        ("Any open deals?", 1, "Plan"),
        (last, 0, "Plan"),
        ("Plan", 0, "New tasks?"),
        ("New tasks?", 0, "Create tasks"),
        ("New tasks?", 1, "Role updates?"),
        ("Create tasks", 0, "Role updates?"),
        ("Role updates?", 0, "Role batches"),
        ("Role updates?", 1, "Summary"),
        ("Role batches", 0, "Update roles"),
        ("Update roles", 0, "Summary"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


# the rep's buying-role override: a branch of the rep decision webhook, on the false side of "Hand-off outcome?".
# POST /webhook/inbound-rep-decision { email | contact_id, buying_role, dry_run }: a body with buying_role takes it.
ROLE_CONTACT_PROPS = ["email", "firstname", "lastname", "jobtitle", "hs_buying_role", "buying_role_source", "buying_role_reason"]
CHECK_ROLE_JS = """
return [{ json: validateRoleOverride($('Rep decision').first().json.body || {}) }];
"""
DROLE = '$("Decide role").first().json'


def role_nodes() -> tuple[list[tuple[dict, list[int]]], list]:
    contact_url = (
        f"={{{{ '{API}/crm/v3/objects/contacts/' + encodeURIComponent($json.contact_id || $json.email)"
        " + '?' + ($json.contact_id ? '' : 'idProperty=email&')"
        f" + 'properties={','.join(ROLE_CONTACT_PROPS)}' }}}}"
    )
    y = 1300
    nodes = [
        (
            if_true(
                "Buying role?",
                "={{ Boolean($('Rep decision').first().json.body && typeof $('Rep decision').first().json.body === 'object'"
                " && 'buying_role' in $('Rep decision').first().json.body) }}",
            ),
            [300, 1000],
        ),
        (code("Check role", committee_code() + CHECK_ROLE_JS), [440, y]),
        (if_true("Role valid?", "={{ $json.ok }}"), [660, y]),
        (respond("Respond 400 role", j("{ status: 400, errors: $json.errors }"), 400), [880, y + 200]),
        (hubspot("Read role contact", "GET", contact_url, never_error=True), [880, y]),
        (code("Decide role", committee_code("committee_role_glue.js")), [1100, y]),
        (if_true("Write role?", "={{ $json.write }}"), [1320, y]),
        (respond("Respond role", j("$json"), "={{ $json.status }}"), [1540, y + 200]),
        (
            hubspot(
                "Update role contact",
                "PATCH",
                f"={API}/crm/v3/objects/contacts/{{{{ {DROLE}.contact_id }}}}",
                j(f"{{ properties: {DROLE}.properties }}"),
            ),
            [1540, y],
        ),
        (respond("Respond role recorded", j(f"{{ ...{DROLE}, written: true }}")), [1760, y]),
    ]
    edges = [
        ("Buying role?", 0, "Check role"),
        ("Buying role?", 1, "Check decision"),
        ("Check role", 0, "Role valid?"),
        ("Role valid?", 0, "Read role contact"),
        ("Role valid?", 1, "Respond 400 role"),
        ("Read role contact", 0, "Decide role"),
        ("Decide role", 0, "Write role?"),
        ("Write role?", 0, "Update role contact"),
        ("Write role?", 1, "Respond role"),
        ("Update role contact", 0, "Respond role recorded"),
    ]
    return nodes, edges


# ---------- outbound reply hand-off ----------
# POST /webhook/outbound-reply-handoff { reply_id, received_at, campaign, label, email, ..., thread, dry_run }, behind the
# shared key. Reads the contact by email with a GET (not a search), so a resend seconds later sees the first write.
# Write order: company, contact, note, tasks, then the contact's hand-off fields last: its agency_reply_log line is what
# makes a resend a duplicate, so it is written only after everything else landed.
HPLAN_JSON = '$("Plan").first().json'
HREPLY = '$("Check reply").first().json.reply'
HANDOFF_CONTACT_PROPS = [
    "email",
    "firstname",
    "lastname",
    "jobtitle",
    "company",
    "routed_to",
    "hubspot_owner_id",
    "lead_score",
    "last_submission_id",
    "rep_decision",
    "decision_queue",
    # the 12 hand-off fields
    "handoff_source",
    "agency_reply_log",
    "handoff_id",
    "handoff_status",
    "handoff_queue",
    "handoff_campaign",
    "handoff_note_id",
    "minutes_to_first_answer",
    "handoff_outcome",
    "handoff_outcome_reason",
    "handoff_outcome_at",
    "agency_do_not_contact",
]
HANDOFF_TASK_PROPS = [
    "hs_task_subject",
    "hs_task_status",
    "hs_task_priority",
    "hs_task_body",
    "hs_timestamp",
    "hs_task_completion_date",
]
HCONTACT_ID = '$("Upsert contact").first().json.results[0].id'
# the company this contact belongs to: the one found, or the one just created
HCOMPANY_ID = f'({HPLAN_JSON}.company.id || ($("Create company").isExecuted ? $("Create company").first().json.id : ""))'

CHECK_REPLY_JS = """
return [{ json: validateReply($('Agency reply').first().json.body || {}, Date.now()) }];
"""

# R5: handoff_note_id is set only when the plan says the created note is a hand-off's thread
MARK_BODY = j(
    f"{{ properties: Object.assign({{}}, {HPLAN_JSON}.contact_mark,"
    f' {HPLAN_JSON}.note_sets_handoff_note_id && $("Create note").isExecuted ? {{ handoff_note_id: String($("Create note").first().json.id) }} : {{}}) }}'
)

HANDOFF_RESPONSE_JS = """
const p = $('Plan').first().json;
const ran = (n) => $(n).isExecuted;
const companyId = p.company.id || (ran('Create company') ? String($('Create company').first().json.id) : null);
const noteId = ran('Create note') ? String($('Create note').first().json.id) : ran('Append note') ? String(p.note.id) : null;
return [{ json: { ...p, written: {
  company_id: companyId,
  contact_id: String($('Upsert contact').first().json.results[0].id),
  note_id: noteId,
  task_ids: ran('Create tasks') ? ($('Create tasks').first().json.results || []).map((t) => String(t.id)) : [],
} } }];
"""


def handoff_nodes() -> tuple[list[dict], list]:
    contact_url = (
        f"={{{{ '{API}/crm/v3/objects/contacts/' + encodeURIComponent({HREPLY}.email)"
        f" + '?idProperty=email&properties={','.join(HANDOFF_CONTACT_PROPS)}&associations=tasks,notes' }}}}"
    )
    company_search = j(
        f'{{ filterGroups: [{{ filters: [{{ propertyName: "domain", operator: "EQ", value: {HREPLY}.company_domain }}] }}],'
        ' properties: ["domain", "name", "account_queue", "numberofemployees"],'
        ' sorts: [{ propertyName: "createdate", direction: "ASCENDING" }], limit: 1 }'
    )
    to_contact = lambda type_id: (  # noqa: E731
        f'[{{ to: {{ id: {HCONTACT_ID} }}, types: [{{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: {type_id} }}] }}]'
    )
    nodes = [
        (
            {
                "name": "Agency reply",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {
                    "httpMethod": "POST",
                    "path": "outbound-reply-handoff",
                    "responseMode": "responseNode",
                    "options": {},
                },
            },
            [0, 300],
        ),
        *key_nodes(60, 300),
        (
            code(
                "Check reply",
                handoff_code("handoff_glue.js").split("\n// ---- n8n glue")[0]
                + CHECK_REPLY_JS,
            ),
            [400, 300],
        ),
        (if_true("Valid?", "={{ $json.ok }}"), [620, 300]),
        (
            respond("Respond 400", j("{ status: 400, errors: $json.errors }"), 400),
            [840, 520],
        ),
        (
            if_true("Ignored?", "={{ $json.reply.label === 'out_of_office' }}"),
            [840, 300],
        ),
        (
            respond(
                "Respond ignored",
                j(
                    '{ status: "ignored", reply_id: $json.reply.reply_id, label: $json.reply.label }'
                ),
                200,
            ),
            [1060, 520],
        ),
        (hubspot("Read contact", "GET", contact_url, never_error=True), [1060, 200]),
        (
            hubspot(
                "Read tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/read",
                j(
                    f"{{ properties: {json.dumps(HANDOFF_TASK_PROPS)}, inputs: {assoc_inputs('tasks')} }}"
                ),
                never_error=True,
            ),
            [1280, 200],
        ),
        (
            hubspot(
                "Read notes",
                "POST",
                f"{API}/crm/v3/objects/notes/batch/read",
                j(f'{{ properties: ["hs_note_body"], inputs: {assoc_inputs("notes")} }}'),
                never_error=True,
            ),
            [1500, 200],
        ),
        # a free-mail reply has no domain: a search for domain EQ "" is a request the inbound side never sends
        (
            if_true(
                "Has a domain?",
                "={{ $('Check reply').first().json.reply.company_domain !== '' }}",
            ),
            [1720, 200],
        ),
        (
            hubspot(
                "Find company",
                "POST",
                f"{API}/crm/v3/objects/companies/search",
                company_search,
                never_error=True,
            ),
            [1940, 100],
        ),
        (hubspot("Get owner", "GET", f"{API}/crm/v3/owners/?limit=1"), [2160, 200]),
        (code("Plan", handoff_code("handoff_glue.js")), [2380, 200]),
        (if_true("Write?", "={{ $json.write }}"), [2600, 200]),
        (respond("Respond", j("$json"), "={{ $json.http }}"), [2820, 420]),
        # company first, contact second (same reason as the routing workflow: HubSpot's auto-create then links, not duplicates)
        (
            switch(
                "Company action",
                f"={{{{ {HPLAN_JSON}.company.action }}}}",
                ["create", "update", "link"],
                "none",
            ),
            [2820, 200],
        ),
        (
            hubspot(
                "Create company",
                "POST",
                f"{API}/crm/v3/objects/companies",
                j(f"{{ properties: {HPLAN_JSON}.company.properties }}"),
            ),
            [3040, 60],
        ),
        (
            hubspot(
                "Update company",
                "PATCH",
                f"={API}/crm/v3/objects/companies/{{{{ {HPLAN_JSON}.company.id }}}}",
                j(f"{{ properties: {HPLAN_JSON}.company.properties }}"),
            ),
            [3040, 220],
        ),
        (
            hubspot(
                "Upsert contact",
                "POST",
                f"{API}/crm/v3/objects/contacts/batch/upsert",
                j(
                    f'{{ inputs: [{{ idProperty: "email", id: {HPLAN_JSON}.email, properties: {HPLAN_JSON}.contact_properties }}] }}'
                ),
            ),
            [3260, 200],
        ),
        (
            if_true("Has a company?", f"={{{{ Boolean({HCOMPANY_ID}) }}}}"),
            [3480, 200],
        ),
        (
            hubspot(
                "Link contact to company",
                "PUT",
                f"={API}/crm/v4/objects/contact/{{{{ {HCONTACT_ID} }}}}/associations/default/company/{{{{ {HCOMPANY_ID} }}}}",
            ),
            [3700, 100],
        ),
        (
            switch(
                "Note action",
                f"={{{{ {HPLAN_JSON}.note.action }}}}",
                ["create", "append"],
                "none",
            ),
            [3920, 200],
        ),
        (
            hubspot(
                "Create note",
                "POST",
                f"{API}/crm/v3/objects/notes",
                j(
                    f"{{ properties: {HPLAN_JSON}.note.properties, associations: {to_contact(202)} }}"
                ),
            ),
            [4140, 60],
        ),
        (
            hubspot(
                "Append note",
                "PATCH",
                f"={API}/crm/v3/objects/notes/{{{{ {HPLAN_JSON}.note.id }}}}",
                j(f"{{ properties: {HPLAN_JSON}.note.properties }}"),
            ),
            [4140, 220],
        ),
        (if_true("Any tasks?", f"={{{{ {HPLAN_JSON}.tasks.length > 0 }}}}"), [4360, 200]),
        (
            hubspot(
                "Create tasks",
                "POST",
                f"{API}/crm/v3/objects/tasks/batch/create",
                j(
                    f"{{ inputs: {HPLAN_JSON}.tasks.map(t => ({{ properties: t, associations: {to_contact(204)} }})) }}"
                ),
            ),
            [4580, 100],
        ),
        (
            hubspot(
                "Mark contact",
                "PATCH",
                f"={API}/crm/v3/objects/contacts/{{{{ {HCONTACT_ID} }}}}",
                MARK_BODY,
            ),
            [4800, 200],
        ),
        (code("Build response", HANDOFF_RESPONSE_JS), [5020, 200]),
        (respond("Respond handed", j("$json")), [5240, 200]),
    ]
    edges = [
        ("Agency reply", 0, "Check key"),
        ("Check key", 0, "Key ok?"),
        ("Key ok?", 0, "Check reply"),
        ("Key ok?", 1, "Respond 401"),
        ("Check reply", 0, "Valid?"),
        ("Valid?", 0, "Ignored?"),
        ("Valid?", 1, "Respond 400"),
        ("Ignored?", 0, "Respond ignored"),
        ("Ignored?", 1, "Read contact"),
        ("Read contact", 0, "Read tasks"),
        ("Read tasks", 0, "Read notes"),
        ("Read notes", 0, "Has a domain?"),
        ("Has a domain?", 0, "Find company"),
        ("Has a domain?", 1, "Get owner"),
        ("Find company", 0, "Get owner"),
        ("Get owner", 0, "Plan"),
        ("Plan", 0, "Write?"),
        ("Write?", 0, "Company action"),
        ("Write?", 1, "Respond"),
        ("Company action", 0, "Create company"),
        ("Company action", 1, "Update company"),
        ("Company action", 2, "Upsert contact"),
        ("Company action", 3, "Upsert contact"),
        ("Create company", 0, "Upsert contact"),
        ("Update company", 0, "Upsert contact"),
        ("Upsert contact", 0, "Has a company?"),
        ("Has a company?", 0, "Link contact to company"),
        ("Has a company?", 1, "Note action"),
        ("Link contact to company", 0, "Note action"),
        ("Note action", 0, "Create note"),
        ("Note action", 1, "Append note"),
        ("Note action", 2, "Any tasks?"),
        ("Create note", 0, "Any tasks?"),
        ("Append note", 0, "Any tasks?"),
        ("Any tasks?", 0, "Create tasks"),
        ("Any tasks?", 1, "Mark contact"),
        ("Create tasks", 0, "Mark contact"),
        ("Mark contact", 0, "Build response"),
        ("Build response", 0, "Respond handed"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


# ---------- feature 11: account coverage (10th workflow) and the targeting capture (11th) ----------
# Nightly schedule (left OFF, 04:00, after the committee job) + a test webhook run only as a manual execution while the
# workflow is inactive. Test body: {} runs now, { dry_run: true } plans and returns the read-back without writing, { now }
# moves the clock. Reads: what the capture holds, the target accounts (one search), their contacts, and every contact whose
# email the people provider returns (by email, wherever it sits: an existing contact is never created twice), and the company
# links of those no target lists (a create whose link failed is linked on the next run). Writes, each behind a write gate: new
# contacts, then their company links and any repaired ones (the company exists first, so HubSpot makes no second one),
# contact updates (with any targeting removal), one post of the targeting events to the capture, then targeting adds (only
# after the post went through),
# then the AE requests that were filled.
def coverage_code(*glues: str, provider: bool = True) -> str:
    """hygiene.js's and committee.js's rules, the seats, coverage.js, the fixture provider and its CSV, then the glue files."""
    pure = lambda f: (HERE / f).read_text(encoding="utf-8").replace("\r\n", "\n").split("\nif (typeof module")[0]  # noqa: E731
    seats = json.dumps(json.loads((HERE / "seats.json").read_text(encoding="utf-8")), separators=(",", ":"))
    parts = [pure("hygiene.js"), pure("committee.js"), f"const COVERAGE_SEATS = {seats};", pure("coverage.js")]
    if provider:  # a real provider replaces coverage_provider.js and this CSV
        fixture = (HERE / "people-fixture.csv").read_text(encoding="utf-8").replace("\r\n", "\n")
        parts += [pure("coverage_provider.js"), f"const COVERAGE_FIXTURE = {json.dumps(fixture)};"]
    return "\n".join(parts + [(HERE / g).read_text(encoding="utf-8").replace("\r\n", "\n") for g in glues])


CAPTURE_PATH = "inbound-targeting-capture"
# the coverage job calls the capture on this n8n instance: push() pastes N8N_URL over the placeholder, the export keeps it
BASE_PLACEHOLDER = "__N8N_BASE_URL__"
CAPTURE_URL = f"{BASE_PLACEHOLDER}/webhook/{CAPTURE_PATH}"
COVERAGE_CONTACT_PROPS = [
    "email",
    "firstname",
    "lastname",
    "jobtitle",
    "createdate",
    "hs_buying_role",
    "buying_role_source",
    "committee_seat",
    "committee_seat_source",
    "email_status",
    "email_checked_at",
    "reports_to_email",
    "job_change",
    "former_seat",
    "targeting",
    "targeting_event_at",
]
COVERAGE_COMPANY_PROPS = ["domain", "name", "numberofemployees", "account_queue", "coverage_requested", TARGET_FIELD]
TARGET_SEARCH = j(
    f'{{ filterGroups: [{{ filters: [{{ propertyName: "{TARGET_FIELD}", operator: "EQ", value: "true" }}] }}],'
    f" properties: {json.dumps(COVERAGE_COMPANY_PROPS)}, sorts: [{{ propertyName: \"createdate\", direction: \"ASCENDING\" }}], limit: 100 }}"
)
CVPLAN = '$("Plan").first().json'

COVERAGE_SETTINGS_JS = """
const body = $('Test run').isExecuted ? ($('Test run').first().json.body || {}) : {};
return [{ json: coverageSettings(body, Date.now()) }];
"""

# never throws: a failed search is passed on as `error`, and coverageReads() throws it before anything is written
TARGET_IDS_JS = """
const r = $('Find target accounts').first().json;
if (r.statusCode !== 200) return [{ json: { error: `Find target accounts: HubSpot answered ${r.statusCode}`, companies: [], ids: [], total: 0, truncated: false } }];
const b = r.body || {};
const dom = (c) => String((c.properties || {}).domain || '').trim().toLowerCase().replace(/^www\\./, '');
// a real company marked as a target account keeps only its id, domain and flag: nothing else about it goes further
const companies = (b.results || []).map((c) => (isDemoDomain(dom(c))
  ? { id: String(c.id), properties: c.properties || {} }
  : { id: String(c.id), properties: { domain: dom(c), __TARGET__: 'true' } }));
const ids = companies.filter((c) => isDemoDomain(dom(c))).map((c) => c.id);
return [{ json: { companies, ids, total: Number(b.total || 0), truncated: Number(b.total || 0) > companies.length } }];
""".replace("__TARGET__", TARGET_FIELD)

# the contacts to read: those linked to a demo target account (by id), and every demo email the provider returns for those
# accounts today (by email), so a contact that exists anywhere blocks a create
CONTACT_READS_JS = """
try {
const run = $('Run settings').first().json;
const t = $('Target ids').first().json;
const r = $('Contacts of targets').first().json;
if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`Contacts of targets: HubSpot answered ${r.statusCode}`);
const ids = [...new Set(((r.body || {}).results || []).flatMap((x) => (x.to || []).map((y) => String(y.toObjectId))))];
const provider = coverageProvider(COVERAGE_FIXTURE);
const dom = (c) => String((c.properties || {}).domain || '').trim().toLowerCase().replace(/^www\\./, '');
const emails = [...new Set(t.companies.filter((c) => t.ids.includes(c.id)).flatMap((c) => provider.findPeople(dom(c), run.now))
  .map((p) => String(p.email || '').trim().toLowerCase()).filter((e) => isDemoEmail(e)))].sort();
const chunk = (xs) => Array.from({ length: Math.ceil(xs.length / 100) }, (_, i) => xs.slice(i * 100, i * 100 + 100));
const items = [
  ...chunk(ids).map((part) => ({ body: { properties: __PROPS__, inputs: part.map((id) => ({ id })) } })),
  ...chunk(emails).map((part) => ({ body: { properties: __PROPS__, idProperty: 'email', inputs: part.map((id) => ({ id })) } })),
];
return (items.length ? items : [{ body: { properties: [], inputs: [] } }]).map((json) => ({ json }));
} catch (e) {
  return [{ json: { error: String(e.message), body: { properties: [], inputs: [] } } }];
}
""".replace("__PROPS__", json.dumps(COVERAGE_CONTACT_PROPS))

# the created contacts' ids, by email; a create that came back short stops the run before anything is linked or posted
LINK_CREATED_JS = """
const p = $('Plan').first().json;
const made = $('Create contacts').all().flatMap((i) => i.json.results || []);
const ids = Object.fromEntries(made.map((c) => [String((c.properties || {}).email || '').toLowerCase(), String(c.id)]));
const missing = p.creates.filter((c) => !ids[c.email]).length;
if (missing) throw new Error(`Create contacts: no id came back for ${missing} of ${p.creates.length} contacts; nothing linked`);
return [{ json: { ids, inputs: p.creates.map((c) => ({ from: { id: c.company_id }, to: { id: ids[c.email] } })) } }];
"""

# fix B: the company links of every contact read by email that no target account lists. One the job created whose link then
# failed shows here with none, and the plan links it. Never throws: coverageReads() throws a passed-on `error` before any write
COMPANY_READS_JS = """
try {
const r = $('Contacts of targets').first().json;
const listed = new Set(((r.body || {}).results || []).flatMap((x) => (x.to || []).map((y) => String(y.toObjectId))));
const asked = $('Contact reads').all().map((i) => i.json);
const ids = new Set();
$('Read contacts').all().forEach((it, i) => {
  if (!asked[i] || asked[i].body.idProperty !== 'email') return;
  if (it.json.statusCode !== 200 && it.json.statusCode !== 207) return; // coverageReads() stops the run on it
  for (const c of (it.json.body || {}).results || []) if (!listed.has(String(c.id))) ids.add(String(c.id));
});
const all = [...ids].sort();
const parts = Array.from({ length: Math.ceil(all.length / 100) }, (_, i) => all.slice(i * 100, i * 100 + 100));
return (parts.length ? parts : [[]]).map((part) => ({ json: { body: { inputs: part.map((id) => ({ id })) } } }));
} catch (e) {
  return [{ json: { error: String(e.message), body: { inputs: [] } } }];
}
"""

# the company links to make: each created contact's (from Link created) and each repaired one's (the plan's links)
COMPANY_LINKS_JS = """
const p = $('Plan').first().json;
const made = $('Link created').isExecuted ? $('Link created').first().json.inputs : [];
return [{ json: { inputs: [...made, ...p.links.map((l) => ({ from: { id: l.company_id }, to: { id: l.contact_id } }))] } }];
"""

UPDATE_BATCHES_JS = """
return $('Plan').first().json.update_batches.map((inputs) => ({ json: { inputs } }));
"""

# a created contact's events get its new id here (the plan could not know it)
EVENTS_JS = """
const p = $('Plan').first().json;
const ids = $('Link created').isExecuted ? $('Link created').first().json.ids : {};
const events = [
  ...p.creates.flatMap((c) => c.events.map((e) => ({ ...e, contact_id: ids[c.email] || null }))),
  ...p.updates.flatMap((u) => u.events),
];
return [{ json: { events } }];
"""

# targeting ADDS are written only after their events are in: a failed post writes none (the next run posts again; the capture
# dedupes). Removals (a leaver, an email no longer verified) already went out with the contact update and never wait for the post.
TARGETING_WRITES_JS = """
const p = $('Plan').first().json;
const ev = $('Events').first().json.events;
const post = $('Post events').isExecuted ? $('Post events').first().json : null;
const posted = ev.length === 0 || Boolean(post && post.statusCode === 200);
const ids = $('Link created').isExecuted ? $('Link created').first().json.ids : {};
const inputs = !posted ? [] : [
  ...p.creates.filter((c) => c.targeting).map((c) => ({ id: ids[c.email], properties: c.targeting })),
  ...p.updates.filter((u) => u.targeting).map((u) => ({ id: u.id, properties: u.targeting })),
].filter((x) => x.id);
const batches = Array.from({ length: Math.ceil(inputs.length / 100) }, (_, i) => inputs.slice(i * 100, i * 100 + 100));
return [{ json: { posted, post_status: post ? post.statusCode : null, batches } }];
"""

TARGETING_BATCHES_JS = """
return $('Targeting writes').first().json.batches.map((inputs) => ({ json: { inputs } }));
"""

COMPANY_BATCHES_JS = """
return $('Plan').first().json.company_batches.map((inputs) => ({ json: { inputs } }));
"""

COVERAGE_SUMMARY_JS = """
const p = $('Plan').first().json;
const ran = (n) => $(n).isExecuted;
const t = $('Targeting writes').first().json;
return [{ json: { ...p, wrote: {
  contacts_created: ran('Link created') ? Object.values($('Link created').first().json.ids) : [],
  contacts_linked: ran('Associate companies') ? p.links.map((l) => l.contact_id) : [],
  contacts_updated: ran('Update contacts') ? p.update_batches.flat().map((u) => u.id) : [],
  events_posted: ran('Post events') ? $('Post events').first().json.statusCode === 200 : false,
  post_status: t.post_status,
  targeting_written: ran('Write targeting') ? t.batches.flat().length : 0,
  companies_updated: ran('Update companies') ? p.company_updates.map((u) => u.id) : [],
} } }];
"""


def capture_call(name: str, body: str) -> dict:
    """A POST to the targeting capture workflow's webhook (not HubSpot: no credential), never erroring."""
    return {
        "name": name,
        "type": "n8n-nodes-base.httpRequest",
        "typeVersion": 4.5,
        "parameters": {
            "method": "POST",
            "url": CAPTURE_URL,
            "sendHeaders": True,
            "headerParameters": {"parameters": [{"name": "x-capture-key", "value": KEY_PLACEHOLDER}]},
            "sendBody": True,
            "contentType": "json",
            "specifyBody": "json",
            "jsonBody": body,
            "options": {"response": {"response": {"neverError": True, "fullResponse": True}}},
        },
    }


def coverage_nodes() -> tuple[list[dict], list]:
    rules = coverage_code()
    gate = lambda name, cond: if_true(name, f"={{{{ {CVPLAN}.write && {cond} }}}}")  # noqa: E731
    batch_update = lambda name, obj: hubspot(  # noqa: E731
        name, "POST", f"{API}/crm/v3/objects/{obj}/batch/update", j("{ inputs: $json.inputs }")
    )
    nodes = [
        (
            {
                "name": "Every night",
                "type": "n8n-nodes-base.scheduleTrigger",
                "typeVersion": 1.2,
                "parameters": {"rule": {"interval": [{"field": "days", "daysInterval": 1, "triggerAtHour": 4}]}},
            },
            [0, 100],
        ),
        (
            {
                "name": "Test run",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {"httpMethod": "POST", "path": "inbound-coverage-test", "responseMode": "lastNode", "options": {}},
            },
            [0, 300],
        ),
        (code("Run settings", rules + COVERAGE_SETTINGS_JS), [220, 200]),
        # the seed's mode: { mark_targets: [domains] } marks those demo companies as target accounts and does nothing else
        (if_true("Mark targets?", "={{ $json.mode === 'mark_targets' }}"), [330, 200]),
        (hubspot("Find companies to mark", "POST", f"{API}/crm/v3/objects/companies/search", MARK_SEARCH, never_error=True), [440, -200]),
        (code("Plan marks", rules + PLAN_MARKS_JS), [660, -200]),
        (if_true("Marks?", '={{ $("Plan marks").first().json.write && $("Plan marks").first().json.updates.length > 0 }}'), [880, -200]),
        (hubspot("Mark targets", "POST", f"{API}/crm/v3/objects/companies/batch/update", j('{ inputs: $("Plan marks").first().json.updates }')), [1100, -300]),
        (code("Marks summary", MARKS_SUMMARY_JS), [1320, -200]),
        # reads
        (capture_call("Read captured", j("{ list: true }")), [440, 200]),
        (hubspot("Find target accounts", "POST", f"{API}/crm/v3/objects/companies/search", TARGET_SEARCH, never_error=True), [660, 200]),
        (code("Target ids", rules + TARGET_IDS_JS), [880, 200]),
        (if_true("Any targets?", "={{ $json.ids.length > 0 }}"), [1100, 200]),
        (
            hubspot("Contacts of targets", "POST", f"{API}/crm/v4/associations/companies/contacts/batch/read",
                    j('{ inputs: $("Target ids").first().json.ids.map(id => ({ id })) }'), never_error=True),
            [1320, 100],
        ),
        (code("Contact reads", rules + CONTACT_READS_JS), [1540, 100]),
        (
            hubspot("Read contacts", "POST", f"{API}/crm/v3/objects/contacts/batch/read", j("$json.body"),
                    never_error=True, pace_ms=150),
            [1760, 100],
        ),
        (code("Company reads", rules + COMPANY_READS_JS), [1870, 0]),
        (
            hubspot("Companies of found", "POST", f"{API}/crm/v4/associations/contacts/companies/batch/read", j("$json.body"),
                    never_error=True, pace_ms=150),
            [1980, 0],
        ),
        (code("Plan", coverage_code("coverage_reads_glue.js", "coverage_glue.js")), [2090, 200]),
        # writes. An IF in front of an HTTP node gets one item (else the call would run once per item): creates come first
        (gate("Creates?", f"{CVPLAN}.creates.length > 0"), [2200, 200]),
        (
            hubspot("Create contacts", "POST", f"{API}/crm/v3/objects/contacts/batch/create",
                    j(f"{{ inputs: {CVPLAN}.create_batches[0] }}")),
            [2420, 100],
        ),
        (code("Link created", LINK_CREATED_JS), [2640, 100]),
        (code("Company links", COMPANY_LINKS_JS), [2750, 200]),
        (gate("Links?", '$("Company links").first().json.inputs.length > 0'), [2800, 200]),
        (
            hubspot("Associate companies", "POST", f"{API}/crm/v4/associations/companies/contacts/batch/associate/default",
                    j('{ inputs: $("Company links").first().json.inputs }')),
            [2860, 100],
        ),
        (gate("Updates?", f"{CVPLAN}.update_batches.length > 0"), [3080, 200]),
        (code("Update batches", UPDATE_BATCHES_JS), [3300, 100]),
        (batch_update("Update contacts", "contacts"), [3520, 100]),
        (code("Events", EVENTS_JS), [3740, 200]),
        (gate("Post events?", '$("Events").first().json.events.length > 0'), [3960, 200]),
        (capture_call("Post events", j('{ events: $("Events").first().json.events }')), [4180, 100]),
        (code("Targeting writes", TARGETING_WRITES_JS), [4400, 200]),
        (gate("Targeting?", '$("Targeting writes").first().json.batches.length > 0'), [4620, 200]),
        (code("Targeting batches", TARGETING_BATCHES_JS), [4840, 100]),
        (batch_update("Write targeting", "contacts"), [5060, 100]),
        (gate("Company updates?", f"{CVPLAN}.company_batches.length > 0"), [5280, 200]),
        (code("Company batches", COMPANY_BATCHES_JS), [5500, 100]),
        (batch_update("Update companies", "companies"), [5720, 100]),
        (code("Summary", COVERAGE_SUMMARY_JS), [5940, 200]),
    ]
    chain = lambda *ns: [(a, 0, b) for a, b in zip(ns, ns[1:])]  # noqa: E731
    edges = [
        ("Every night", 0, "Run settings"),
        ("Test run", 0, "Run settings"),
        ("Run settings", 0, "Mark targets?"),
        ("Mark targets?", 0, "Find companies to mark"),
        ("Mark targets?", 1, "Read captured"),
        *chain("Find companies to mark", "Plan marks", "Marks?", "Mark targets", "Marks summary"),
        ("Marks?", 1, "Marks summary"),
        *chain("Read captured", "Find target accounts", "Target ids", "Any targets?"),
        *chain("Any targets?", "Contacts of targets", "Contact reads", "Read contacts", "Company reads", "Companies of found", "Plan"),
        ("Any targets?", 1, "Plan"),
        *chain("Plan", "Creates?", "Create contacts", "Link created", "Company links", "Links?", "Associate companies", "Updates?"),
        ("Creates?", 1, "Company links"),
        ("Links?", 1, "Updates?"),
        *chain("Updates?", "Update batches", "Update contacts", "Events"),
        ("Updates?", 1, "Events"),
        *chain("Events", "Post events?", "Post events", "Targeting writes"),
        ("Post events?", 1, "Targeting writes"),
        *chain("Targeting writes", "Targeting?", "Targeting batches", "Write targeting", "Company updates?"),
        ("Targeting?", 1, "Company updates?"),
        *chain("Company updates?", "Company batches", "Update companies", "Summary"),
        ("Company updates?", 1, "Summary"),
    ]
    return [n | {"position": pos} for n, pos in nodes], edges


# the 11th workflow: the outbound tool's webhook, as a stand-in that stores each targeting event once (contact id + seat).
# POST /webhook/inbound-targeting-capture { events: [...] } or { list: true }, header x-capture-key. Webhook only: kept ACTIVE.
def capture_nodes() -> tuple[list[dict], list]:
    nodes = [
        (
            {
                "name": "Targeting event",
                "type": "n8n-nodes-base.webhook",
                "typeVersion": 2.2,
                "parameters": {"httpMethod": "POST", "path": CAPTURE_PATH, "responseMode": "responseNode", "options": {}},
            },
            [0, 0],
        ),
        (code("Capture", coverage_code("capture_glue.js", provider=False)), [220, 0]),
        (respond("Respond", j("$json.body"), "={{ $json.status }}"), [440, 0]),
    ]
    edges = [("Targeting event", 0, "Capture"), ("Capture", 0, "Respond")]
    return [n | {"position": pos} for n, pos in nodes], edges


MARK_SEARCH = j(
    '{ filterGroups: [{ filters: [{ propertyName: "domain", operator: "IN", values: $("Run settings").first().json.mark_targets }] }],'
    f' properties: ["domain", "name", "{TARGET_FIELD}"], limit: 100 }}'
)

# a search with no domain to ask for is never read: there is nothing to mark
PLAN_MARKS_JS = """
const run = $('Run settings').first().json;
let m = { updates: [], already: 0, missing: [], companies: [] };
if (run.mark_targets.length) {
  const r = $('Find companies to mark').first().json;
  if (r.statusCode !== 200) throw new Error(`Find companies to mark: HubSpot answered ${r.statusCode}`);
  m = planTargetMarks(run.mark_targets, (r.body || {}).results || []);
}
return [{ json: { mode: run.mode, write: run.write, now: run.now_iso, asked: run.mark_targets, refused: run.refused, cut: run.cut, ...m } }];
"""

MARKS_SUMMARY_JS = """
const m = $('Plan marks').first().json;
const marked = $('Mark targets').isExecuted ? m.updates.map((u) => u.id) : [];
return [{ json: { ...m, wrote: { marked }, summary: `Mark target accounts: ${m.asked.length} demo domains asked (${m.refused} non-demo refused), ${m.companies.length} companies found, ${marked.length} marked, ${m.already} already marked, ${m.missing.length} not found.` } }];
"""

# the funnel report reads the target accounts' contacts by id only: no provider lookups (it plans nothing)
REPORT_CONTACT_READS_JS = """
try {
const t = $('Target ids').first().json;
const r = $('Contacts of targets').first().json;
if (r.statusCode !== 200 && r.statusCode !== 207) throw new Error(`Contacts of targets: HubSpot answered ${r.statusCode}`);
const ids = [...new Set(((r.body || {}).results || []).filter((x) => t.ids.includes(String(x.from?.id))).flatMap((x) => (x.to || []).map((y) => String(y.toObjectId))))].sort();
const parts = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, i * 100 + 100));
return (parts.length ? parts : [[]]).map((part) => ({ json: { body: { properties: __PROPS__, inputs: part.map((id) => ({ id })) } } }));
} catch (e) {
  return [{ json: { error: String(e.message), body: { properties: [], inputs: [] } } }];
}
""".replace("__PROPS__", json.dumps(COVERAGE_CONTACT_PROPS))


def coverage_report_nodes(x: int, y: int) -> list[tuple[dict, list[int]]]:
    """The funnel report's coverage section: the target accounts, their contacts by id, then counts. Reads only."""
    rules = coverage_code(provider=False)
    step = 220
    return [
        (hubspot("Find target accounts", "POST", f"{API}/crm/v3/objects/companies/search", TARGET_SEARCH, never_error=True), [x, y + 200]),
        (code("Target ids", rules + TARGET_IDS_JS), [x + step, y + 200]),
        (if_true("Any targets?", "={{ $json.ids.length > 0 }}"), [x + 2 * step, y + 200]),
        (
            hubspot("Contacts of targets", "POST", f"{API}/crm/v4/associations/companies/contacts/batch/read",
                    j('{ inputs: $("Target ids").first().json.ids.map(id => ({ id })) }'), never_error=True),
            [x + 3 * step, y + 100],
        ),
        (code("Coverage contact reads", rules + REPORT_CONTACT_READS_JS), [x + 4 * step, y + 100]),
        (
            hubspot("Read coverage contacts", "POST", f"{API}/crm/v3/objects/contacts/batch/read", j("$json.body"),
                    never_error=True, pace_ms=150),
            [x + 5 * step, y + 100],
        ),
        (code("Coverage section", coverage_code("coverage_reads_glue.js", "coverage_report_glue.js", provider=False)), [x + 6 * step, y + 200]),
    ]


# ---- the rep decision webhook's feature 11 branches: one change per call, a rep's seat, an AE's fill request ----
# POST /webhook/inbound-rep-decision with { email | contact_id, seat: <id or list> | "auto" } or
# { company_domain | company_id, seat, action: "fill_request" }, behind the shared key. A body carrying two kinds of change is a
# 400 before any branch. 400 / 404 / 409 / no-change answers reach no write.
COVERAGE_KIND_JS = """
const body = $('Rep decision').first().json.body;
const k = decisionKind(body);
return [{ json: { body, kind: typeof k === 'string' ? k : null, errors: typeof k === 'string' ? [] : [k.error] } }];
"""
CHECK_SEAT_JS = """
return [{ json: validateSeatOverride($('Rep decision').first().json.body || {}) }];
"""
CHECK_FILL_JS = """
return [{ json: validateFillRequest($('Rep decision').first().json.body || {}) }];
"""
SEAT_CONTACT_PROPS = ["email", "firstname", "lastname", "jobtitle", "committee_seat", "committee_seat_source"]
FILL_CONTACT_PROPS = ["email", "jobtitle", "hs_buying_role", "committee_seat", "committee_seat_source", "email_status",
                      "email_checked_at", "job_change", "former_seat"]
DSEAT = '$("Decide seat").first().json'
DFILL = '$("Decide fill").first().json'
CFILL = '$("Check fill").first().json'
KIND = "$('One kind').first().json.kind"


def coverage_decision_nodes() -> tuple[list[tuple[dict, list[int]]], list]:
    rules = coverage_code(provider=False)
    seat_url = (
        f"={{{{ '{API}/crm/v3/objects/contacts/' + encodeURIComponent($json.contact_id || $json.email)"
        " + '?' + ($json.contact_id ? '' : 'idProperty=email&')"
        f" + 'properties={','.join(SEAT_CONTACT_PROPS)}' }}}}"
    )
    fill_search = j(
        f'{{ filterGroups: [{{ filters: [{CFILL}.company_id ? {{ propertyName: "hs_object_id", operator: "EQ", value: {CFILL}.company_id }}'
        f' : {{ propertyName: "domain", operator: "EQ", value: {CFILL}.company_domain }}] }}],'
        f" properties: {json.dumps(COVERAGE_COMPANY_PROPS)}, limit: 10 }}"
    )
    fill_people = (
        '[...new Set(((($("Contacts of fill company").first().json.body || {}).results) || [])'
        ".flatMap(r => (r.to || []).map(t => String(t.toObjectId))))].slice(0, 100).map(id => ({ id }))"
    )
    y, z = 1700, 2100
    nodes = [
        (code("One kind", rules + COVERAGE_KIND_JS), [120, 300]),
        (if_true("One change?", "={{ $json.kind !== null }}"), [140, 300]),
        (respond("Respond 400 kind", j("{ status: 400, errors: $json.errors }"), 400), [300, 560]),
        (if_true("Seat?", f"={{{{ {KIND} === 'seat' }}}}"), [300, y - 200]),
        (if_true("Fill request?", f"={{{{ {KIND} === 'fill_request' }}}}"), [300, z - 200]),
        # a rep's seat
        (code("Check seat", rules + CHECK_SEAT_JS), [440, y]),
        (if_true("Seat valid?", "={{ $json.ok }}"), [660, y]),
        (respond("Respond 400 seat", j("{ status: 400, errors: $json.errors }"), 400), [880, y + 200]),
        (hubspot("Read seat contact", "GET", seat_url, never_error=True), [880, y]),
        (code("Decide seat", coverage_code("coverage_seat_glue.js", provider=False)), [1100, y]),
        (if_true("Write seat?", "={{ $json.write }}"), [1320, y]),
        (respond("Respond seat", j("$json"), "={{ $json.status }}"), [1540, y + 200]),
        (
            hubspot("Update seat contact", "PATCH", f"={API}/crm/v3/objects/contacts/{{{{ {DSEAT}.contact_id }}}}",
                    j(f"{{ properties: {DSEAT}.properties }}")),
            [1540, y],
        ),
        (respond("Respond seat recorded", j(f"{{ ...{DSEAT}, written: true }}")), [1760, y]),
        # an AE's fill request
        (code("Check fill", rules + CHECK_FILL_JS), [440, z]),
        (if_true("Fill valid?", "={{ $json.ok }}"), [660, z]),
        (respond("Respond 400 fill", j("{ status: 400, errors: $json.errors }"), 400), [880, z + 200]),
        (hubspot("Find fill company", "POST", f"{API}/crm/v3/objects/companies/search", fill_search, never_error=True), [880, z]),
        (code("Fill company", coverage_code("coverage_request_glue.js", provider=False) + "\nreturn [{ json: fillCompany() }];\n"), [1100, z]),
        (if_true("Read people?", "={{ $json.read_people }}"), [1320, z]),
        (
            hubspot("Contacts of fill company", "POST", f"{API}/crm/v4/associations/companies/contacts/batch/read",
                    j('{ inputs: [{ id: $("Fill company").first().json.company.id }] }'), never_error=True),
            [1540, z - 100],
        ),
        (
            hubspot("Read fill contacts", "POST", f"{API}/crm/v3/objects/contacts/batch/read",
                    j(f"{{ properties: {json.dumps(FILL_CONTACT_PROPS)}, inputs: {fill_people} }}"), never_error=True),
            [1760, z - 100],
        ),
        (code("Decide fill", coverage_code("coverage_request_glue.js", provider=False) + "\nreturn [{ json: fillDecision() }];\n"), [1980, z]),
        (if_true("Write fill?", "={{ $json.write }}"), [2200, z]),
        (respond("Respond fill", j("$json"), "={{ $json.status }}"), [2420, z + 200]),
        (
            hubspot("Update fill company", "PATCH", f"={API}/crm/v3/objects/companies/{{{{ {DFILL}.company_id }}}}",
                    j(f"{{ properties: {DFILL}.properties }}")),
            [2420, z],
        ),
        (respond("Respond fill recorded", j(f"{{ ...{DFILL}, written: true }}")), [2640, z]),
    ]
    edges = [
        ("Seat?", 0, "Check seat"),
        ("Seat?", 1, "Fill request?"),
        ("Fill request?", 0, "Check fill"),
        ("Fill request?", 1, "Check decision"),
        ("Check seat", 0, "Seat valid?"),
        ("Seat valid?", 0, "Read seat contact"),
        ("Seat valid?", 1, "Respond 400 seat"),
        ("Read seat contact", 0, "Decide seat"),
        ("Decide seat", 0, "Write seat?"),
        ("Write seat?", 0, "Update seat contact"),
        ("Write seat?", 1, "Respond seat"),
        ("Update seat contact", 0, "Respond seat recorded"),
        ("Check fill", 0, "Fill valid?"),
        ("Fill valid?", 0, "Find fill company"),
        ("Fill valid?", 1, "Respond 400 fill"),
        ("Find fill company", 0, "Fill company"),
        ("Fill company", 0, "Read people?"),
        ("Read people?", 0, "Contacts of fill company"),
        ("Read people?", 1, "Decide fill"),
        ("Contacts of fill company", 0, "Read fill contacts"),
        ("Read fill contacts", 0, "Decide fill"),
        ("Decide fill", 0, "Write fill?"),
        ("Write fill?", 0, "Update fill company"),
        ("Write fill?", 1, "Respond fill"),
        ("Update fill company", 0, "Respond fill recorded"),
    ]
    return nodes, edges


def connections(edges: list[tuple[str, int, str]]) -> dict:
    out: dict = {}
    for src, idx, dst in edges:
        outs = out.setdefault(src, {"main": []})["main"]
        while len(outs) <= idx:
            outs.append([])
        outs[idx].append({"node": dst, "type": "main", "index": 0})
    return out


EXPORT_NODE_KEYS = (
    "name",
    "type",
    "typeVersion",
    "position",
    "parameters",
    "credentials",
)


def export_copy(back: dict, secret_hash: str, base: str) -> str:
    """The workflow as committed: no node ids, webhook ids or real credential, and placeholders for the key hash and n8n URL."""
    real = cred()["hubspotAppToken"]
    nodes = []
    for n in back["nodes"]:
        m = {k: n[k] for k in EXPORT_NODE_KEYS if k in n}
        if "credentials" in m:
            m["credentials"] = CRED_PLACEHOLDER
        nodes.append(m)
    exported = json.dumps(
        {
            "name": back["name"],
            "nodes": nodes,
            "connections": back["connections"],
            "settings": back["settings"],
        },
        indent=1,
        ensure_ascii=False,
    ).replace(secret_hash, KEY_PLACEHOLDER).replace(base, BASE_PLACEHOLDER)
    assert secret_hash not in exported and base not in exported
    assert real["id"] not in exported and real["name"] not in exported, (
        "the real credential would be exported"
    )
    assert '"webhookId"' not in exported
    return exported


def push(kind: str, nodes: list[dict], edges: list, export: str) -> None:
    wf_id = workflow_id(kind)
    secret_hash = key_hash()
    base = env()["N8N_URL"].rstrip("/")
    for n in nodes:  # Check key (and the capture's key check and callers) hold the hash; the capture callers hold the base URL
        n["parameters"] = json.loads(
            json.dumps(n["parameters"]).replace(KEY_PLACEHOLDER, secret_hash).replace(BASE_PLACEHOLDER, base)
        )
    live = call("GET", f"/workflows/{wf_id}")
    old = {n["name"]: n for n in live["nodes"]}
    for n in nodes:  # keep node ids (and the webhook's id, so its URL stays the same)
        prev = old.get(n["name"], {})
        n["id"] = prev.get("id") or str(uuid.uuid4())
        if "webhookId" in prev:
            n["webhookId"] = prev["webhookId"]
    names = {n["name"] for n in nodes}
    assert all(s in names and d in names for s, _, d in edges), "edge to a missing node"
    body = {
        "name": live["name"],
        "nodes": nodes,
        "connections": connections(edges),
        "settings": SETTINGS,
    }
    call("PUT", f"/workflows/{wf_id}", body)
    back = call("GET", f"/workflows/{wf_id}")
    if kind in (
        "DECISION_ID",
        "HANDOFF_ID",
        "CAPTURE_ID",
    ):  # webhook only: active is safe because nothing runs it on a clock
        assert not any("scheduleTrigger" in n["type"] for n in back["nodes"]), (
            f"{back['name']} must not have a schedule"
        )
        if not back["active"]:
            call("POST", f"/workflows/{wf_id}/activate")
            back = call("GET", f"/workflows/{wf_id}")
        assert back["active"] is True, (
            f"{back['name']} is not active: its webhook will not listen"
        )
    if (
        kind == "WATCHDOG_ID"
    ):  # the schedule is the owner's call: never leave this file having switched it on
        assert back["active"] is False, (
            "SLA watchdog is active: its hourly schedule would run"
        )
    if kind == "FUNNEL_ID":  # and for the weekly funnel report schedule
        assert back["active"] is False, (
            "funnel report workflow is active: its weekly schedule would run"
        )
    if kind == "COMMITTEE_ID":  # and for the nightly buying-committee schedule
        assert back["active"] is False, (
            "buying committee workflow is active: its nightly schedule would run"
        )
    if kind == "COVERAGE_ID":  # and for the nightly account-coverage schedule
        assert back["active"] is False, (
            "account coverage workflow is active: its nightly schedule would run"
        )
    if kind == "HYGIENE_ID":  # same for the nightly hygiene schedule
        assert back["active"] is False, (
            "data hygiene workflow is active: its nightly schedule would run"
        )
    for n in nodes:
        got = next(b for b in back["nodes"] if b["name"] == n["name"])
        assert got["parameters"].get("jsCode") == n["parameters"].get("jsCode"), (
            f"live code differs in {n['name']}"
        )
    (HERE / export).write_text(export_copy(back, secret_hash, base), encoding="utf-8")
    print(
        f"{back['name']}: {len(back['nodes'])} nodes pushed, live code matches, exported {export}"
    )


def create(name: str, nodes: list[dict], edges: list, var: str) -> str:
    """First deploy of a new workflow: created inactive. Add the printed id to .env, then move it to FOLDER."""
    for n in nodes:
        n["id"] = str(uuid.uuid4())
        if n["type"] == "n8n-nodes-base.webhook":
            n["webhookId"] = str(uuid.uuid4())
    body = {
        "name": name,
        "nodes": nodes,
        "connections": connections(edges),
        "settings": SETTINGS,
    }
    made = call("POST", "/workflows", body)
    assert made["active"] is False
    print(f"created {name!r} (inactive): add {ID_KEYS[var]}={made['id']} to .env")
    return made["id"]


# (id variable, name used when this file creates it, node builder, exported copy), in deploy order
WORKFLOWS = [
    (
        "SETUP_ID",
        "Inbound lead routing: setup properties (run once)",
        "setup_nodes",
        "setup-workflow.json",
    ),
    (
        "ROUTING_ID",
        "Inbound lead routing (portfolio demo)",
        "routing_nodes",
        "workflow.json",
    ),
    (
        "RESET_ID",
        "Inbound routing: reset demo data (archive only)",
        "reset_nodes",
        "reset-workflow.json",
    ),
    ("WATCHDOG_ID", "Inbound CRM: SLA watchdog", "watchdog_nodes", "sla-workflow.json"),
    (
        "DECISION_ID",
        "Inbound CRM: rep decision",
        "decision_nodes",
        "decision-workflow.json",
    ),
    (
        "HYGIENE_ID",
        "Inbound CRM: data hygiene",
        "hygiene_nodes",
        "hygiene-workflow.json",
    ),
    ("FUNNEL_ID", "Inbound CRM: funnel report", "funnel_nodes", "funnel-workflow.json"),
    (
        "HANDOFF_ID",
        "Inbound CRM: outbound reply hand-off",
        "handoff_nodes",
        "handoff-workflow.json",
    ),
    (
        "COMMITTEE_ID",
        "Inbound CRM: buying committee",
        "committee_nodes",
        "committee-workflow.json",
    ),
    (
        "COVERAGE_ID",
        "Inbound CRM: account coverage",
        "coverage_nodes",
        "coverage-workflow.json",
    ),
    (
        "CAPTURE_ID",
        "Inbound CRM: targeting capture",
        "capture_nodes",
        "capture-workflow.json",
    ),
]


def export_offline() -> None:
    """Rebuild every committed *-workflow.json from this folder, as push() exports it, without .env or n8n."""
    global OFFLINE
    OFFLINE = True  # also when main() was called with --export after import, not from the command line
    for _, name, build, export in WORKFLOWS:
        nodes, edges = globals()[build]()
        names = {n["name"] for n in nodes}
        assert all(s in names and d in names for s, _, d in edges), "edge to a missing node"
        exported = json.dumps(
            {
                "name": name,
                "nodes": [{k: n[k] for k in EXPORT_NODE_KEYS if k in n} for n in nodes],
                "connections": connections(edges),
                "settings": SETTINGS,
            },
            indent=1,
            ensure_ascii=False,
        )
        assert '"webhookId"' not in exported
        (HERE / export).write_text(exported, encoding="utf-8")
        print(f"{name}: {len(nodes)} nodes, exported {export} (offline)")


def main() -> None:
    args = sys.argv[1:]
    if args not in ([], ["--export"]):  # before .env or n8n: a mistyped flag must not deploy
        raise SystemExit(
            "unknown argument: use no argument (live deploy) or --export (offline)"
        )
    if args == ["--export"]:
        export_offline()
        return
    cred()  # stop before any write if the HubSpot credential is not set
    missing = [w for w in WORKFLOWS if not workflow_id(w[0])]
    if missing:  # first deploy: make each missing workflow (inactive), print its id, push nothing
        for var, name, build, _ in missing:
            create(name, *globals()[build](), var)
        raise SystemExit(
            "add the printed ids to .env, then run python3 deploy.py again to push and export"
        )
    for var, _, build, export in WORKFLOWS:
        push(var, *globals()[build](), export)


if __name__ == "__main__":
    main()
