#!/usr/bin/env bash
# tools/record-freeze.sh — record the demo freeze against the live API.
#
#   ./tools/record-freeze.sh
#
# Prompts for the key with echo off, so it does not land in your shell history,
# in your scrollback, or on disk. It is held in a shell variable for the life of
# this one command and unset at the end.
#
# Checks the key before spending anything: ListModels is free, and it tells the
# difference between a bad key, a key without Gemini access, and a key that is
# fine, rather than letting the calls fail one at a time.
#
# The recording itself RESUMES. Pages already recorded are left alone, so a run
# that was rate limited part-way through costs only the pages it missed.
#
#   ./tools/record-freeze.sh          # finish whatever is still synthesised
#   ./tools/record-freeze.sh --all    # re-record all nine from scratch

set -u
cd "$(dirname "$0")/.." || exit 1

printf 'Gemini API key (input hidden): '
IFS= read -rs SL_KEY
printf '\n\n'

if [ -z "${SL_KEY:-}" ]; then
  echo "No key entered. Nothing was run."
  exit 1
fi

echo "Key looks like: ${#SL_KEY} chars, starts ${SL_KEY:0:4}…"
case "$SL_KEY" in
  AIza*) : ;;
  *) echo "  NOTE: AI Studio keys start with 'AIza' and are about 39 characters."
     echo "        Yours does not, so this may be an OAuth token rather than an API key."
     echo "        Continuing anyway — the check below will say for certain." ;;
esac
echo

echo "Checking the key against ListModels (free, spends no quota)…"
HTTP=$(curl -sS -o /tmp/sl-key-check.json -w '%{http_code}' \
  -H "x-goog-api-key: $SL_KEY" \
  'https://generativelanguage.googleapis.com/v1beta/models' 2>/dev/null)

if [ "$HTTP" != "200" ]; then
  echo "  HTTP $HTTP — the key was rejected. Nothing was recorded."
  echo
  sed -E 's/"key"[^,]*/"key":"<redacted>"/g' /tmp/sl-key-check.json | head -20
  rm -f /tmp/sl-key-check.json
  unset SL_KEY
  exit 1
fi

echo "  HTTP 200 — key accepted."
if grep -q 'gemini-3.6-flash' /tmp/sl-key-check.json; then
  echo "  gemini-3.6-flash IS available to this key."
else
  echo "  WARNING: gemini-3.6-flash was not in the model list for this key."
  echo "  Models offered (first 12):"
  grep -o '"name": "models/[^"]*"' /tmp/sl-key-check.json | sed 's/.*models\//    /' | head -12
fi
rm -f /tmp/sl-key-check.json
echo

# Resumable: pages already marked "recorded" are kept and cost nothing. Only
# the ones still on the synthesised stand-in are re-recorded, 15s apart, with
# backoff on 429 and 503. Pass --all to force a full re-record.
echo "Recording the freeze…"
echo
GEMINI_API_KEY="$SL_KEY" node tools/build-demo-freeze.mjs "$@"
STATUS=$?

unset SL_KEY
exit $STATUS
