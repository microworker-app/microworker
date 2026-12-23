#!/usr/bin/env bash
# Microworker API in three calls. Make a key at https://microworker.app/developers/ and run:
#   MW_KEY=mwk_… ./quickstart.sh
# "dry_run": true checks everything and charges nothing — remove it to post for real.
set -euo pipefail
API=https://microworker.app/api/v1
AUTH="Authorization: Bearer ${MW_KEY:?set MW_KEY to your API key}"

# 1. Check the key
curl -sS "$API/me" -H "$AUTH"; echo

# 2. Post a task and pay for it in one call (here: a free dry run)
curl -sS -X POST "$API/tasks" -H "$AUTH" -H "Content-Type: application/json" -d '{
  "title": "Screenshot our home page",
  "instructions": "1. Open https://example.com\n2. Screenshot it",
  "proofs": [{"type": "screenshot", "note": "Our home page"}],
  "reward_minor": 5, "slots_total": 20,
  "fund": true, "dry_run": true
}'; echo

# 3. Read the proofs as they arrive
curl -sS "$API/submissions?limit=20" -H "$AUTH"; echo
