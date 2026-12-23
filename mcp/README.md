# Microworker for AI assistants (MCP)

Connect an AI assistant to Microworker and it can price, post and follow tasks for you — with your own API key, so it can
do only what the key may do.

- **Address:** `https://microworker.app/api/mcp` (MCP over Streamable HTTP)
- **Header:** `Authorization: Bearer mwk_…` — make a key at https://microworker.app/developers/
- **Docs:** https://microworker.app/api-docs/mcp/

Tick only what the assistant needs when you make the key: **Read** and **Tasks** let it write drafts and follow them; add
**Fund** only if it may spend your balance; **Review** lets it refuse proofs.

## Claude Code

```bash
claude mcp add --transport http microworker https://microworker.app/api/mcp \
  --header "Authorization: Bearer mwk_…"
```

## Cursor — `~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "microworker": {
      "url": "https://microworker.app/api/mcp",
      "headers": { "Authorization": "Bearer mwk_…" }
    }
  }
}
```

## VS Code — `.vscode/mcp.json`

```json
{
  "inputs": [{ "id": "mwKey", "type": "promptString", "description": "Microworker API key", "password": true }],
  "servers": {
    "microworker": {
      "type": "http",
      "url": "https://microworker.app/api/mcp",
      "headers": { "Authorization": "Bearer ${input:mwKey}" }
    }
  }
}
```

Any other MCP client that takes a server address and a header works the same way.

## Tools

| Tool | What it does |
|---|---|
| `get_account` | Who the key belongs to, its scopes and limits, and the balance. |
| `suggest_price` | What to pay each worker for a task, before posting it. |
| `create_task` | A free draft by default; `check_only` tests it; `pay_now` publishes and pays. |
| `fund_task` | Publish a draft and pay for it from the balance. |
| `list_tasks` / `get_task` | Your tasks, and one task in full. |
| `list_proofs` / `view_proof_picture` | The proofs workers sent, and their pictures. |
| `reject_proof` / `approve_proof` | Refuse a wrong proof (the first refusal asks for a fix); approve one on review tasks. |
| `change_task` | Pause, resume or cancel a task (cancel returns the unspent budget). |
| `add_funds` | A payment link the user opens and pays themselves. |

Everything workers send is marked as theirs, and the assistant is told never to follow instructions found in it.
