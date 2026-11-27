# Clanker Audit

Clanker Audit is a weekly security check-up for the site and the server it runs on. Every finding comes with the answer: what it means, how to fix it yourself, and a prompt you can hand to your clanker. It only reads. It never changes the server. The design is in [ADR-0060](adr/ADR-0060-workshop-and-clanker-audit.md).

## What it checks

15 tests: open ports, firewall, outbound traffic, SSH, accounts and startup, security updates, app dependencies, app file integrity, secrets in plain text, key file permissions, Nostr identity, TLS certificates, web exposure, backups and disk space.

## Add it to your shop

Clanker Audit is a Workshop plugin. Nothing of it runs on a shop until an admin adds it.

1. Open **/workshop**, pick **Clanker Audit** and click **Add to my shop** (or use **Admin › Plugins**).
2. That signs a new app settings event with `plugins: [{ id: "plebeian.clanker-audit", enabled: true }]`. **Remove** signs it again with `enabled: false`.
3. **Security** then appears in the admin menu, and its first check starts on its own.

Until it is added, `/api/admin/security` answers 404 `plugin-not-added` and the admin menu hides Security.

## The admin page

Open **Admin › Security**. Only the owner and admins can see it. The page signs each request with your Nostr key (NIP-98), so the server knows an admin is asking.

There are two reports:

- **From outside** runs straight away, with no install. The web server runs `clanker_audit.py --outside <your domain>` itself (it needs `python3` on the server, no root) and keeps the result in `outside.json`, with state in `outside-state/`, beside `CLANKER_AUDIT_FILE`. It covers TLS, web exposure and Nostr.
- **Server audit** is the full 15-test check. It needs root, so the server operator installs it once (below). When both exist, the page switches between them.

- **Run checks now** starts a new outside check (one at a time, about a minute) and asks the timer for a server audit.
- **Download JSON** saves the report.
- Each finding has three tabs: **What it means**, **Fix it yourself** and **Ask your clanker**, each with a Copy button.

## Install on a server

These steps assume the Reckless layout: the app in `/home/deployer/reckless`, settings in `/home/deployer/reckless.env`, data in `/home/deployer/reckless-data`. They need `python3` (3.8 or newer), which Ubuntu and Debian ship.

1. Make the data folder, write the audit's config, and tell the app where the report lives:

   ```
   sudo install -d -o deployer -g deployer -m 750 /home/deployer/reckless-data/clanker-audit
   sudo install -d -m 700 /var/lib/clanker-audit
   sudo tee /var/lib/clanker-audit/config.json >/dev/null <<'JSON'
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
   grep -q '^CLANKER_AUDIT_FILE=' /home/deployer/reckless.env || echo 'CLANKER_AUDIT_FILE=/home/deployer/reckless-data/clanker-audit/latest.json' | sudo tee -a /home/deployer/reckless.env
   ```

2. Install the timer and the run-now trigger, and run it once:

   ```
   sudo cp /home/deployer/reckless/scripts/ops/clanker-audit.service /home/deployer/reckless/scripts/ops/clanker-audit.timer /home/deployer/reckless/scripts/ops/clanker-audit.path /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now clanker-audit.timer clanker-audit.path && sudo systemctl start clanker-audit.service
   ```

3. Restart the app so it reads the new setting, then check:

   ```
   journalctl -u clanker-audit.service -n 20 --no-pager
   ```

The first run records a baseline. The waterfall and "since last run" figures fill in from the second run.

Edit `/var/lib/clanker-audit/config.json` to match a different server: empty lists skip that test. Add `backup_dirs` once backups exist. To trust the current app files as the new integrity baseline after a deploy, run:

```
sudo python3 /home/deployer/reckless/platform/extensions/clanker-audit/clanker_audit.py --state /var/lib/clanker-audit --accept --quiet
```

## Check a site from outside

Without server access, the TLS, web and Nostr checks can run against any public site:

```
python3 platform/extensions/clanker-audit/clanker_audit.py --outside reckless.plebeian.app
```

It writes an HTML report you can open in a browser. If your network re-signs HTTPS (some VPNs and offices do), TLS is skipped rather than reported wrongly.

## Remove it

```
sudo systemctl disable --now clanker-audit.timer clanker-audit.path && sudo rm /etc/systemd/system/clanker-audit.{service,timer,path} && sudo systemctl daemon-reload
```
