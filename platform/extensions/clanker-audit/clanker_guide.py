"""
Clanker Audit guide: the answer for every finding.

For each finding the audit attaches three answers:
  explain  plain words: what it means and why it matters (list of paragraphs)
  steps    how to fix it yourself, in order (list); `cmd` stays the copyable command
  prompt   a ready-made prompt to paste into your clanker (AI agent). Every
           prompt asks the clanker to show its plan and wait for approval.

Rules match on the test id and a regular expression over the title. The first
match wins; anything unmatched gets a sensible answer built from the finding's
own detail, fix and command, so no finding ever arrives without one.
Standard library only.
"""

import re

SAFETY = ("Before changing anything, show me exactly what you will run or edit and wait for my approval. "
          "Back up any file before you edit it. Afterwards, re-run `{rerun}` and tell me the result.")

# (test id, title regex, explain[], steps[], prompt body). Placeholders: {title} {detail} {host} {fix} {cmd} {m1}
RULES = [
    ("ports", r"Unexpected open port (\S+)",
     ["A program on this server is listening on {m1} where anyone on the internet can reach it, and it isn't on your approved list.",
      "Every open port is a door. Databases, admin panels and debug servers left open are a common way in."],
     ["Find which program owns the port.", "If it should only be reached locally, bind it to 127.0.0.1 or close it in the firewall.",
      "If it's meant to be public, add it to allowed_ports in the Clanker Audit config."],
     "Clanker Audit found an unexpected open port {m1} on {host} ({detail}). Please find which service owns it (`ss -tulpn`), "
     "tell me what it is and whether it needs to be reachable from the internet. If not, propose either binding it to 127.0.0.1 "
     "or a firewall rule that blocks it from outside."),
    ("firewall", r"Firewall is off|No firewall rules",
     ["Nothing is stopping traffic to any port on this server. If a program opens a port by mistake, the whole internet can reach it."],
     ["Allow SSH first so you don't lock yourself out.", "Allow web traffic (80 and 443) and any other port you really need.",
      "Turn the firewall on and check you can still log in."],
     "{host} has no active firewall ({title}). Please set up ufw (or nftables if ufw isn't available) that allows only SSH, 80 and 443, "
     "plus any port you can show me a running service needs. Allow SSH before enabling, and keep my current session open while you test a new login."),
    ("ssh", r"Password logins",
     ["Anyone on the internet can keep guessing passwords until one works.", "With keys only, a guess is useless: there's no password to find."],
     ["Check you can log in with your SSH key in a second terminal first.", "Turn off password logins and reload SSH.", "Log in again with your key to confirm."],
     "On {host}, SSH still accepts password logins. Please make SSH key-only: confirm a working authorised key exists for every admin user "
     "(stop and tell me if not), set PasswordAuthentication no and KbdInteractiveAuthentication no in /etc/ssh/sshd_config and any file in "
     "sshd_config.d that overrides them, run `sshd -t`, then reload ssh while my current session stays open."),
    ("ssh", r"Root can log in",
     ["Logging in straight as root skips a layer of defence: one stolen key gives full control, and logs can't show which person it was."],
     ["Make sure your normal user can use sudo.", "Set PermitRootLogin no and reload SSH."],
     "On {host}, root can log in over SSH ({detail}). Please check my normal admin user has sudo and a working key, then set PermitRootLogin no, "
     "test with `sshd -t` and reload ssh."),
    ("ssh", r"New SSH key",
     ["A key was added that wasn't there when you last accepted this server's state. If you didn't add it, someone else may have access."],
     ["Check who added the key and when.", "If it isn't yours, remove it now, then look for other changes.", "If it is yours, accept the baseline."],
     "Clanker Audit found a new authorised SSH key on {host}: {detail}. Please show me the key, its comment, the file it is in and that file's "
     "change time, and any logins with it in the auth log. Don't remove it until I confirm whether it's mine."),
    ("ssh", r".",
     ["This SSH setting makes remote login less strict than it should be."],
     ["{fix}", "Run sshd -t, then reload SSH."],
     "On {host}, Clanker Audit flagged an SSH setting: {title} ({detail}). Please explain the risk in one line and propose the sshd_config change: {fix}."),
    ("accounts", r"Second root account",
     ["Another account has the same power as root. Attackers add these to keep a way back in."],
     ["Check whether anyone on your team created it.", "If not, lock it and treat the server as compromised."],
     "Clanker Audit found a second UID 0 account on {host}: {title}. Please show me its /etc/passwd line, when it was created and any logins, "
     "without deleting anything. Then tell me whether this looks like an attack."),
    ("accounts", r".",
     ["Something new appeared in accounts, admin groups, boot services or scheduled jobs since the last accepted run.",
      "Usually that's you installing something. If it isn't, it's a common way attackers stay on a machine."],
     ["Check whether you or a deploy made the change.", "If it's expected, accept the baseline."],
     "Clanker Audit found a change on {host}: {title} ({detail}). Please tell me what it is, which package or person likely created it and when, "
     "and whether it's expected for this server."),
    ("updates", r"security updates? waiting|security advisories",
     ["These patch known flaws. They're published fixes, so attackers know about them too."],
     ["Install updates at a quiet time.", "Reboot if a kernel or core library was updated.", "Check the site loads afterwards."],
     "{host} has security updates waiting ({title}: {detail}). Please list the exact packages and versions, check services restart on boot, "
     "then with my approval install them, reboot if needed and confirm the site and its relay are back up. Tell me how long it was down."),
    ("updates", r"Reboot needed",
     ["An update was installed, but the old code is still running until the server restarts."],
     ["Pick a quiet time.", "Reboot and check everything comes back."],
     "{host} needs a reboot to activate installed updates. Please check every service starts on boot, then propose a quiet time and wait for my go-ahead."),
    ("updates", r".",
     ["The package manager hasn't been kept up to date, so security fixes may be missing."],
     ["{fix}"],
     "On {host}: {title} ({detail}). Please refresh the package lists and tell me what's waiting, without installing anything yet."),
    ("deps", r".",
     ["One of the app's npm packages has a publicly known security flaw: {title}.", "Whether it matters depends on how the app uses that package."],
     ["Check which part of the app pulls it in.", "Update to the fixed version and run the tests.", "Deploy through your normal release process."],
     "Clanker Audit found a vulnerable npm dependency on {host}: {title} ({detail}). Please find which package depends on it (`npm ls` or `bun pm ls`), "
     "whether the vulnerable code path is used, and the smallest upgrade that fixes it. Make the change on a branch and run the tests; don't deploy."),
    ("integrity", r".",
     ["App files changed since the last baseline. After a deploy that's expected.", "If you didn't deploy, an edit outside your release process would look exactly like this."],
     ["Check the changes match your latest release.", "If they do, accept the baseline so next week starts clean."],
     "Clanker Audit says app files on {host} changed since the last baseline ({title}). Please compare each changed file with the build of the "
     "current release, list any that don't match and stop there if any don't. If they all match, tell me so I can accept the baseline."),
    ("secrets", r"nsec|private key|Cashu|wallet|NWC|seed",
     ["A key that controls money or identity is sitting in a readable file: {detail}.",
      "Anyone who can read that file can spend your sats or sign as you. Copies in backups and old commits count too."],
     ["Lock the file down now so only its owner can read it.", "Move the key into a signer or secrets store.",
      "Rotate it: make a new key, move funds or identity over, and retire the old one."],
     "Clanker Audit found a secret in plain text on {host}: {title} at {detail}. Please don't print or copy the secret. Set the file to 600, "
     "find every place that uses it, and propose how to move it into a signer or a 600-permission env file outside the app folder. "
     "Then list the steps to rotate it, including any backups or git history that contain it."),
    ("secrets", r"old release",
     ["Earlier copies of the app are still on disk: {detail}.", "They hold old code and any secrets those releases had, and nothing keeps them patched."],
     ["Check which folder the app runs from.", "Keep that one and one for rollback.", "Remove the rest once you're sure."],
     "Clanker Audit on {host} found {title}: {detail}. Please work out which release folder the running app uses (service file, symlinks), "
     "show me the size of each old one, and propose which to remove. Don't delete anything yet."),
    ("secrets", r".",
     ["A secret is sitting in a readable file: {detail}. Anyone who can read the file can use it."],
     ["Restrict the file.", "Move the secret to a 600-permission env file.", "Rotate it if it was ever shared or committed."],
     "Clanker Audit found {title} at {detail} on {host}. Please don't print the secret. Restrict the file, tell me what uses it, "
     "and propose moving it to a 600-permission env file outside the app folder. List what needs rotating."),
    ("keyperms", r".",
     ["A private key file can be read by other users on this machine: {detail}."],
     ["Make it readable by its owner only.", "Check no other copies are lying around."],
     "On {host}, a key file has loose permissions: {title} ({detail}). Please fix the owner and set it to 600 (folders 700) and check nothing "
     "else needs to read it."),
    ("nostr", r"changed",
     ["Your Nostr {title} since the last run. If you made that change, all is well.",
      "If you didn't, someone else may have your key. That's urgent: they can post and sign as you."],
     ["Check the change in your client.", "If it wasn't you, rotate the key and warn your contacts."],
     "Clanker Audit saw my Nostr {title} ({detail}). Please fetch the new and previous versions from my relays and show me the difference. "
     "Don't publish anything."),
    ("nostr", r"Couldn't reach|didn't answer|unreachable",
     ["A relay in your list didn't answer: {detail}. Your identity was still checked on the others."],
     ["Retry later.", "Remove the relay if it's gone for good."],
     "Check whether the Nostr relay in this finding is permanently offline: {title} ({detail}). If it is, suggest a replacement from the relays "
     "this shop already measures in Admin, Relays."),
    ("nostr", r".",
     ["Something about your Nostr identity looks different: {title}."],
     ["{fix}"],
     "Clanker Audit flagged my Nostr identity: {title} ({detail}). Please investigate from my relays and report back without publishing anything."),
    ("tls", r"expires in",
     ["The HTTPS certificate is close to expiry. Renewal normally happens with 30 days left, so it may be failing.",
      "If it lapses, visitors see a warning and wallets and signers may refuse to connect."],
     ["Check the renewal logs.", "Fix the cause and renew."],
     "The TLS certificate in this finding is close to expiry: {title}. Please look at the Caddy or certbot logs on {host} for failed renewals, "
     "tell me the cause and propose a fix. Don't restart anything without my approval."),
    ("tls", r"old TLS|uses old",
     ["The site still accepts an old version of TLS that has known weaknesses."],
     ["Allow only TLS 1.2 and 1.3 in the web server."],
     "{title}. Please change the web server config on {host} to allow only TLS 1.2 and 1.3, validate the config and show me the diff."),
    ("tls", r".",
     ["Visitors can't make a trusted HTTPS connection: {detail}."],
     ["{fix}"],
     "HTTPS problem on {host}: {title} ({detail}). Please diagnose the certificate chain and DNS and propose a fix."),
    ("web", r"publicly readable",
     ["Anyone can download {title}. Files like .env and .git often contain passwords, keys and the full source."],
     ["Block dotfiles and backups in the web server now.", "Rotate anything that file contained.", "Check access logs to see who downloaded it."],
     "Clanker Audit found {title}. This is urgent. Please add a web server rule that blocks dotfiles and backup files, verify the URL now "
     "returns 404, list every secret the file contained so I can rotate them, and search the access log for downloads of it."),
    ("web", r"content-security-policy",
     ["This header tells browsers which scripts may run on your pages. Without it, one injected script could run with a visitor's signed-in session."],
     ["Start in report-only mode so nothing breaks.", "Watch the browser console for a few days.", "Switch to enforcing once it's clean."],
     "The site sends no Content-Security-Policy header ({title}). Please list every origin the app loads scripts, styles, images, fonts and "
     "websockets from (built assets, relays, Blossom, mints), write a policy allowing only those, and add it as "
     "Content-Security-Policy-Report-Only in the reverse proxy. No third-party fonts or analytics."),
    ("web", r"strict-transport-security",
     ["Without HSTS, a visitor's first request can be downgraded to plain HTTP on a hostile network, such as public Wi-Fi."],
     ["Add the header with a short max-age first.", "Raise it to a year once you're sure HTTPS always works."],
     "Add Strict-Transport-Security to the reverse proxy for this site ({title}): start with max-age=86400, show me the diff, and tell me when it's "
     "safe to raise to 31536000."),
    ("web", r"x-content-type-options",
     ["Browsers may guess a file's type and run something as a script that was uploaded as an image."],
     ["Add X-Content-Type-Options: nosniff in the reverse proxy."],
     "Add X-Content-Type-Options: nosniff to the reverse proxy for this site ({title}). Show me the diff first."),
    ("web", r"referrer-policy",
     ["Without it, the full address of the page a visitor came from can be sent to other sites they click to."],
     ["Add Referrer-Policy: strict-origin-when-cross-origin in the reverse proxy."],
     "Add Referrer-Policy: strict-origin-when-cross-origin to the reverse proxy for this site ({title}). Show me the diff first."),
    ("web", r"loads ",
     ["The page pulls files from other hosts: {detail}. Each of them sees every visitor's IP address and which page they opened."],
     ["Self-host the asset, or remove it."],
     "The site loads assets from third-party hosts ({title}: {detail}). Please find where each is referenced in the app, and propose self-hosting "
     "or removing it. No Google fonts, analytics or trackers."),
    ("backups", r"encrypted",
     ["Backups are running, but they're readable by anyone who gets a copy of them. That's every setting and secret in the shop."],
     ["Install age.", "Create a backup key and keep the private half off this server.", "Pipe the nightly archive through age before it's written."],
     "Backups on {host} aren't encrypted ({detail}). Please find the job that writes them and propose piping the archive through `age -r <public key>`. "
     "I'll give you the public key; never ask for or store the private key on the server."),
    ("backups", r".",
     ["Backups aren't where they should be, or they're old: {title}. If the server died today you might not be able to recover."],
     ["Check the backup job ran and where it writes.", "Run it once by hand and confirm a fresh file appears."],
     "Clanker Audit says: {title} ({detail}) on {host}. Please find the backup job, show me its last runs and errors, and propose a fix."),
    ("egress", r".",
     ["This server talked to an address it hasn't used before: {title} ({detail}). Usually that's an update or an API. Worth knowing, not worrying about."],
     ["Check which program made the connection.", "If it's expected, add the host to the outbound allow list."],
     "A process on {host} made a new outbound connection: {title} ({detail}). Please find which part of the system or app makes this request, "
     "who owns the address, and whether it's needed."),
    ("disk", r".",
     ["The disk is filling up: {title}. When it's full, logs, databases and relays stop writing and the shop can break."],
     ["Find what's using the space.", "Clear old logs, caches and images you don't need."],
     "{host}: {title}. Please show me the 20 largest folders and propose what's safe to delete or rotate. Don't delete anything yet."),
]

_COMPILED = [(tid, re.compile(rx, re.I), ex, st, pr) for tid, rx, ex, st, pr in RULES]


class _Safe(dict):
    def __missing__(self, key):
        return ""


def _fill(text, values):
    return text.format_map(values).replace("  ", " ").strip()


def enrich(finding, test_id, host, rerun):
    """Add explain, steps, prompt and facts to one finding, in place. Returns it."""
    title = finding.get("title", "")
    values = _Safe(title=title, detail=finding.get("detail", "") or "no detail", host=host or "this server",
                   fix=finding.get("fix", "") or "Fix the setting", cmd=finding.get("cmd", ""), m1="")
    for tid, rx, ex, st, pr in _COMPILED:
        if tid != test_id:
            continue
        m = rx.search(title)
        if not m:
            continue
        values["m1"] = m.group(1) if m.groups() else ""
        finding.setdefault("explain", [_fill(p, values) for p in ex])
        steps = [_fill(s, values) for s in st if _fill(s, values)]
        if finding.get("fix") and finding["fix"] not in steps and "{fix}" not in "".join(st):
            steps.append(finding["fix"])
        finding.setdefault("steps", steps)
        finding.setdefault("prompt", _fill(pr, values) + "\n\n" + SAFETY.format(rerun=rerun))
        break
    else:
        finding.setdefault("explain", [finding.get("detail") or title])
        finding.setdefault("steps", [finding["fix"]] if finding.get("fix") else [])
        finding.setdefault("prompt", _fill("Clanker Audit flagged this on {host}: {title} ({detail}). Suggested fix: {fix}. "
                                           "Please investigate and propose the change.", values) + "\n\n" + SAFETY.format(rerun=rerun))
    facts = finding.setdefault("facts", {})
    if finding.get("detail") and "Detail" not in facts and len(finding["detail"]) <= 120:
        facts["Detail"] = finding["detail"]
    return finding
