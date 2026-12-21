#!/usr/bin/env bash
# Only for the side-by-side deployment described in the upstream sync notes.
set -euo pipefail
cd "$(dirname "$0")/.."
old="${1:-../llm-gateway}"
test -f "$old/.env"
test -n "$(docker compose --project-directory "$old" ps -aq llm-gateway)"
docker compose -p gateway-upgrade --env-file "$old/.env" stop llm-gateway
docker compose --project-directory "$old" start llm-gateway
docker compose --project-directory "$old" ps llm-gateway
