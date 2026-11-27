# ADR-0060: The Workshop and Clanker Audit

## Status

Proposed

## Date

2026-11-27

## Related

- `platform/extensions/registry.ts`, `sdk/core/extensions/`: the extension SDK the plugin manifest uses
- `platform/extensions/clanker-audit/`: the audit script, its guide, the report renderer and the plugin manifest
- `platform/server/http/nip98.ts`, `platform/server/http/clankerAudit.ts`: NIP-98 auth and the admin routes
- `platform/web/routes/_admin-layout/admin/security.tsx`, `plugins.tsx`: the admin pages
- `platform/extensions/workshop/catalog.ts`, `platform/web/routes/workshop.tsx`: the marketplace
- `scripts/ops/clanker-audit.{service,timer,path}`, `docs/clanker-audit.md`: how to run it
- ADR-0035 (relay monitor): the same "timer writes a file, the server serves it" pattern

## Context

Plebeian has an extension SDK but nowhere to find, share or explain extensions. We want a marketplace with two kinds of listing:

- **Plugins** work with a Plebeian site and add to it.
- **Apps** are complete programs in their own right.

Anyone can make either and share it with the community.

The first real plugin is Clanker Audit: a weekly, read-only security check-up of the site and its server. Every finding carries the answer — what it means, the fix, and a prompt to hand to an AI agent (a "clanker"). It must stay optional for an instance, be self-contained so it can become a napplet later, and keep its report away from the public.

## Decision

1. **The Workshop at `/workshop`.** Plugins and Apps tabs, search, categories, a detail page, an install sheet and a Share-yours sheet. `workshop` is a reserved, compiled-in route name.
2. **An honest catalogue.** Until listings are signed Nostr events, `catalog.ts` is the catalogue. Clanker Audit is the only plugin marked available; other plugins are listed as ideas ("Wanted") with no maker. Apps link to their public code. No install counts, reviews or reproductions are shown that have not happened.
3. **`plebeian.plugin.json`.** Share-yours builds and validates this manifest (`$schema: plebeian.workshop/1`: kind, id, version, description, code link, capabilities for plugins, price free or in sats) for the maker to put in their repository. Publishing it on Nostr is a later decision, with its own event kind, code, tests and docs. This ADR adds no event kind.
4. **Clanker Audit runs outside the web process.** A systemd timer runs the Python script as root (it has to read the firewall, SSH and other accounts), weekly on Monday at 06:00. It writes `CLANKER_AUDIT_FILE`. "Run audit now" writes a `run-requested` flag file beside it, and a systemd path unit starts the run. The web process never runs the audit or gains root.
5. **The report is admin-only, by NIP-98.** `GET /api/admin/security` and `POST /api/admin/security/run` need an `Authorization: Nostr <base64 event>` header: kind 27235, `created_at` within 60 s, a `u` tag whose path matches the request, a `method` tag that matches, and a valid signature from an admin or the owner. Only the path is compared, because the reverse proxy changes scheme and host. This is the first HTTP endpoint that needs to know who is asking; client-side route guards alone are not enough for a report that lists the server's weak spots.
6. **One renderer, two places.** `report/render.js` is plain JavaScript with no dependencies. The admin page imports it; the script inlines it into a standalone HTML report. Both use the admin theme tokens (ADR-0022).
7. **Outside-in mode.** `--outside DOMAIN` runs only the TLS, web and Nostr checks against a public site, reading its relays from `/api/config`. It detects TLS interception (a certificate valid for under two days) and skips TLS instead of reporting a false expiry.

## Consequences

- An instance without the timer installed shows setup steps on the Security page and loses nothing else.
- Each report fetch is a fresh signature, so the page does not poll; a remote signer would prompt each time.
- The threat-sharing clanker group is shown as "Coming next" and shares nothing.
- The catalogue is hand-kept until signed listings exist.
