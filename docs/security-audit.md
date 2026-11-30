# Security Audit

Security Audit is a regular (daily, weekly or monthly) security check-up for the site and the server it runs on. Every finding comes with the answer: what it means, how to fix it yourself, and a prompt you can hand to your clanker. It only reads. It never changes the server. The design is in [ADR-0060](adr/ADR-0060-workshop-and-security-audit.md). It was formerly called Clanker Audit.

## What it checks

16 checks: open ports, firewall, outbound traffic, SSH, accounts and startup, hidden footholds, security updates, app dependencies, app file integrity, secrets in plain text, key file permissions, Nostr identity, TLS certificates, web exposure, backups and disk space. The privileged scanner deliberately skips the dependency check; run it separately as an unprivileged user.

## Add it to your shop

Security Audit is a Workshop plugin. Nothing of it runs on a shop until an admin adds it.

1. Open **/workshop**, pick **Security Audit** and click **Add to my shop** (or use **Admin › Plugins**).
2. That signs a new app settings event with `plugins: [{ id: "plebeian.security-audit", enabled: true }]`. **Remove** signs it again with `enabled: false`.
3. **Security** then appears in the admin menu, and its first check starts on its own.

Until it is added, `/api/admin/security` answers 404 `plugin-not-added` and the admin menu hides Security.

## The admin page

Open **Admin › Security**. Only the owner and admins can see it. The page signs once per visit with your Nostr key (NIP-98), so the server knows an admin is asking. The server then sets a 30-minute session cookie (`sa_session`: HttpOnly, SameSite=Strict, Secure except on plain-http localhost, sent only to `/api/admin/security`), so polling and **Run checks now** need no more signatures. Sessions live in memory, so a server restart costs one new signature. Every request still checks that you're an admin and that the plugin is added, and starting a run with the cookie also needs the `x-security-audit: 1` header.

There are two reports:

- **From outside** runs straight away, with no install. The web server runs `security_audit.py --outside <your domain>` itself (it needs `python3` on the server, no root) and keeps the result in `outside.json`, with state in `outside-state/`, in `SECURITY_AUDIT_REQUEST_DIR`. It covers TLS, web exposure and Nostr. If that setting is unset, the app keeps the legacy layout beside `SECURITY_AUDIT_FILE`.
- **Server audit** is the full 16-test check. It needs root, so the server operator installs it once (below). When both exist, the page switches between them.

- **Run checks now** starts a new outside check (one at a time, about a minute) and asks the timer for a server audit. A progress bar then shows each run: "Waiting for the server to start the check…" until the timer picks up the request, then "Checking <test>… (n of N)" with the time so far. The page asks for news every 2 seconds while a check runs and shows the new report as soon as it's done. See [Progress while a check runs](#progress-while-a-check-runs).
- **Automatic check** (shown once the server audit is installed) picks how often the server audit runs on its own: Daily, Weekly (the default) or Monthly. It saves straight away, and the line beside it says roughly when the next check runs. See [Automatic check schedule](#automatic-check-schedule).
- **Download for clanker (.md)** saves one Markdown file to hand to your clanker: a short brief (don't print secrets, propose each change and wait for approval, back up first, re-run the audit), the summary, a checklist of findings from critical to info with the fix, command and prompt for each, and a table of every test. Anything shaped like a key or token is redacted on the way out, even if the report itself wasn't masked. It's named `security-audit-<instance>-<yyyy-mm-dd>.md`, after the day the report ran, with `-outside` before `.md` for the outside check.
- **Download data (.json)** saves the raw report, named the same way with `.json`.
- Each finding has three tabs: **What it means**, **Fix it yourself** and **Ask your clanker**, each with a Copy button.

## Progress while a check runs

With `--publish FILE`, the script also keeps a small `progress.json` next to `FILE` (or wherever `--progress FILE` says). It writes it atomically when the run starts and before each test. In the installed full audit, root owns both files and the app can only read them. It holds only:

```
{"run_id": "20261129-060000", "scope": "full", "state": "running", "started_at": 1795910400, "updated_at": 1795910475,
 "total": 16, "done": 9, "current_id": "secrets", "current_name": "Secrets in plain text",
 "completed_ids": ["ports", "firewall", "egress", "ssh", "accounts", "persistence", "updates", "deps", "integrity"]}
```

`completed_ids` (1.4.1) lists the tests already finished, in order, so the page can tick each one off. `state` is `running`, then `done` once the report is written, or `failed` if the run crashed or was stopped (systemd's SIGTERM included). It never holds findings, paths or secrets. A file still `running` with no update for over 10 minutes is treated as stale: the run died, and the page says the last server audit stopped before it finished. The outside check writes its own `outside-progress.json`, so the two never mix.

`GET /api/admin/security` passes both on as `progress` and `outsideProgress` (known fields only, with a `stale` flag), behind the same admin check as the report.

## Install on a server

These steps assume the Reckless layout: the app runs as `deployer` under PM2, its checkout is `/home/deployer/reckless`, and its settings are in `/home/deployer/reckless.env`. The root audit needs Python 3.8 or newer, systemd, and `flock` (util-linux). Perform the cutover in an approved maintenance window: it stops audit triggers and briefly restarts the web app.

### Trust boundary and preflight

| Path                                         | Access                                                                                                                                                                                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/usr/local/libexec/reckless-security-audit` | Root owns the installed scanner, guide, and report renderer; the app cannot change any of them.                                                                                                                                          |
| `/var/lib/security-audit`                    | Root-only config, history, baselines, and detailed archives.                                                                                                                                                                             |
| `/var/lib/security-audit-published`          | Root writes the full `latest.json` and `progress.json`. Only root and the `deployer` group can read them; that group cannot write or replace them.                                                                                       |
| `/var/lib/security-audit-requests`           | Root owns the directory; the `deployer` group can write `run-requested`, `schedule.json`, and outside-check files. Root treats the flag as a trigger and the schedule as an untrusted preference, never as an executable or config file. |

1. Confirm the web process runs as `deployer` with access to the `deployer` group (`id deployer`). For PM2, run `pm2 ls` and `pm2 pid YOUR_APP_NAME` in a `deployer` login shell; verify the process user and group with `ps -o user,group -p PID`. If the web process instead uses systemd, check the actual web unit with `systemctl show YOUR_WEB_UNIT -p User -p Group`. Identify all existing audit services, triggers and drop-ins. If there are remnants under the old Clanker Audit name or custom trigger units, stop and disable them too. Review effective commands with `systemctl cat`; resolve any overrides of the scanner, working directory, environment, or publication paths before proceeding. Back up the current root state and app environment into a root-only backup location; the app environment may contain secrets. Note the current Daily/Weekly/Monthly choice so you can reapply it after the migration.
2. Stop and disable the current trigger units before installing either component. Do not restart the old services after this point. For a fresh install, skip stop/disable for units that do not exist.

   ```sh
   sudo systemctl disable --now security-audit.path security-audit.timer
   sudo systemctl stop security-audit.service security-audit-scheduled.service
   ```

3. Stage the exact reviewed release tree in a root-only directory such as `/root/reckless-audit-release`, using a trusted release artifact or a verified checkout under operator control. Do not copy privileged code or unit definitions straight from `/home/deployer/reckless` or any other app-writable checkout. Check staging and destination paths with `sudo namei -l`: privileged paths must have no symlink components and all their ancestors must be owned by root, with no group/other write permissions. For an existing state directory, verify that the following command prints nothing before reusing it. Unexpected files, ACLs, ownership, or links need manual review and, if provenance cannot be established, a fresh state directory rather than recursive `chown` or `chmod`.

   ```sh
   sudo find /var/lib/security-audit -xdev \( ! -user root -o -perm /022 -o \( ! -type f ! -type d \) -o \( -type f -links +1 \) \) -print
   ```

### Install the scanner and units

Run the following from a root shell (`sudo -i`) after the preflight. All staged files copied by these commands must be regular files from that reviewed tree. The fresh published/request directories must be empty; if either already exists, review its provenance, ownership and permissions instead of copying or trusting its old contents.

```sh
release=/root/reckless-audit-release
scanner="$release/platform/extensions/security-audit"
runner=/usr/local/libexec/reckless-security-audit
install -d -o root -g root -m 0755 "$runner" "$runner/report"
install -o root -g root -m 0644 "$scanner/security_audit.py" "$scanner/clanker_guide.py" "$runner/"
install -o root -g root -m 0644 "$scanner/report/render.js" "$scanner/report/report.css" "$scanner/report/standalone.css" "$runner/report/"
install -d -o root -g root -m 0700 /var/lib/security-audit
install -d -o root -g deployer -m 2750 /var/lib/security-audit-published
install -d -o root -g deployer -m 2770 /var/lib/security-audit-requests
```

On a fresh installation, create `/var/lib/security-audit/config.json` as `root:root` mode `0600` (for example, run `install -o root -g root -m 0600 /dev/null /var/lib/security-audit/config.json` before editing the new file). For existing installations, retain only the validated root-owned config and keep mode `0600`. This is the Reckless example; empty lists skip a test where applicable, and `backup_dirs` should list your backup locations once they exist.

```json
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
```

Do not copy the old `latest.json` or `progress.json` out of `/home/deployer/reckless-data/security-audit` into the trusted directory. A new root run publishes both. The outside report is regenerated by the app, and the admin can restore the schedule preference once the new paths are active.

```sh
ops="$release/scripts/ops"
systemd-analyze verify "$ops/security-audit.service" "$ops/security-audit-scheduled.service" \
  "$ops/security-audit.path" "$ops/security-audit.timer" || exit 1
install -o root -g root -m 0644 "$ops/security-audit.service" "$ops/security-audit-scheduled.service" \
  "$ops/security-audit.path" "$ops/security-audit.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl cat security-audit.service security-audit-scheduled.service security-audit.path security-audit.timer
```

### Cut over and verify

1. Deploy the web build that supports `SECURITY_AUDIT_REQUEST_DIR`. In `/home/deployer/reckless.env` replace any old values, rather than appending duplicates. Configure both settings together before restarting the web process. The unset request-directory fallback is for legacy compatibility, not for the root-published layout.

   ```dotenv
   SECURITY_AUDIT_FILE=/var/lib/security-audit-published/latest.json
   SECURITY_AUDIT_REQUEST_DIR=/var/lib/security-audit-requests
   ```

2. Run the installed full scanner once, with the automatic triggers still stopped. Check the unit log and file metadata; the scanner's exit codes 1 and 2 mean findings, not a systemd failure. Confirm `latest.json` and `progress.json` are `root:deployer` mode `0640`, as well as the read/no-write checks below. Stop rather than re-enabling triggers if any check fails.

   ```sh
   sudo systemctl start security-audit.service
   sudo journalctl -u security-audit.service -n 20 --no-pager
   sudo stat -c '%a %U:%G %n' /var/lib/security-audit-published/{latest,progress}.json
   sudo -u deployer sh -ec '
     runner=/usr/local/libexec/reckless-security-audit
     for path in "$runner" "$runner/security_audit.py" "$runner/clanker_guide.py" "$runner/report" \
       "$runner/report/render.js" "$runner/report/report.css" "$runner/report/standalone.css" \
       /var/lib/security-audit-published; do
       test ! -w "$path"
     done
     for file in /var/lib/security-audit-published/latest.json /var/lib/security-audit-published/progress.json; do
       test -r "$file" && test ! -w "$file"
     done
     test ! -r /var/lib/security-audit/config.json
     test -w /var/lib/security-audit-requests
   '
   ```

3. Restart the web process so its normal launcher reads the changed env file. For PM2, use the `deployer` login shell and the app name identified earlier (`pm2 restart YOUR_APP_NAME --update-env` if its startup command reads the env file; otherwise use the deployment's ordinary ecosystem reload that supplies this file). Do not run PM2 as root or source the app's env file as root. For a systemd-managed web process using `EnvironmentFile=`, use `sudo systemctl restart YOUR_WEB_UNIT`.
4. Enable the reviewed triggers (`sudo systemctl enable --now security-audit.path security-audit.timer`). In **Admin › Security**, check that Server audit shows the newly generated report, save the prior schedule selection (or keep Weekly), and use **Run checks now**. Confirm the path-backed run starts and completes, the full progress bar and report update, the outside progress remains separate, and the selection survives a page reload. Check `systemctl list-timers security-audit.timer`; to exercise the non-due branch, start `security-audit-scheduled.service` just after a successful full run and confirm the report/progress modification times do not change. Both services use the same root-only lock so they cannot write audit state simultaneously.

### Roll back without restoring the old root path

If the cutover fails, disable and stop `security-audit.path` and `security-audit.timer`, then stop both audit services. Keep root state and the root-published directory for diagnosis; never restart a unit that executes from the app checkout or publishes to the old app-writable directory. To restore the web feature on either app version, use a new empty app-owned directory such as `/home/deployer/reckless-data/security-audit-outside-only`, set `SECURITY_AUDIT_FILE` to its `latest.json`, set `SECURITY_AUDIT_REQUEST_DIR` to that same directory (older builds ignore it), and restart the web app using the same environment-refresh procedure. This intentionally restores only the outside check until the vetted root deployment can be retried. Do not point the app back at the old writable full report or re-enable the old timer or path unit.

### Scanner updates and baseline

The first run on a fresh state directory records a baseline; the waterfall and "since last run" figures fill in from the second run. Continue installing the privileged scanner and any unit changes from a separately verified release, with triggers and services stopped. A regular app deploy updates only the web and outside scanner and must not overwrite the root copy.

After verifying an app deploy, explicitly accept its files as the new baseline if intended. Run the command after confirming neither audit service is running and temporarily stopping both triggers, then restart those triggers:

```
sudo /usr/bin/flock --no-fork /var/lib/security-audit/run.lock \
  /usr/bin/python3 -I -B /usr/local/libexec/reckless-security-audit/security_audit.py \
  --state /var/lib/security-audit --accept --quiet
```

The full root audit reports **App dependencies** as skipped: it never launches a package manager in an app-writable project. For a separate dependency report, run `npm audit --omit=dev --ignore-scripts` from a reviewed copy of the release as a non-root user, preferably in CI or another isolated environment. The audit sends dependency metadata to the configured npm registry; verify the registry and keep the output separate from the trusted full-report directory.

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

The owner or an admin picks **Daily**, **Weekly** or **Monthly** on the Security page. The app runs as `deployer` and never touches systemd, so it only writes the choice to `schedule.json` in `SECURITY_AUDIT_REQUEST_DIR` (`{"frequency", "updated_at", "updated_by"}`, mode 640, replaced atomically). `GET /api/admin/security/schedule` returns it with the last run and the next check; `PUT` with `{"frequency": "daily"}` changes it. Both need the same admin login as the report; writes made with a session cookie also need the `x-security-audit: 1` header, and signed writes bind the request body.

`security-audit.timer` fires every hour (`Persistent=true`, up to 5 minutes' random delay) and starts `security-audit-scheduled.service`, which runs the audit with `--when-due /var/lib/security-audit-requests/schedule.json`. The script then checks its history: if the last full run (manual ones count; `--only` runs don't) is newer than 24 hours, 7 days or 30 days, less an hour of slack, it exits 0 straight away, without touching the report or the progress file. A missing or broken `schedule.json` means weekly. So a daily check keeps roughly the hour of the day it last ran, and a "Run checks now" pushes the next automatic one back.

`security-audit.path` still starts `security-audit.service` for "Run checks now". The scheduled service leaves the run-requested flag alone, so a skipped hour never cancels a click.

## Changes in 1.4.1

- **What we check.** The Security page lists every check, grouped by area, with the outside-in ones (TLS, web, Nostr) in their own group. Each row shows its kind, where it runs, the ATT&CK technique ids its findings can carry, and its last status, score and time. While a check runs, the rows show done, running or waiting.
- **Kinds.** Each test has a `kind`: `exposure` (a live probe of what an attacker can see), `config`, `integrity`, `security`, `privacy` or `resilience`. The scanner derives it from the test's type, then its area, then a one-line override per test (`KIND_BY_TYPE`, `KIND_BY_CATEGORY`, `KIND_BY_TEST`). Reports carry `kind` and `attack` for each test.
- **`--catalog`.** Prints every test as JSON. `platform/extensions/security-audit/checks.json` is that output, so the page can list the checks before any run, and a test fails if it drifts from the scanner. After changing TESTS or the mapping, run `python3 security_audit.py --catalog > checks.json`.
- **`completed_ids` in progress.json** (above). Nothing to do on the server beyond the usual deploy.

## Changes in 1.4.0

- **Renamed to Security Audit.** The script is `security_audit.py` in `platform/extensions/security-audit`, the units are `security-audit.{service,timer,path}` and `security-audit-scheduled.service`, the state folder is `/var/lib/security-audit` (default `~/.security-audit`, or `SECURITY_AUDIT_HOME`), the data folder is `<data>/security-audit` and the app setting is `SECURITY_AUDIT_FILE`. Downloads are named `security-audit-<instance>-<date>[-outside].{md,json}`. The session cookie is `sa_session` and the page's header `x-security-audit: 1`. A site that added the plugin under its old id keeps it; the new id `plebeian.security-audit` is written the next time it's saved. The `/api/admin/security` routes are unchanged.

### Moving a server from 1.3.x

For a site still using the Clanker Audit unit names, use the current [installation procedure](#install-on-a-server), with these additional compatibility steps:

1. Disable and stop the old timer, path and both services, then remove their unit files from `/etc/systemd/system`.
2. Move verified root-owned state (config, baseline and history) to `/var/lib/security-audit` if it hasn't already been renamed. Keep old app-writable reports out of the new published directory.
3. Replace the old Clanker Audit report setting with both new settings from [Cut over and verify](#cut-over-and-verify).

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
sudo systemctl disable --now security-audit.timer security-audit.path
sudo systemctl stop security-audit.service security-audit-scheduled.service
sudo rm /etc/systemd/system/security-audit{,-scheduled}.service /etc/systemd/system/security-audit.{timer,path}
sudo systemctl daemon-reload
```

To keep the unprivileged outside check working, follow the outside-only web configuration in [Roll back without restoring the old root path](#roll-back-without-restoring-the-old-root-path). Removing units does not remove private audit state or report files.
