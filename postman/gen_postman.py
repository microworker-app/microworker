"""Generate a Postman v2.1 collection + environment from the live OpenAPI document.

usage: python3 gen_postman.py ../openapi.json
Writes microworker.postman_collection.json and microworker.postman_environment.json beside this file.
"""
import json
import os
import sys
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
spec = json.load(open(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "openapi.json")))
NS = uuid.UUID("5b0f0f2e-6d4b-4f2e-9a8e-6d6963726f77")  # stable ids across regenerations

# Hand-written request bodies: realistic, and valid against the schemas.
BODIES = {
    "priceGuide": {
        "title": "Test our signup flow",
        "instructions": "1. Open https://example.com/signup\n2. Create an account with a new email\n3. Tell us one thing that confused you",
        "proofs": [{"type": "screenshot", "note": "Your account page after signing up"}],
        "target_countries": ["US"],
    },
    "createTask": {
        "title": "Test our signup flow",
        "instructions": "1. Open https://example.com/signup\n2. Create an account with a new email\n3. Tell us one thing that confused you",
        "reward_minor": 25,
        "slots_total": 20,
        "proofs": [
            {"type": "screenshot", "note": "Your account page after signing up"},
            {"type": "text", "note": "One thing that confused you"},
        ],
        "target_countries": ["US", "GB"],
    },
    "updateTask": {"title": "Test our new signup flow"},
    "rejectSubmission": {"rejection_reason": "The screenshot does not show the account page."},
    "createWebhook": {
        "url": "https://example.com/microworker/webhook",
        "events": ["submission.created", "submission.approved", "submission.rejected", "task.completed"],
    },
    "confirmConversion": {"click": "mwc_0123456789abcdef0123456789abcdef", "reference": "user-1001"},
}
PATH_EXAMPLES = {"id": "1", "mediaId": "1", "file": "example.png"}
QUERY_EXAMPLES = {"page": "1", "pageSize": "25", "limit": "20"}
QUERY_BY_OP = {("listTasks", "status"): "open", ("listSubmissions", "status"): "pending"}
EXTRA_NOTES = {
    "updateTask": "Edit a draft with any TaskUpdate field, or send `{\"action\": \"pause\"}`, `{\"action\": \"unpause\"}` or `{\"action\": \"cancel\"}` for a funded task.",
    "addTaskMedia": "Attach up to 4 pictures or videos to a draft. Repeat `media` for each file; `step_index` (one per file, 0-based) ties a file to an instruction step.",
    "getProofFile": "Use a file name from a submission's `screenshot_paths`. The answer is the image itself.",
    "confirmConversion": "Postback tasks only: confirm a real sign-up with the worker's `mw_click` code. Confirming the same click again pays nothing more (`already: true`).",
}


def rid(*parts):
    return str(uuid.uuid5(NS, "/".join(parts)))


def first_enum(schema):
    if not schema:
        return None
    if schema.get("enum"):
        return str(schema["enum"][0])
    if "default" in schema:
        return str(schema["default"])
    return None


def request_item(path, method, op):
    op_id = op["operationId"]
    params = op.get("parameters", [])
    segs = [s for s in path.strip("/").split("/")]
    url_path = [(":" + s[1:-1]) if s.startswith("{") else s for s in segs]
    variables, query = [], []
    for p in params:
        if p.get("in") == "path":
            variables.append({"key": p["name"], "value": PATH_EXAMPLES.get(p["name"], "1"), "description": p.get("description") or p["name"]})
        elif p.get("in") == "query":
            value = QUERY_BY_OP.get((op_id, p["name"])) or QUERY_EXAMPLES.get(p["name"]) or first_enum(p.get("schema")) or ""
            enum = p.get("schema", {}).get("enum")
            desc = p.get("description") or ""
            if enum:
                desc = (desc + " " if desc else "") + "One of: " + ", ".join(map(str, enum)) + "."
            query.append({"key": p["name"], "value": value, "disabled": True, "description": desc.strip()})
    raw = "{{baseUrl}}/" + "/".join(url_path)
    if query:
        raw += "?" + "&".join(f"{q['key']}={q['value']}" for q in query)
    url = {"raw": raw, "host": ["{{baseUrl}}"], "path": url_path}
    if variables:
        url["variable"] = variables
    if query:
        url["query"] = query

    headers = [{"key": "Accept", "value": "application/json"}] if op_id != "getProofFile" else []
    body = None
    content = (op.get("requestBody") or {}).get("content", {})
    if "multipart/form-data" in content:
        body = {
            "mode": "formdata",
            "formdata": [
                {"key": "media", "type": "file", "src": [], "description": "A picture or video (repeat for more files)."},
                {"key": "step_index", "value": "0", "type": "text", "description": "Optional, one per file: the 0-based instruction step."},
            ],
        }
    elif "application/json" in content or op_id in BODIES:
        example = BODIES.get(op_id, {})
        body = {"mode": "raw", "raw": json.dumps(example, indent=2), "options": {"raw": {"language": "json"}}}
        headers.append({"key": "Content-Type", "value": "application/json"})

    scope = op.get("x-scope")
    description = op.get("summary", "")
    if op.get("description"):
        description += "\n\n" + op["description"]
    if op_id in EXTRA_NOTES:
        description += "\n\n" + EXTRA_NOTES[op_id]
    if scope:
        description += f"\n\nKey scope: `{scope}`."
    description += f"\n\noperationId: `{op_id}`"

    request = {"method": method.upper(), "header": headers, "url": url, "description": description}
    if body:
        request["body"] = body
    return {"id": rid("item", op_id), "name": op.get("summary") or op_id, "request": request, "response": []}


folders = {t["name"]: [] for t in spec.get("tags", [])}
for path, item in spec["paths"].items():
    for method, op in item.items():
        if method not in ("get", "post", "put", "patch", "delete"):
            continue
        tag = (op.get("tags") or ["Other"])[0]
        folders.setdefault(tag, []).append(request_item(path, method, op))

collection = {
    "info": {
        "_postman_id": rid("collection"),
        "name": "Microworker API",
        "description": spec["info"].get("description", "") + "\n\nDocumentation: https://microworker.app/developers/\nOpenAPI: https://microworker.app/api/v1/openapi.json",
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
        "version": spec["info"].get("version", "1.0.0"),
    },
    "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{apiKey}}", "type": "string"}]},
    "variable": [
        {"key": "baseUrl", "value": spec["servers"][0]["url"], "type": "string"},
    ],
    "item": [
        {"id": rid("folder", name), "name": name, "item": items}
        for name, items in folders.items() if items
    ],
}
environment = {
    "id": rid("environment"),
    "name": "Microworker (production)",
    "values": [
        {"key": "baseUrl", "value": spec["servers"][0]["url"], "type": "default", "enabled": True},
        {"key": "apiKey", "value": "", "type": "secret", "enabled": True},
    ],
    "_postman_variable_scope": "environment",
}
json.dump(collection, open(os.path.join(HERE, "microworker.postman_collection.json"), "w"), indent=2)
json.dump(environment, open(os.path.join(HERE, "microworker.postman_environment.json"), "w"), indent=2)
n = sum(len(f["item"]) for f in collection["item"])
print(f"collection: {n} requests in {len(collection['item'])} folders; environment: {len(environment['values'])} variables")
