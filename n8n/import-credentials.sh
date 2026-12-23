#!/usr/bin/env sh
# Creates the two HMAC credentials the workflows use, inside the running n8n
# container. The secrets come from your shell environment and are piped
# straight into n8n, which encrypts them with N8N_ENCRYPTION_KEY. Nothing is
# written to disk.
#
# Run from the repo root, after `docker compose up -d`:
#   export CONVEX_TO_N8N_SECRET=... N8N_TO_CONVEX_SECRET=...
#   sh n8n/import-credentials.sh
#
# The ids and names match the credential references in n8n/workflows/*.json,
# so importing the workflows afterwards links them automatically.
set -eu

: "${CONVEX_TO_N8N_SECRET:?Set CONVEX_TO_N8N_SECRET (the same value Convex has)}"
: "${N8N_TO_CONVEX_SECRET:?Set N8N_TO_CONVEX_SECRET (the same value Convex has)}"

node -e '
const credential = (id, name, hmacSecret) => ({ id, name, type: "crypto", data: { hmacSecret } });
process.stdout.write(JSON.stringify([
  credential("LendLoopCvx2N8n1", "LendLoop: Convex to n8n", process.env.CONVEX_TO_N8N_SECRET),
  credential("LendLoopN8n2Cvx1", "LendLoop: n8n to Convex", process.env.N8N_TO_CONVEX_SECRET),
]));
' | docker compose exec -T n8n n8n import:credentials --input=/dev/stdin
