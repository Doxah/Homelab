#!/bin/sh
# Garde-fou : avec ANTHROPIC_API_KEY, Claude Code utiliserait l'API facturée au lieu de l'abonnement Pro.
set -eu
if [ -n "${ANTHROPIC_API_KEY+x}" ]; then
  echo "ERREUR : ANTHROPIC_API_KEY est définie dans le conteneur. La retirer (seul CLAUDE_CODE_OAUTH_TOKEN est permis)." >&2
  exit 1
fi
exec node /app/server.js
