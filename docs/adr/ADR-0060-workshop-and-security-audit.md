# ADR-0060: The Workshop and Security Audit

Security Audit was formerly called Clanker Audit (renamed in 1.4.0; see the last amendment).

## Status

Proposed

## Date

2026-11-27

## Related

- `platform/extensions/registry.ts`, `sdk/core/extensions/`: the extension SDK the plugin manifest uses
- `platform/extensions/security-audit/`: the audit script, its guide, the report renderer and the plugin manifest
- `platform/server/http/nip98.ts`, `platform/server/http/securityAudit.ts`: NIP-98 auth and the admin routes
- `platform/web/routes/_admin-layout/admin/security.tsx`, `plugins.tsx`: the admin pages
- `platform/extensions/workshop/catalog.ts`, `platform/web/routes/workshop.tsx`: the marketplace
- `scripts/ops/security-audit.{service,timer,path}`, `docs/security-audit.md`: how to run it
- ADR-0035 (relay monitor): the same "timer writes a file, the server serves it" pattern

## Context

Plebeian has an extension SDK but nowhere to find, share or explain extensions. We want a marketplace with two kinds of listing:

- **Plugins** work with a Plebeian site and add to it.
- **Apps** are complete programs in their own right.

Anyone can make either and share it with the community.

The first real plugin is Security Audit: a weekly, read-only security check-up of the site and its server. Every finding carries the answer — what it means, the fix, and a prompt to hand to an AI agent (a "clanker"). It must stay optional for an instance, be self-contained so it can become a napplet later, and keep its report away from the public.

## Decision

1. **The Workshop at `/workshop`.** Plugins and Apps tabs, search, categories, a detail page, an Add sheet and a Share-yours sheet. `workshop` is a reserved, compiled-in route name.
2. **An honest catalogue.** `catalog.ts` holds the built-in entries. Security Audit is the only plugin marked available; other plugins are listed as ideas ("Wanted") with no maker. Apps link to their public code. No install counts, reviews or reproductions are shown that have not happened.
3. **`plebeian.plugin.json` and signed listings.** Share-yours builds and validates this manifest (`$schema: plebeian.workshop/1`: kind, id, version, description, code link, capabilities for plugins, price free or in sats). **Sign and publish** puts it on Nostr as a kind 30078 event with `d=plebeian.workshop/<id>` and `t=plebeian-workshop`; the Workshop reads these and shows them as Community, with the maker's npub. A community listing is not a one-click install: it links to the code. When two signers claim one id, the oldest current listing wins, and built-in ids are reserved. Listings are replaceable, so an update resets that clock; this is a soft rule until listings carry a first-published tag.
4. **Security Audit runs outside the web process.** A systemd timer runs the Python script as root (it has to read the firewall, SSH and other accounts), weekly on Monday at 06:00. It writes `SECURITY_AUDIT_FILE`. "Run audit now" writes a `run-requested` flag file beside it, and a systemd path unit starts the run. The web process never runs the audit or gains root.
5. **The report is admin-only, by NIP-98.** `GET /api/admin/security` and `POST /api/admin/security/run` need an `Authorization: Nostr <base64 event>` header: kind 27235, `created_at` within 60 s, a `u` tag whose path matches the request, a `method` tag that matches, and a valid signature from an admin or the owner. Only the path is compared, because the reverse proxy changes scheme and host. This is the first HTTP endpoint that needs to know who is asking; client-side route guards alone are not enough for a report that lists the server's weak spots.
6. **One renderer, two places.** `report/render.js` is plain JavaScript with no dependencies. The admin page imports it; the script inlines it into a standalone HTML report. Both use the admin theme tokens (ADR-0022).
7. **Outside-in mode.** `--outside DOMAIN` runs only the TLS, web and Nostr checks against a public site, reading its relays from `/api/config`. It detects TLS interception (a certificate valid for under two days) and skips TLS instead of reporting a false expiry.
8. **Plugins are added per shop.** App settings (the kind 31990 setup event) gain an optional `plugins` list of `{ id, enabled, addedAt?, version? }`. Adding or removing a plugin signs a new setup event, as the owner or an admin. A plugin's admin menu item (`NavItem.plugin`), console tile and server routes stay hidden or answer 404 until it is added. Built-in plugin code is compiled in; adding switches it on.
9. **An outside check needs no root.** Once Security Audit is added, the web server can spawn `security_audit.py --outside` against its own public domain (180 s timeout, one run at a time) and store `outside.json`. It shows on the Security page before any operator install.

## Consequences

- A shop that has not added Security Audit has no Security page and no audit endpoint.
- A shop that has added it without the timer gets the outside check and setup steps for the full audit.
- Each report fetch is a fresh signature, so the page polls only while an outside check runs (every 15 s); a remote signer would prompt each time.
- The threat-sharing clanker group is shown as "Coming next" and shares nothing.
- Built-in plugins are hand-kept in `catalog.ts`; community listings come from relays.

## Amendment (2026-11-29): Secrets triage and the Markdown export

The first server audit of reckless.plebeian.app reported 42 secrets (5 critical, 37 high). All were public test vectors or placeholders: the scan walked `/home/deployer`, which holds Go's module cache, the app's own tests and fixtures, built bundles and two release checkouts. A test that cries wolf teaches the operator to ignore it, so plugin version 1.2.0 changes what the secrets test reports:

1. **Skip dependency caches by path.** A new `secret_skip` config list (default `go/pkg/mod`, `.cargo/registry`, `.rustup`, `site-packages`, `dist-packages`, `.gradle`, `.m2`, `vendor`) is not entered.
2. **Test and example files are test data, never critical or high.** Matches in test-named files and test, fixture, e2e, example and widget-book folders roll into one info finding with up to 10 paths.
3. **A match must be plausible before it counts.** nsecs need a valid bech32 checksum; NWC strings need a 64-hex `secret=` that isn't a repeated pattern; Cashu tokens are decoded (base64url JSON or CBOR, with a small built-in decoder, no new dependencies) and tokens for local or test mints, or an all-zero keyset, are test data; the generic key rule needs a quoted literal. Matches that fail these checks are counted as placeholders, not reported.
4. **Readable-by-others no longer raises severity.** It is noted in the detail.
5. **One finding per file across release checkouts**, plus one low finding listing old release folders. The audit stays read-only; it never deletes them.

The trade-off: a real key committed inside a test file, or a real token for a mint on a `.test` domain, now shows only as an info line. The info finding still lists the paths, so an operator can check them.

The Security page also gains **Download for clanker (.md)**: `report/markdown.js`, plain JavaScript like `render.js`, turns a report into one Markdown checklist for an AI agent. Its output passes through a redaction step for nsecs, Cashu tokens, NWC and lndconnect URIs, private key blocks and 64-hex strings, so the file cannot carry a secret even if the report was not masked.

## Amendment (2026-11-29): ATT&CK tags and the hidden-footholds test (1.3.0)

Plugin version 1.3.0 adds two things.

1. **Tags on findings.** Findings gain optional `attack`, `d3fend` and `owasp` lists. One `TAGS` table in `security_audit.py` maps the existing rules by test and title (for example private keys and nsecs to T1552.004/T1552.001, firewall and open ports to T1190 with mitigation M1037, SSH settings to T1021.004 with M1042, web headers to OWASP A02:2025, dependencies to T1195.002 and A03:2025). The Markdown export shows them as plain text; ATT&CK IDs link to `attack.mitre.org/techniques/<id>/` (sub-techniques as `T1552/004`) or `/mitigations/<id>/`. The scanner makes no network calls to MITRE, holds only IDs and short names we wrote, and adds no trackers.
2. **A persistence test, "Hidden footholds".** Local and read-only, it checks `ld.so.preload`, cron, systemd units and timers, `authorized_keys`, shell startup files, PAM, extra UID 0 and new login accounts, web shells and wiped logs, each tagged with its ATT&CK technique. It runs without root and says what it couldn't read. It prints at most the matching line, truncated and masked.

Choices made:

- **Changes are measured against the accepted baseline.** `authorized_keys` hashes and login-shell accounts live in the existing `baseline.json`, which is written on the first run and on `--accept`, like the SSH and accounts tests. "Changed" means since the last accepted baseline, not since the last run, so a change keeps showing until someone accepts it.
- **Toolchain hidden folders are allowed.** `~/.bun`, `~/.nvm`, `~/.local`, `~/.cargo` and similar are where Reckless itself runs from, so a unit starting there isn't flagged. A foothold hidden inside one would be missed.
- **Some overlap is accepted.** A second root account and new accounts also show in the accounts test, and new SSH keys in the SSH test. The persistence test adds fingerprints, key options and the ATT&CK view.
- **`auth.log` missing counts only where rsyslog or syslog-ng is set up**, because journald-only servers have none. A missing `wtmp` is ignored when `wtmpdb` is in use.
- **PAM package checks need dpkg.** Elsewhere they are skipped and the metric says so.

MITRE ATT&CK® and ATT&CK® are registered trademarks of The MITRE Corporation.

## Amendment (2026-11-29): Fixes from the first live run (1.3.1)

- **Egress direction.** `ss` shows both ends of a connection, not who opened it. The test now reads the host's listening ports (`ss -tln`) and treats a connection whose local port is one of them as inbound. An outbound connection that happens to use a listening port as its source port would be missed, which in practice doesn't happen.
- **npm cache.** `npm audit` needs a writable cache. The test passes `--cache <state>/npm-cache` (falling back to a temp folder) and sets `npm_config_update_notifier=false`. The registry requests stay the same: the advisory POST plus the same package metadata lookups.
- **Report-only CSP and relay hosts.** A report-only policy is a step towards enforcement, so it is low, not medium. A relay-only host serves JSON and WebSockets, not an HTML app, so CSP and Referrer-Policy don't apply; HSTS and nosniff still do. Detection uses the host name (`relay.*`) or one NIP-11 request per domain.

## Amendment (2026-11-29): Progress for manual runs (1.3.2)

- **Progress file, not a socket.** With `--publish`, the script writes `progress.json` beside the report at the start and before each test (atomic, owned like the report): run id, start and update times, total, done, the current test's id and name, and `running`/`done`/`failed`. No findings or secrets. The outside check uses `--progress outside-progress.json`. The status route serves both, reduced to known fields; the page polls every 2 seconds only while a run is waiting or running. A `running` file with no update for 10 minutes is stale. The cost is up to one NIP-98 signature every 2 seconds while a check runs, and progress only moves per test, so the long deps and secrets tests sit on one step.

## Amendment (2026-11-29): Admin session cookie

- **One signature per visit.** Signing every 2-second poll made signers prompt again and again. A good NIP-98 request now also gets a random 32-byte token in `sa_session` (HttpOnly, SameSite=Strict, Path=/api/admin/security, Max-Age=1800; Secure unless the request is plain http on localhost). The page tries the cookie first and signs only on a 401, then retries once.
- **The cookie proves who, not what.** Each request still re-checks `isAdmin(pubkey)` and that the plugin is added; a removed admin's session is dropped with a 403. `POST /run` by cookie needs the `x-security-audit: 1` header, which a cross-site form can't send.
- **In memory, capped, no logout route.** At most 256 sessions, expired ones swept on issue, oldest evicted at the cap. Sessions just expire; a restart clears them, costing one new signature. Tokens are never logged.

## Amendment (2026-11-29): Owner picks the schedule (1.3.3)

- **The app writes a file, root reads it.** The web process runs as `deployer` and must not touch systemd, so the Security page's Daily/Weekly/Monthly choice goes to `schedule.json` beside the report (strictly validated, atomic, mode 640, with who and when). `GET/PUT /api/admin/security/schedule` use the same guard as the report: session cookie or NIP-98, admin and plugin re-checked, `PUT` needs `x-security-audit: 1`. The picker loads after the report, so it rides the same session: no extra prompt.
- **Hourly timer, script decides.** `security-audit.timer` is now `OnCalendar=hourly` and starts `security-audit-scheduled.service` with `--when-due`. The script compares the last full run in its history (manual runs count, `--only` runs don't) with 24 h, 7 d or 30 d less one hour of slack, and exits 0 without touching the report or progress when it isn't due. Missing or invalid file: weekly. The cost is one short Python start an hour, and the run time drifts with the last run rather than a fixed weekday and hour.
- **Run now unchanged.** The path unit still starts `security-audit.service`. The scheduled service doesn't clear the run-requested flag, so an hourly skip can't swallow a click. The page's "next check" uses the same rule (`extensions/security-audit/schedule.ts`), rounded to the hour the timer fires.

## Amendment (2026-11-29): Renamed to Security Audit (1.4.0)

- **One plain name.** The product is called Security Audit everywhere: page, Workshop, reports, Markdown and JSON downloads (`security-audit-<instance>-<date>[-outside]`), code (`securityAudit`, `SECURITY_AUDIT_*`), the `platform/extensions/security-audit` folder and `security_audit.py`, the systemd units, `/var/lib/security-audit`, `<data>/security-audit`, the `sa_session` cookie and the `x-security-audit` header. "Clanker" stays only where it means an AI agent (the "Download for clanker" button and the prompts).
- **Old sites keep the plugin.** `sdk/config/plugins.ts` reads the old plugin id as an alias of `plebeian.security-audit`; adding or removing the plugin rewrites the entry to the new id and keeps its `addedAt`. The `/api/admin/security` routes don't change.
- **Cost.** Servers move once: new units, the two folders renamed and the env setting renamed (docs/security-audit.md). Sessions from before the rename just expire; the first visit after it signs once.

## Amendment (2026-11-29): Every check on the page (1.4.1)

- **The scanner stays the one source.** Each test's `kind` comes from a small mapping in the scanner (type, then area, then a per-test override), and its ATT&CK technique ids from the same `TAGS` table that tags findings, plus the ones the persistence test sets inline. `--catalog` prints the list; the committed `checks.json` is its output, checked by a Python test, so the page can show every check before the first run without spawning Python.
- **Live per check without guessing.** `progress.json` now carries `completed_ids`, so the page ticks off what actually finished rather than inferring from the order. The status route passes the list on (well-formed ids only, deduplicated, capped at the run's total). The page reads it from the polls it already makes, so there are no new requests and no new signer prompts. A server running 1.4.0 leaves the list empty, and then only the running test is marked.
- **Quiet for screen readers.** One polite live region says when a run starts and ends; rows don't announce themselves.
- **Cost.** Changing TESTS means regenerating `checks.json`. ATT&CK ids are links to attack.mitre.org that the admin can follow; the page loads nothing from MITRE.

## Amendment (2026-11-30): Privileged runner and verified coverage

- **Separate privileged code from deployable app code.** Systemd runs a root-installed scanner, with root-controlled configuration, imports and history. The app can request a run and set a schedule in an explicit inbox; it cannot edit the runner or the trusted report and progress it reads. The outside check remains unprivileged and separate. Existing app layouts remain supported for upgrades, but merging app code alone does not migrate installed units.
- **Bind schedule signatures to the body.** A schedule write backed by NIP-98 must sign the SHA-256 hash of its serialized JSON. Cookie-backed writes retain the existing custom header and admin checks. The signer fallback still happens at most once per request.
- **Keep incomplete evidence visible.** A firewall ruleset is not evidence of effective filtering. SSH defaults are not evidence for every conditional login. Backup files are not evidence of a successful restore. The report and Markdown export distinguish skipped or unverified checks from passes and retain redacted evidence. Dependency checks that invoke a package manager must run unprivileged.
