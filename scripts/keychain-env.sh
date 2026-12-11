#!/bin/sh
# Run a command with the Caprid and Anthropic API keys from the macOS Keychain.
#
#   scripts/keychain-env.sh node detector/index.js
#
# Sets CAPRID_API_KEY (service app.caprid.com) and ANTHROPIC_API_KEY (service
# api.anthropic.com), both under the account api-key, for that command only.
# Nothing is printed and nothing is written. A key that is already set is kept.
# Combine with scripts/mux-env.sh for a program that also needs the Mux token.
set -eu

[ $# -gt 0 ] || { echo "usage: scripts/keychain-env.sh COMMAND [ARG...]" >&2; exit 2; }

read_key() {
  security find-generic-password -s "$1" -a api-key -w 2>/dev/null || {
    echo "keychain-env: no Keychain item for service $1, account api-key" >&2
    exit 1
  }
}

if [ -z "${CAPRID_API_KEY:-}" ]; then
  CAPRID_API_KEY=$(read_key app.caprid.com)
fi
if [ -z "${ANTHROPIC_API_KEY:-}" ]; then
  ANTHROPIC_API_KEY=$(read_key api.anthropic.com)
fi
export CAPRID_API_KEY ANTHROPIC_API_KEY
exec "$@"
