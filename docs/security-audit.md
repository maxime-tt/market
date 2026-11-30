# Security Audit

Security Audit is a regular (daily, weekly or monthly) security check-up for the site and the server it runs on. Every finding comes with the answer: what it means, how to fix it yourself, and a prompt you can hand to your clanker. It only reads. It never changes the server. The design is in [ADR-0060](adr/ADR-0060-workshop-and-security-audit.md). It was formerly called Clanker Audit.

## What it checks

16 tests: open ports, firewall, outbound traffic, SSH, accounts and startup, hidden footholds, security updates, app dependencies, app file integrity, secrets in plain text, key file permissions, Nostr identity, TLS certificates, web exposure, backups and disk space.

## Add it to your shop

Security Audit is a Workshop plugin. Nothing of it runs on a shop until an admin adds it.

1. Open **/workshop**, pick **Security Audit** and click **Add to my shop** (or use **Admin › Plugins**).
2. That signs a new app settings event with `plugins: [{ id: "plebeian.security-audit", enabled: true }]`. **Remove** signs it again with `enabled: false`.
3. **Security** then appears in the admin menu, and its first check starts on its own.

Until it is added, `/api/admin/security` answers 404 `plugin-not-added` and the admin menu hides Security.

## The admin page

Open **Admin › Security**. Only the owner and admins can see it. The page signs once per visit with your Nostr key (NIP-98), so the server knows an admin is asking. The server then sets a 30-minute session cookie (`sa_session`: HttpOnly, SameSite=Strict, Secure except on plain-http localhost, sent only to `/api/admin/security`), so polling and **Run checks now** need no more signatures. Sessions live in memory, so a server restart costs one new signature. Every request still checks that you're an admin and that the plugin is added, and starting a run with the cookie also needs the `x-security-audit: 1` header.

There are two reports:

- **From outside** runs straight away, with no install. The web server runs `security_audit.py --outside <your domain>` itself (it needs `python3` on the server, no root) and keeps the result in `outside.json`, with state in `outside-state/`, beside `SECURITY_AUDIT_FILE`. It covers TLS, web exposure and Nostr.
- **Server audit** is the full 16-test check. It needs root, so the server operator installs it once (below). When both exist, the page switches between them.

- **Run checks now** starts a new outside check (one at a time, about a minute) and asks the timer for a server audit. A progress bar then shows each run: "Waiting for the server to start the check…" until the timer picks up the request, then "Checking <test>… (n of N)" with the time so far. The page asks for news every 2 seconds while a check runs and shows the new report as soon as it's done. See [Progress while a check runs](#progress-while-a-check-runs).
- **Automatic check** (shown once the server audit is installed) picks how often the server audit runs on its own: Daily, Weekly (the default) or Monthly. It saves straight away, and the line beside it says roughly when the next check runs. See [Automatic check schedule](#automatic-check-schedule).
- **Download for clanker (.md)** saves one Markdown file to hand to your clanker: a short brief (don't print secrets, propose each change and wait for approval, back up first, re-run the audit), the summary, a checklist of findings from critical to info with the fix, command and prompt for each, and a table of every test. Anything shaped like a key or token is redacted on the way out, even if the report itself wasn't masked. It's named `security-audit-<instance>-<yyyy-mm-dd>.md`, after the day the report ran, with `-outside` before `.md` for the outside check.
- **Download data (.json)** saves the raw report, named the same way with `.json`.
- Each finding has three tabs: **What it means**, **Fix it yourself** and **Ask your clanker**, each with a Copy button.

## Progress while a check runs

With `--publish FILE`, the script also keeps a small `progress.json` next to `FILE` (or wherever `--progress FILE` says). It writes it when the run starts and before each test, atomically and owned like the report (`--publish-owner`). It holds only:

```
{"run_id": "20261129-060000", "scope": "full", "state": "running", "started_at": 1795910400, "updated_at": 1795910475,
 "total": 16, "done": 9, "current_id": "secrets", "current_name": "Secrets in plain text",
 "completed_ids": ["ports", "firewall", "egress", "ssh", "accounts", "persistence", "updates", "deps", "integrity"]}
```

`completed_ids` (1.4.1) lists the tests already finished, in order, so the page can tick each one off. `state` is `running`, then `done` once the report is written, or `failed` if the run crashed or was stopped (systemd's SIGTERM included). It never holds findings, paths or secrets. A file still `running` with no update for over 10 minutes is treated as stale: the run died, and the page says the last server audit stopped before it finished. The outside check writes its own `outside-progress.json`, so the two never mix.

`GET /api/admin/security` passes both on as `progress` and `outsideProgress` (known fields only, with a `stale` flag), behind the same admin check as the report.

## Install on a server

These steps assume the Reckless layout: the app in `/home/deployer/reckless`, settings in `/home/deployer/reckless.env`, data in `/home/deployer/reckless-data`. They need `python3` (3.8 or newer), which Ubuntu and Debian ship.

1. Make the data folder, write the audit's config, and tell the app where the report lives:

   ```
   sudo install -d -o deployer -g deployer -m 750 /home/deployer/reckless-data/security-audit
   sudo install -d -m 700 /var/lib/security-audit
   sudo tee /var/lib/security-audit/config.json >/dev/null <<'JSON'
   {
     "instance_name": "reckless.plebeian.app",
     "allowed_ports": [22, 80, 443],
     "egress_allow_hosts": ["relay.damus.io", "nos.lol", "relay.primal.net", "github.com"],
     "app_dirs": ["/home/deployer/reckless"],
     "scan_paths": ["/home/deployer"],
     "key_files": ["/home/deployer/reckless.env"],
     "domains": ["reckless.plebeian.app", "relay.reckless.plebeian.app"],
     "nostr_pubkey": "8a64bb61b24c12f6057437e0a55a6e4565af81c34aebde9dc50f055c5d36ae11",
     "nostr_relays": ["wss://relay.reckless.plebeian.app", "wss://relay.damus.io", "wss://nos.lol"],
     "backup_dirs": [],
     "disk_warn_percent": 85
   }
   JSON
   grep -q '^SECURITY_AUDIT_FILE=' /home/deployer/reckless.env || echo 'SECURITY_AUDIT_FILE=/home/deployer/reckless-data/security-audit/latest.json' | sudo tee -a /home/deployer/reckless.env
   ```

2. Install the units (the run-now service and trigger, the hourly timer and its scheduled service), and run it once:

   ```
   cd /home/deployer/reckless/scripts/ops && sudo cp security-audit.service security-audit-scheduled.service security-audit.timer security-audit.path /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now security-audit.timer security-audit.path && sudo systemctl start security-audit.service
   ```

   Upgrading from 1.3.2 or earlier: copy the same four files and run `sudo systemctl daemon-reload && sudo systemctl restart security-audit.timer`. Nothing else changes.

3. Restart the app so it reads the new setting, then check:

   ```
   journalctl -u security-audit.service -n 20 --no-pager
   ```

The first run records a baseline. The waterfall and "since last run" figures fill in from the second run.

Edit `/var/lib/security-audit/config.json` to match a different server: empty lists skip that test. Add `backup_dirs` once backups exist. To trust the current app files as the new integrity baseline after a deploy, run:

```
sudo python3 /home/deployer/reckless/platform/extensions/security-audit/security_audit.py --state /var/lib/security-audit --accept --quiet
```

## What the secrets test reports

The secrets test reads every file under `scan_paths` (or `app_dirs`) and looks for nsecs, Cashu tokens, wallet connection strings, private key blocks, AWS keys and quoted API keys. A home folder also holds other people's test data, so it sorts what it finds:

- **Dependency caches are skipped.** Folders whose path contains an entry of `secret_skip` aren't read. The default is `go/pkg/mod`, `.cargo/registry`, `.rustup`, `site-packages`, `dist-packages`, `.gradle`, `.m2` and `vendor`. Set `"secret_skip": []` in the config to scan them too.
- **Test files are test data.** Files named `*_test.go`, `*.test.*`, `*.spec.*` or `fixtures.*`, files with `snakeoil` in the name, and anything under `test/`, `tests/`, `testdata/`, `__tests__/`, `fixtures/`, `e2e/`, `examples/` or `widget-book/` are never reported as critical or high. They roll into one info finding, "N test keys in example/test files (not secrets)", that lists up to 10 paths.
- **Each match is checked.** An nsec counts only if its bech32 checksum is valid and it isn't filler. A Nostr Wallet Connect string counts only if it has `secret=` with 64 hex characters that aren't a repeated pattern, and an `lndconnect://` string only with a macaroon. Cashu tokens are decoded (`cashuA` JSON, `cashuB` CBOR) to show the mint and amount, as "Cashu token (may hold N sats at <mint>)"; tokens for `localhost`, `127.*`, `testnut.*` or `*.example` mints, or with an all-zero keyset, are test data, and ones that don't decode are ignored. The generic API key rule needs a quoted value, so `token = user.token` in code isn't a hit. AWS's documented example key is ignored.
- **World-readable stays the same severity.** A world-readable file is noted in the finding's detail instead of raising it from medium to high.
- **Release copies are reported once.** The same file in several checkouts such as `src/market-<sha>/` is reported for the newest copy, with "Also in N older copies". A low finding lists the old release folders (all but the one an `app_dirs` entry points into, or else the newest) so you can remove them. The audit never deletes them.

The finding only ever shows the first few characters of a match.

## What the hidden-footholds test looks for

The persistence test ("Hidden footholds") is read-only and local. It looks where an attacker leaves a way back in:

- `/etc/ld.so.preload` with any entry (high).
- Cron jobs in `/etc/crontab`, `/etc/cron.*` and `/var/spool/cron` that run from `/tmp`, `/dev/shm` or `/var/tmp`, or pipe `curl`/`wget` into a shell.
- systemd services and timers in `/etc/systemd/system` and `~/.config/systemd/user` whose `ExecStart` is in a temp folder, pipes a download into a shell, or sits in a hidden folder. Toolchain folders such as `~/.bun`, `~/.nvm`, `~/.local` and `~/.cargo` are allowed.
- `authorized_keys` for root and every `/home` user: the number of keys and their SHA256 fingerprints, `command=` (medium) and `from=` (info) options, and files that changed since the last accepted baseline.
- Shell startup files (`/etc/profile.d`, `~/.bashrc`, `~/.profile`) that pipe a download or `base64 -d` into a shell, or set `LD_PRELOAD`.
- PAM: `pam_exec` lines, and modules in `/etc/pam.d` that no package owns (`dpkg -S`; skipped when dpkg isn't there).
- A second UID 0 account, and new accounts with a login shell.
- `.php` and `.jsp` files under `/var/www`, `/srv/www`, `/srv/http` and `/usr/share/nginx/html`.
- Wiped logs: `auth.log` or `wtmp` missing or empty, and `.bash_history` linked to `/dev/null`.

Without root it checks what it can read and adds an info finding listing what it skipped. It shows at most the matching line, cut to 120 characters with secrets masked, and never key material. The first run records a baseline in the state folder; `--accept` refreshes it.

## ATT&CK, D3FEND and OWASP tags

Findings carry the MITRE ATT&CK technique or mitigation IDs they relate to (for example T1552.004 for a private key in a file, T1190 and M1037 for an open port), plus MITRE D3FEND and OWASP Top 10:2025 IDs where they fit. The .md export shows them as plain text, with ATT&CK IDs linked to their page on attack.mitre.org. The audit makes no network calls to MITRE and holds only the IDs and short names we wrote.

MITRE ATT&CK® and ATT&CK® are registered trademarks of The MITRE Corporation.

## Fixes in 1.3.1

- **Outbound traffic** counts a connection as outbound only when its local port isn't one this server listens on. Visitors on :443 and SSH logins on :22 are no longer reported as "new outbound".
- **App dependencies** runs npm with its cache in `<state>/npm-cache` (or a temp folder if the state folder isn't writable), so it works under systemd with a read-only `/root`. It also turns off npm's update check, so it makes no more requests than before.
- **Web exposure** treats a `Content-Security-Policy-Report-Only` header as partial: a low finding asking you to switch to enforcing once nothing legitimate is blocked. Hosts that only serve a Nostr relay (named `relay.*`, or answering `Accept: application/nostr+json` with NIP-11) aren't asked for CSP or Referrer-Policy, because they serve no HTML app.

## Changes in 1.3.2

- **Progress file.** Runs with `--publish` write `progress.json` beside the report (see above). `--progress FILE` puts it elsewhere.
- **Download names.** The .json download is named after the report's run date, like the .md, and both add `-outside` for the outside check.

## Automatic check schedule

The owner or an admin picks **Daily**, **Weekly** or **Monthly** on the Security page. The app runs as `deployer` and never touches systemd, so it only writes the choice to `schedule.json` beside the report (`{"frequency", "updated_at", "updated_by"}`, mode 640, replaced atomically). `GET /api/admin/security/schedule` returns it with the last run and the next check; `PUT` with `{"frequency": "daily"}` changes it. Both need the same admin login as the report, and `PUT` also needs the page's `x-security-audit: 1` header.

`security-audit.timer` fires every hour (`Persistent=true`, up to 5 minutes' random delay) and starts `security-audit-scheduled.service`, which runs the audit with `--when-due <data>/schedule.json`. The script then checks its history: if the last full run (manual ones count; `--only` runs don't) is newer than 24 hours, 7 days or 30 days, less an hour of slack, it exits 0 straight away, without touching the report or the progress file. A missing or broken `schedule.json` means weekly. So a daily check keeps roughly the hour of the day it last ran, and a "Run checks now" pushes the next automatic one back.

`security-audit.path` still starts `security-audit.service` for "Run checks now". The scheduled service leaves the run-requested flag alone, so a skipped hour never cancels a click.

## Changes in 1.4.1

- **What we check.** The Security page lists every check, grouped by area, with the outside-in ones (TLS, web, Nostr) in their own group. Each row shows its kind, where it runs, the ATT&CK technique ids its findings can carry, and its last status, score and time. While a check runs, the rows show done, running or waiting.
- **Kinds.** Each test has a `kind`: `exposure` (a live probe of what an attacker can see), `config`, `integrity`, `security`, `privacy` or `resilience`. The scanner derives it from the test's type, then its area, then a one-line override per test (`KIND_BY_TYPE`, `KIND_BY_CATEGORY`, `KIND_BY_TEST`). Reports carry `kind` and `attack` for each test.
- **`--catalog`.** Prints every test as JSON. `platform/extensions/security-audit/checks.json` is that output, so the page can list the checks before any run, and a test fails if it drifts from the scanner. After changing TESTS or the mapping, run `python3 security_audit.py --catalog > checks.json`.
- **`completed_ids` in progress.json** (above). Nothing to do on the server beyond the usual deploy.

## Changes in 1.4.0

- **Renamed to Security Audit.** The script is `security_audit.py` in `platform/extensions/security-audit`, the units are `security-audit.{service,timer,path}` and `security-audit-scheduled.service`, the state folder is `/var/lib/security-audit` (default `~/.security-audit`, or `SECURITY_AUDIT_HOME`), the data folder is `<data>/security-audit` and the app setting is `SECURITY_AUDIT_FILE`. Downloads are named `security-audit-<instance>-<date>[-outside].{md,json}`. The session cookie is `sa_session` and the page's header `x-security-audit: 1`. A site that added the plugin under its old id keeps it; the new id `plebeian.security-audit` is written the next time it's saved. The `/api/admin/security` routes are unchanged.

### Moving a server from 1.3.x

Run as root right after the deploy, because the old units point at a script that is no longer there:

1. Disable and stop the old timer, path and both services (they still carry the old name), and delete their files from `/etc/systemd/system`.
2. Rename the old state folder to `/var/lib/security-audit` and the old data folder to `/home/deployer/reckless-data/security-audit` with `mv`. That keeps the config, baseline, history, schedule and reports.
3. In `/home/deployer/reckless.env`, replace the old report setting with `SECURITY_AUDIT_FILE=/home/deployer/reckless-data/security-audit/latest.json`.
4. Install the new units as in step 2 of [Install on a server](#install-on-a-server), restart the app, and run `systemctl start security-audit.service` once to check.

The file-integrity test lists the app's renamed files once; accept them as the new baseline as after any deploy.

## Changes in 1.3.3

- **`--when-due FILE`.** Run only when the schedule in `FILE` says a check is due (above). History entries now record `only` for `--only` runs, which don't count as a full run.
- **Hourly timer.** `security-audit.timer` is hourly and starts the new `security-audit-scheduled.service`, instead of every Monday at 06:00.

## Check a site from outside

Without server access, the TLS, web and Nostr checks can run against any public site:

```
python3 platform/extensions/security-audit/security_audit.py --outside reckless.plebeian.app
```

It writes an HTML report you can open in a browser. If your network re-signs HTTPS (some VPNs and offices do), TLS is skipped rather than reported wrongly.

## Remove it

```
sudo systemctl disable --now security-audit.timer security-audit.path && sudo rm /etc/systemd/system/security-audit{,-scheduled}.service /etc/systemd/system/security-audit.{timer,path} && sudo systemctl daemon-reload
```
