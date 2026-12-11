#!/bin/sh
# Run a command with the Mux API token from the mux CLI's saved login.
#
#   scripts/mux-env.sh node backend/server.js
#
# It sets MUX_TOKEN_ID and MUX_TOKEN_SECRET for that command only, from the
# CLI's active environment. `mux auth status` names that environment and
# `mux env switch` changes it. Nothing is printed and nothing is written, so
# the token never reaches a file in this repo or an agent's transcript.
#
# If both variables are already set, they are kept, as the CLI itself does.
set -eu

[ $# -gt 0 ] || { echo "usage: scripts/mux-env.sh COMMAND [ARG...]" >&2; exit 2; }

if [ -n "${MUX_TOKEN_ID:-}" ] && [ -n "${MUX_TOKEN_SECRET:-}" ]; then
  exec "$@"
fi

config="$HOME/.config/mux/config.json"
command -v jq >/dev/null || { echo "mux-env: needs jq" >&2; exit 1; }
[ -r "$config" ] || { echo "mux-env: no saved login at $config. Run: mux login" >&2; exit 1; }

# An environment keeps its token pair in a `token` block. One saved by an
# older CLI keeps it at the top level.
entry='.environments[.defaultEnvironment // ""] | (.token // .)'
id=$(jq -r "$entry | .tokenId // empty" "$config")
secret=$(jq -r "$entry | .tokenSecret // empty" "$config")

if [ -z "$id" ] || [ -z "$secret" ]; then
  echo "mux-env: the CLI's active environment has no access token pair." >&2
  echo "Check it with: mux auth status. Pick another with: mux env switch NAME" >&2
  exit 1
fi

MUX_TOKEN_ID=$id MUX_TOKEN_SECRET=$secret exec "$@"
