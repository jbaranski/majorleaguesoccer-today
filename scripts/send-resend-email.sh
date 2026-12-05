#!/usr/bin/env bash
# Sends a single email via the Resend API.
#
# Required env vars:
#   RESEND_API_KEY  Resend API key
#   FROM_EMAIL      Sender address
#   TO_EMAIL        Recipient address
#   SUBJECT         Email subject line
#   BASE_HTML       Raw HTML with {{UNSUBSCRIBE_URL}} placeholder
#   UNSUBSCRIBE_URL Value substituted for the placeholder
#   IDEMPOTENCY_KEY Resend Idempotency-Key (max 256 chars); Resend sends at most one email per key in 24 hours
#
# Exits 0 on success, or when Resend reports this key was already used (the email was not sent again).
# Exits 1 on missing env var or any other non-2xx HTTP response.

set -euo pipefail
IFS=$'\n\t'

# Validate required env vars — :? prints to stderr and exits 1 if unset/empty
: "${RESEND_API_KEY:?Required env var RESEND_API_KEY is not set}"
: "${FROM_EMAIL:?Required env var FROM_EMAIL is not set}"
: "${TO_EMAIL:?Required env var TO_EMAIL is not set}"
: "${SUBJECT:?Required env var SUBJECT is not set}"
: "${BASE_HTML:?Required env var BASE_HTML is not set}"
: "${UNSUBSCRIBE_URL:?Required env var UNSUBSCRIBE_URL is not set}"
: "${IDEMPOTENCY_KEY:?Required env var IDEMPOTENCY_KEY is not set}"

if ((${#IDEMPOTENCY_KEY} > 256)); then
  echo "Error: IDEMPOTENCY_KEY is ${#IDEMPOTENCY_KEY} characters; Resend allows 256" >&2
  exit 1
fi

EMAIL_HTML="${BASE_HTML//\{\{UNSUBSCRIBE_URL\}\}/${UNSUBSCRIBE_URL}}"
readonly EMAIL_HTML

PAYLOAD=$(jq -n \
  --arg from "MLS Today <${FROM_EMAIL}>" \
  --arg to "${TO_EMAIL}" \
  --arg subject "${SUBJECT}" \
  --arg html "${EMAIL_HTML}" \
  --arg unsub "${UNSUBSCRIBE_URL}" \
  '{from: $from, to: [$to], subject: $subject, html: $html,
    headers: {
      "List-Unsubscribe": ("<" + $unsub + ">"),
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
    }}')
readonly PAYLOAD

RESPONSE_BODY=$(mktemp)
trap 'rm -f "${RESPONSE_BODY}"' EXIT

HTTP_STATUS=$(curl -s -w "%{http_code}" \
  --max-time 30 \
  -o "${RESPONSE_BODY}" \
  -X POST https://api.resend.com/emails \
  -H "Authorization: Bearer ${RESEND_API_KEY}" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: ${IDEMPOTENCY_KEY}" \
  -d "$PAYLOAD") || {
  echo "curl failed (network or timeout error)" >&2
  exit 1
}
readonly HTTP_STATUS

# 409 means the key was already used: with different content (e.g. a rerun after a data fix), or by a request
# still in flight. Either way this recipient already has, or is getting, this date's email; don't send again.
if [[ "${HTTP_STATUS}" -eq 409 ]]; then
  ERROR_NAME=$(jq -r '.name // empty' "${RESPONSE_BODY}" 2> /dev/null || true)
  if [[ "${ERROR_NAME}" == "invalid_idempotent_request" ]] || [[ "${ERROR_NAME}" == "concurrent_idempotent_requests" ]]; then
    echo "Skipped: already sent with this idempotency key in the last 24 hours (${ERROR_NAME}); use force_resend to send again" >&2
    exit 0
  fi
fi

if [[ "${HTTP_STATUS}" -lt 200 ]] || [[ "${HTTP_STATUS}" -ge 300 ]]; then
  echo "Resend API returned HTTP ${HTTP_STATUS}" >&2
  cat "${RESPONSE_BODY}" >&2
  exit 1
fi
