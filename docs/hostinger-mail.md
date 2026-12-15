# Hostinger Mail integration — Sprint 4B

Contract pinned to hostinger/mail-api openapi.json v1.6.0 blob d13cc76bd1597ef173df3e3e9885006fec5b62f3.
Provider origin https://api.mail.hostinger.com, GET /api/v1/me, paginated GET folders and GET INBOX messages. No write methods, attachments or message bodies requested. Provider date is mapped to receivedAt for compatibility; it may be message date rather than actual delivery time. No live token or credentials are committed.

## Configuration (server secret store)
- TUKUMAIL_INBOX_OWNER_ID: authorized Tuku Core subject; TUKUMAIL_INBOX_SERVICE_TOKEN: same dedicated secret as JakeOS.
- TUKUMAIL_HOSTINGER_API_TOKEN: selected-mailbox Agentic Mail API token from hPanel.
- TUKUMAIL_HOSTINGER_ACCOUNTS_JSON: explicit array of authorized mailbox addresses, e.g. ["jacob@tukutuku.org","info@tukutuku.org"]. No auto-enrollment of other discovered accounts.
- TUKUMAIL_HOSTINGER_WEBHOOK_SECRETS_JSON: object mapping each authorized mailbox to its unique Hostinger-generated webhook bearer. Configure an HTTPS POST /v1/webhooks/hostinger for message.received; test via hPanel. Do not commit secrets. Rotate/restart when revoking access.
- Optional TUKUMAIL_HOSTINGER_IMAP_FALLBACK=true plus existing TUKUMAIL_INBOX_ACCOUNTS_JSON: same mailbox addresses only. Fallback on transient provider/network failure, never authentication rejection or missing permission. Without Hostinger config the prior IMAP adapter is used.

GET /v1/inbox stays compatible with JakeOS; per-account unread count from INBOX folder, latest 15 messages per mailbox, provider status and transport. Message IDs use mailbox-scoped SHA-256 of Message-ID where available; otherwise transport identifiers. Cross-transport deduplication is best effort; old pre-release IDs will change. No message body storage. Unknown unread counts are null, not zero.

Webhooks authenticate by mailbox-specific secret; bounded JSON payload, rate limit, short in-memory replay deduplication, invalidate cache for the exact mailbox. Next authorized inbox read fetches fresh metadata; 30-second in-memory cache also handles read/unread changes not covered by incoming-message webhooks. No push to Pixel or durable queue in this increment. A process restart clears cache/replay state. Use a single replica for this increment; multi-replica needs shared invalidation. No webhook payload content executed or retained. Reverse proxy should enforce request body/time limits and HTTPS. Credentials with mailbox write authority remain privileged, despite GET-only adapter.

## Release gates
Run npm install (review/pin lockfile and audit IMAP dependency), npm run verify on Node 22, then staging with approved secrets. Validate discovered mailbox addresses, real INBOX counts vs webmail, message schema, webhook sample/test, read/unread refresh, fail-closed auth and timeout/fallback, cross-owner denial, and no secret logs. Check gateway response deadlines against JakeOS client; tune before production. Rotate tokens to test revocation. Confirm build/CI and Pixel integration before merging. No live authorization, webhook registration, production deployment or APK claimed.
