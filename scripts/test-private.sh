#!/usr/bin/env bash
# Local regression suite for the private fork. Requires backend uv sync and frontend npm ci.
set -euo pipefail
cd "$(dirname "$0")/../backend"
.venv/bin/python -m pytest -q \
  tests/integration/test_kettu_quotas.py \
  tests/integration/test_api_key_spending_limits.py \
  tests/integration/test_provider_delete.py \
  tests/integration/test_config_backup.py \
  tests/integration/test_private_routes.py \
  tests/unit/test_private_upgrade.py
cd ../frontend
npm test -- src/lib/__tests__/privateQuotas.test.tsx src/lib/__tests__/privateModels.test.tsx src/lib/__tests__/privatePreview.test.ts src/lib/__tests__/privateBackup.test.tsx
