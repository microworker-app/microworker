# Microworker API — client libraries, examples and AI-assistant setup

[Microworker](https://microworker.app/) posts small paid online tasks that real people do — app and website tests, surveys,
data checks, AI training data. You post a task from your own server, workers send proof, our checks decide each proof
within seconds, and you pay only for approved work.

- **API reference:** https://microworker.app/api-docs/ (with a "Test request" button to try calls)
- **Guide:** https://microworker.app/api-docs/guide/ · **Error codes:** https://microworker.app/api-docs/errors/
- **API keys:** https://microworker.app/developers/
- **OpenAPI 3.1:** https://microworker.app/api/v1/openapi.json (a copy is in [`openapi/`](openapi/))
- **Status:** https://microworker-app.github.io/microworker/ (checked from GitHub about every 5 minutes; [`status/`](status/))

## Quickstart

```bash
API=https://microworker.app/api/v1
AUTH="Authorization: Bearer $MW_KEY"

curl $API/me -H "$AUTH"                       # 1. check the key

curl -X POST $API/tasks -H "$AUTH" \
  -H "Content-Type: application/json" \
  -d '{"title": "Screenshot our home page",
  "instructions": "1. Open https://example.com\n2. Screenshot it",
  "proofs": [{"type": "screenshot", "note": "Our home page"}],
  "reward_minor": 5, "slots_total": 20,
  "fund": true, "dry_run": true}'              # 2. post and pay — dry_run checks, charges nothing

curl "$API/submissions?limit=20" -H "$AUTH"   # 3. read the proofs
```

That task costs 20 × $0.05 = $1.00 for the workers + a 10% fee of $0.10 = $1.10. Amounts are whole US cents.

## What is here

| Folder | What |
|---|---|
| [`js/`](js/) | JavaScript / TypeScript client — zero dependencies, Node 18+. `npm install https://microworker.app/api-docs/sdk/microworker-1.0.0.tgz` |
| [`python/`](python/) | Python client — standard library only, Python 3.9+. `pip install microworker` |
| [`examples/`](examples/) | Runnable examples: curl, posting a task and following its proofs, webhook receivers (Node and Python) |
| [`mcp/`](mcp/) | Connect Claude Code, Cursor, VS Code or any MCP client to `https://microworker.app/api/mcp` |
| [`postman/`](postman/) | Postman collection and environment |
| [`openapi/`](openapi/) | A copy of the OpenAPI document (the live one is canonical) |
| [`gen/`](gen/) | How both clients are generated from the OpenAPI document |
| [`status/`](status/) | The status page: checks the website and the API from GitHub and publishes the page |

Every API operation is a method of both clients, generated from the OpenAPI document, with typed errors, safe retries,
webhook signature checks and strict field checking.

## Help

Write to contact@microworker.app (quote the `request_id` of a call when it is about one) or open an issue here.
Security problems: https://microworker.app/.well-known/security.txt

## License

The client libraries and examples are MIT-licensed ([LICENSE](LICENSE)). Using the API itself is subject to
https://microworker.app/terms/.
