#!/usr/bin/env python3
"""
Security Audit v1.5.0: a weekly local security audit for a sovereign AI host.

Part of the Security Audit plugin for Plebeian (platform/extensions/security-audit).

- Python 3.8+ standard library only. No pip installs, no external services.
- Writes one self-contained HTML report (no web fonts, scripts or trackers)
  plus a JSON file, and keeps local history so every run is compared with
  what was expected and with your own average.

Usage
  sudo python3 security_audit.py              # full audit (root gives full coverage)
  python3 security_audit.py --init            # write a starter config to edit
  python3 security_audit.py --demo            # sample report with made-up data
  sudo python3 security_audit.py --accept     # after review: accept current state as the new baseline
  python3 security_audit.py --only ssh,ports  # run a subset
  python3 security_audit.py --outside example.com   # outside-in checks only (TLS, web, Nostr) from any machine
  python3 security_audit.py --catalog             # every test as JSON (what the Security page lists)
  sudo python3 security_audit.py --state /var/lib/security-audit --publish /srv/app-data/security-audit/latest.json

Every finding carries three answers: what it means, how to fix it yourself,
and a prompt to hand to your clanker (see clanker_guide.py).

Weekly (cron, Mondays 06:00)
  0 6 * * 1 /usr/bin/python3 /opt/security-audit/security_audit.py --quiet

Exit codes: 0 all passing, 1 warnings, 2 failures.
"""

import argparse
import base64
import datetime as dt
from functools import lru_cache
import glob
import hashlib
import html
import ipaddress
import json
import os
import platform
import random
import re
import shlex
import shutil
import signal
import tempfile
import socket
import ssl
import stat
import statistics
import subprocess
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    from clanker_guide import enrich
except ImportError:  # the guide is optional; findings then keep their short fix text
    def enrich(finding, test_id, host, rerun):
        return finding

HERE = os.path.dirname(os.path.abspath(__file__))

VERSION = "1.5.0"
STATE_DIR = os.path.expanduser(os.environ.get("SECURITY_AUDIT_HOME", "~/.security-audit"))
IS_ROOT = hasattr(os, "geteuid") and os.geteuid() == 0

DEFAULT_CONFIG = {
    "_help": "Security Audit config. Edit lists to match this machine. Empty lists skip that test.",
    "instance_name": socket.gethostname(),
    "allowed_ports": [22, 80, 443],
    "ssh_contexts": [],  # optional user, host, addr, laddr, lport (and rdomain) for sshd -T -C
    "egress_allow_hosts": ["relay.damus.io", "nos.lol", "relay.primal.net", "github.com"],
    "app_dirs": [],
    "scan_paths": [],
    "key_files": [],
    "domains": [],
    "nostr_pubkey": "",
    "nostr_relays": ["wss://relay.damus.io", "wss://nos.lol"],
    "nostr_kinds": [0, 10002, 10050],
    "backup_dirs": [],
    "backup_max_age_hours": 36,
    "disk_warn_percent": 85,
    "expected_scores": {},
    "secret_skip": ["go/pkg/mod", ".cargo/registry", ".rustup", "site-packages", "dist-packages", ".gradle", ".m2", "vendor"],
}

SEV_PENALTY = {"critical": 45, "high": 20, "medium": 8, "low": 3, "info": 0}
SEV_ORDER = ["critical", "high", "medium", "low", "info"]
INTENSITY = {1: "Light", 2: "Moderate", 3: "Thorough", 4: "Deep", 5: "Intense"}
CATEGORIES = ["Host", "Network", "Software", "Keys & money", "Nostr", "Web", "Resilience"]


# --------------------------------------------------------------------------- helpers

def run(cmd, timeout=60, env=None):
    """Run a command; return (rc, stdout+stderr) or (None, reason) if unavailable. `env` adds to os.environ."""
    if shutil.which(cmd[0]) is None:
        return None, f"{cmd[0]} not installed"
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           env={**os.environ, **env} if env else None)
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except subprocess.TimeoutExpired:
        return None, f"{cmd[0]} timed out after {timeout}s"
    except Exception as e:  # noqa: BLE001
        return None, str(e)


def F(severity, title, detail="", fix="", cmd="", attack=None, d3fend=None, owasp=None):
    f = {"severity": severity, "title": title, "detail": detail, "fix": fix, "cmd": cmd}
    for k, v in (("attack", attack), ("d3fend", d3fend), ("owasp", owasp)):
        if v:
            f[k] = list(v)
    return f


# MITRE ATT&CK technique (Txxxx) and mitigation (Mxxxx) IDs, D3FEND IDs and OWASP Top 10 (2025) categories
# for each rule: (test id, title regex, attack, d3fend, owasp). The first match wins. Only the IDs live here:
# the audit never contacts MITRE or OWASP and ships none of their content. A finding that already carries
# tags (the persistence test sets its own) keeps them.
TAGS = [
    ("secrets", r"nsec|Private key block", ["T1552.004", "T1552.001"], ["D3-FE", "D3-CRO"], []),
    ("secrets", r"old release", ["T1552.001"], ["D3-FEV"], []),
    ("secrets", r"Cashu|Lightning|AWS|API key", ["T1552.001"], ["D3-FE", "D3-CRO"], []),
    ("keyperms", r".", ["T1552.004", "M1022"], ["D3-LFP"], []),
    ("ports", r"Unexpected open port", ["T1190", "M1037"], ["D3-ITF"], ["A02:2025"]),
    ("firewall", r".", ["T1190", "M1037"], ["D3-ITF"], ["A02:2025"]),
    ("egress", r".", ["T1071", "M1037"], ["D3-OTF"], []),
    ("ssh", r"New SSH key", ["T1098.004"], ["D3-LAM"], []),
    ("ssh", r"Password logins|Keyboard-interactive", ["T1021.004", "T1110", "M1042"], ["D3-ACH"], ["A07:2025"]),
    ("ssh", r".", ["T1021.004", "M1042"], ["D3-ACH"], []),
    ("accounts", r"Second root account|Login account added", ["T1136.001", "T1078.003"], ["D3-LAM"], []),
    ("accounts", r"admin", ["T1098", "M1026"], ["D3-LAM"], []),
    ("accounts", r"service", ["T1543.002"], ["D3-SDM"], []),
    ("accounts", r"scheduled job", ["T1053.003"], ["D3-SJA"], []),
    ("updates", r"security|Reboot|Package lists", ["M1051"], ["D3-SU"], []),
    ("deps", r".", ["T1195.002", "M1051"], ["D3-SU", "D3-SWI"], ["A03:2025"]),
    ("integrity", r".", ["T1565.001"], ["D3-FIM"], ["A08:2025"]),
    ("tls", r"uses old", ["T1557"], ["D3-ET"], ["A04:2025"]),
    ("tls", r".", [], ["D3-CA"], ["A04:2025"]),
    ("web", r"publicly readable", ["T1552.001", "T1190"], [], ["A02:2025"]),
    ("web", r"header", [], ["D3-ACH"], ["A02:2025"]),
    ("backups", r".", ["T1485", "T1486", "M1053"], ["D3-RF"], []),
]
_TAGS = [(tid, re.compile(rx, re.I), a, d, o) for tid, rx, a, d, o in TAGS]


def tag(finding, test_id):
    """Add attack / d3fend / owasp lists to a finding from TAGS, in place, unless it already has them."""
    if any(k in finding for k in ("attack", "d3fend", "owasp")):
        return finding
    for tid, rx, a, d, o in _TAGS:
        if tid == test_id and rx.search(finding.get("title", "")):
            for k, v in (("attack", a), ("d3fend", d), ("owasp", o)):
                if v:
                    finding[k] = list(v)
            break
    return finding


def tag_facts(finding):
    """Show the tags as plain text facts on the report card (IDs only, no links or MITRE text)."""
    facts = finding.setdefault("facts", {})
    for k, label in (("attack", "ATT&CK"), ("d3fend", "D3FEND"), ("owasp", "OWASP")):
        if finding.get(k):
            facts[label] = ", ".join(finding[k])
    return finding


class Skip(Exception):
    def __init__(self, reason, findings=None, metrics=None):
        super().__init__(reason)
        self.findings = findings or []
        self.metrics = metrics or {}


def load_json(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return default


def save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2, sort_keys=True)
    os.replace(tmp, path)


def sha256_file(path, limit=50 * 1024 * 1024):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        read = 0
        while True:
            b = f.read(1 << 16)
            if not b:
                break
            h.update(b)
            read += len(b)
            if read > limit:
                h.update(b"<truncated>")
                break
    return h.hexdigest()


def walk_files(roots, max_files=20000, max_size=2 * 1024 * 1024,
               skip_dirs=("node_modules", ".git", ".cache", "__pycache__", ".venv", "venv", ".npm", ".bun"),
               skip_paths=(), pruned=None):
    """Yield regular files under roots. skip_paths are path fragments such as "go/pkg/mod";
    a folder whose path contains one is not entered and is added to `pruned` if given."""
    frags = ["/" + f.strip("/") + "/" for f in skip_paths if f.strip("/")]
    n = 0
    for root in roots:
        root = os.path.expanduser(root)
        if os.path.isfile(root):
            yield root
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            keep = []
            for d in dirnames:
                if d in skip_dirs:
                    continue
                full = os.path.join(dirpath, d) + "/"
                if frags and any(f in full for f in frags):
                    if pruned is not None:
                        pruned.append(full.rstrip("/"))
                    continue
                keep.append(d)
            dirnames[:] = keep
            for fn in filenames:
                p = os.path.join(dirpath, fn)
                try:
                    st = os.lstat(p)
                except OSError:
                    continue
                if not stat.S_ISREG(st.st_mode) or st.st_size > max_size:
                    continue
                yield p
                n += 1
                if n >= max_files:
                    return


# --------------------------------------------------------------------------- nostr bits

_B32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def npub_to_hex(s):
    s = (s or "").strip().lower()
    if re.fullmatch(r"[0-9a-f]{64}", s):
        return s
    if not s.startswith("npub1"):
        return ""
    data = [_B32.find(c) for c in s[5:]][:-6]
    acc, bits, out = 0, 0, bytearray()
    for v in data:
        if v < 0:
            return ""
        acc = (acc << 5) | v
        bits += 5
        while bits >= 8:
            bits -= 8
            out.append((acc >> bits) & 0xFF)
    return out.hex()[:64]


def ws_query(url, filters, timeout=8):
    """Minimal websocket client: send one REQ, collect EVENTs until EOSE."""
    u = urlparse(url)
    host, port = u.hostname, u.port or (443 if u.scheme == "wss" else 80)
    sock = socket.create_connection((host, port), timeout=timeout)
    if u.scheme == "wss":
        sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
    key = base64.b64encode(os.urandom(16)).decode()
    sock.sendall((f"GET {u.path or '/'} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\n"
                  f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
                  "User-Agent: security-audit\r\n\r\n").encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        c = sock.recv(4096)
        if not c:
            raise ConnectionError("handshake closed")
        buf += c
    head, buf = buf.split(b"\r\n\r\n", 1)
    if b" 101" not in head.split(b"\r\n")[0]:
        raise ConnectionError(head.split(b"\r\n")[0].decode(errors="replace"))

    def send(text, opcode=1):
        payload = text.encode() if isinstance(text, str) else text
        hdr = bytearray([0x80 | opcode])
        n = len(payload)
        if n < 126:
            hdr.append(0x80 | n)
        elif n < 65536:
            hdr.append(0x80 | 126)
            hdr += n.to_bytes(2, "big")
        else:
            hdr.append(0x80 | 127)
            hdr += n.to_bytes(8, "big")
        mask = os.urandom(4)
        hdr += mask
        sock.sendall(bytes(hdr) + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

    def need(n):
        nonlocal buf
        while len(buf) < n:
            c = sock.recv(65536)
            if not c:
                raise ConnectionError("closed")
            buf += c
        out, buf = buf[:n], buf[n:]
        return out

    sub = "audit" + os.urandom(3).hex()
    send(json.dumps(["REQ", sub] + filters))
    events, frag = [], b""
    deadline = time.time() + timeout
    while time.time() < deadline:
        b1, b2 = need(2)
        op, n = b1 & 0x0F, b2 & 0x7F
        if n == 126:
            n = int.from_bytes(need(2), "big")
        elif n == 127:
            n = int.from_bytes(need(8), "big")
        if b2 & 0x80:
            m = need(4)
            data = bytes(b ^ m[i % 4] for i, b in enumerate(need(n)))
        else:
            data = need(n)
        if op == 9:
            send(data, 10)
            continue
        if op == 8:
            break
        frag += data
        if not (b1 & 0x80):
            continue
        msg, frag = frag, b""
        try:
            m = json.loads(msg)
        except ValueError:
            continue
        if m and m[0] == "EVENT" and len(m) > 2:
            events.append(m[2])
        elif m and m[0] in ("EOSE", "CLOSED"):
            break
    try:
        send(json.dumps(["CLOSE", sub]))
        sock.close()
    except Exception:  # noqa: BLE001
        pass
    return events


# --------------------------------------------------------------------------- tests

def t_ports(ctx):
    rc, out = run(["ss", "-H", "-tulnp"])
    if rc is None:
        raise Skip(out)
    allowed = set(ctx.cfg["allowed_ports"])
    seen, findings = {}, []
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 5:
            continue
        proto, local = parts[0], parts[4]
        addr, _, port = local.rpartition(":")
        addr = addr.strip("[]").split("%")[0]
        if not port.isdigit():
            continue
        proc = re.search(r'users:\(\("([^"]+)"', line)
        proc = proc.group(1) if proc else "?"
        try:
            loop = ipaddress.ip_address(addr).is_loopback
        except ValueError:
            loop = addr in ("localhost",)
        key = (proto, int(port))
        if loop:
            continue
        seen[key] = proc
    for (proto, port), proc in sorted(seen.items()):
        if port not in allowed:
            findings.append(F("high", f"Unexpected open port {proto}/{port}",
                              f"Listening on a public interface (process: {proc}).",
                              "Bind it to 127.0.0.1, firewall it, or add it to allowed_ports if intended.",
                              f"sudo ss -tulnp | grep ':{port} '"))
    if not IS_ROOT:
        findings.append(F("info", "Process names hidden", "Run as root to see which program owns each port."))
    return findings, {"public listeners": len(seen), "allowed": len(allowed)}


def _fw_port_ranges(value):
    """Only literal numeric ports, ranges and anonymous sets; named/dynamic sets are unknown."""
    if isinstance(value, dict) and set(value) == {"set"}:
        if not isinstance(value["set"], list):
            raise ValueError("invalid firewall port set")
        return tuple(r for item in value["set"] for r in _fw_port_ranges(item))
    if isinstance(value, dict) and set(value) == {"range"}:
        low, high = value["range"]
    elif isinstance(value, str) and ":" in value:
        low, high = value.split(":")
        low, high = low or 0, high or 65535
    elif isinstance(value, str) and "," in value:
        return tuple(r for item in value.split(",") for r in _fw_port_ranges(item))
    else:
        low = high = value
    if not all(type(n) is int or (isinstance(n, str) and n.isdecimal()) for n in (low, high)):
        raise ValueError("unsupported firewall port match")
    low, high = int(low), int(high)
    if not 0 <= low <= high <= 65535:
        raise ValueError("invalid firewall port range")
    return ((low, high),)


def _fw_nft_match(expr):
    left, op, right = expr["left"], expr["op"], expr["right"]
    if op not in ("==", "!=", "in"):
        return (("unknown", None, False),)
    negated = op == "!="
    if left == {"meta": {"key": "iifname"}} and right == "lo":
        return (("loopback", None, negated),)
    if left == {"meta": {"key": "l4proto"}}:
        values = right.get("set") if isinstance(right, dict) else [right]
        if isinstance(values, list) and all(isinstance(v, (str, int)) and not str(v).startswith("@") for v in values):
            return (("protocol", tuple(map(str, values)), negated),)
    if left == {"meta": {"key": "nfproto"}} and right in ("ipv4", "ipv6"):
        return (("family", int(right[-1]), negated),)
    if left == {"ct": {"key": "state"}}:
        values = right.get("set") if isinstance(right, dict) else [right]
        if isinstance(values, list) and all(v in ("new", "established", "related", "invalid", "untracked") for v in values):
            return (("state", tuple(values), negated),)
    payload = left.get("payload") if isinstance(left, dict) else None
    if isinstance(payload, dict) and payload.get("protocol") in ("icmp", "icmpv6"):
        return (("protocol", (payload["protocol"],), False), ("unknown", None, False))
    if payload == {"protocol": "ip", "field": "protocol"} and isinstance(right, (str, int)) and not str(right).startswith("@"):
        return (("family", 4, False), ("protocol", (str(right),), negated))
    if isinstance(payload, dict) and payload.get("field") == "dport" and payload.get("protocol") in ("tcp", "udp"):
        proto = ("protocol", (payload["protocol"],), False)
        try:
            return (proto, ("port", _fw_port_ranges(right), negated))
        except (TypeError, ValueError, RecursionError):
            return (proto, ("unknown", None, False))
    return (("unknown", None, False),)


def _fw_nft_rules(out):
    tables, roots, pending = {}, {}, []
    items = json.loads(out)["nftables"]
    if not isinstance(items, list):
        raise ValueError("invalid nft ruleset")
    for item in items:
        if not isinstance(item, dict) or len(item) != 1:
            raise ValueError("invalid nft ruleset object")
        if "chain" in item:
            chain = item["chain"]
            family = chain["family"]
            if family not in ("ip", "ip6", "inet"):
                continue
            table = tables.setdefault((family, chain["table"]), {})
            name = chain["name"]
            policy = None
            if chain.get("hook") == "input":
                if chain.get("type") != "filter" or chain.get("policy", "accept") not in ("accept", "drop"):
                    raise ValueError("unsupported nft input base chain")
                policy = chain.get("policy", "accept")
                roots.setdefault((family, chain["table"]), []).append(name)
            table[name] = (policy, [])
        elif "rule" in item:
            pending.append(item["rule"])
        elif not set(item) <= {"metainfo", "table", "set", "map", "element", "flowtable", "counter", "quota",
                               "ct helper", "ct timeout", "ct expectation", "limit", "synproxy", "secmark"}:
            raise ValueError("unrecognized nft ruleset object")
    for rule in pending:
        table = tables.get((rule["family"], rule["table"]))
        if table is None:
            if rule["family"] in ("ip", "ip6", "inet"):
                raise ValueError("nft chain definitions missing")
            continue
        tests, action = [], ("next", None)
        # Only a rule's match statements before the verdict can constrain that verdict.
        for expr in rule["expr"]:
            if len(expr) != 1:
                action = ("unknown", None)
                break
            kind, value = next(iter(expr.items()))
            if kind == "match":
                tests.extend(_fw_nft_match(value))
            elif kind in ("counter", "log", "comment"):
                continue
            elif kind in ("limit", "quota"):
                tests.append(("unknown", None, False))
            elif kind in ("accept", "drop", "reject", "return", "continue"):
                action = ({"reject": "drop", "continue": "next"}.get(kind, kind), None)
                break
            elif kind in ("jump", "goto"):
                action = (kind, value["target"])
                break
            else:
                action = ("unknown", None)
                break
        table[rule["chain"]][1].append((tests, action))
    return [(key[0], tables[key], names) for key, names in roots.items()]


def _fw_iptables_rule(tokens, chains):
    tests, action, negated = [], ("next", None), False
    pos = 0
    while pos < len(tokens):
        opt = tokens[pos]
        pos += 1
        if opt == "!":
            negated = not negated
            continue
        if pos >= len(tokens):
            tests.append(("unknown", None, False))
            break
        val = tokens[pos]
        test = None
        if opt in ("-p", "--protocol"):
            if val not in ("all", "0"):
                test = ("protocol", (val,), negated)
        elif opt in ("-i", "--in-interface") and val == "lo":
            test = ("loopback", None, negated)
        elif opt in ("--ctstate", "--state") and set(val.split(",")) <= {"NEW", "ESTABLISHED", "RELATED", "INVALID", "UNTRACKED"}:
            test = ("state", tuple(v.lower() for v in val.split(",")), negated)
        elif opt in ("--dport", "--dports", "--destination-port", "--destination-ports"):
            try:
                test = ("port", _fw_port_ranges(val), negated)
            except (TypeError, ValueError, RecursionError):
                test = ("unknown", None, False)
        elif opt in ("-s", "--source", "-d", "--destination") and val in ("0.0.0.0/0", "::/0"):
            test = ("constant", True, negated)
        elif opt in ("-m", "--match") and val in ("tcp", "udp", "multiport", "conntrack", "state", "comment"):
            pass
        elif opt == "--comment":
            pass
        elif opt in ("-j", "--jump", "-g", "--goto"):
            terms = {"ACCEPT": "accept", "DROP": "drop", "REJECT": "drop", "RETURN": "return",
                     "LOG": "next", "NFLOG": "next"}
            if val in terms:
                action = (terms[val], None)
            elif val in chains:
                action = ("goto" if opt in ("-g", "--goto") else "jump", val)
            else:
                action = ("unknown", None)
            break
        else:
            tests.append(("unknown", None, False))
            # Some unsupported options take no operand. Do not consume the next option.
            if val.startswith("-") or val == "!":
                negated = False
                continue
        if test is not None:
            tests.append(test)
        negated = False
        pos += 1
    return tests, action


def _fw_iptables_rules(out, family):
    chains, pending, in_filter, complete = {}, [], False, False
    for line in out.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("*"):
            if in_filter:
                raise ValueError("missing iptables filter COMMIT")
            in_filter = line == "*filter"
        elif in_filter and line == "COMMIT":
            in_filter, complete = False, True
        elif in_filter and line.startswith(":"):
            name, policy, _ = line[1:].split(None, 2)
            if policy not in ("ACCEPT", "DROP", "-"):
                raise ValueError("unsupported iptables policy")
            chains[name] = (None if policy == "-" else policy.lower(), [])
        elif in_filter and line.startswith("-A "):
            pending.append(shlex.split(line))
        elif in_filter:
            raise ValueError("unsupported iptables save format")
        elif not line.startswith(("-A ", ":")) and line != "COMMIT":
            raise ValueError("unexpected iptables save output")
    if in_filter or (complete and not chains.get("INPUT", (None,))[0]):
        raise ValueError("incomplete iptables filter table")
    if not complete:
        return []
    for _, name, *tokens in pending:
        chains[name][1].append(_fw_iptables_rule(tokens, chains))
    return [(family, chains, ["INPUT"])]


def _fw_chain_eval(chains, roots, version, proto, port, state):
    """Possible verdicts for a non-loopback packet at the host INPUT hook."""
    def matches(tests):
        result = True
        for kind, value, negated in tests:
            if kind == "unknown":
                result = None
                continue
            ok = {"loopback": lambda: False, "constant": lambda: value, "state": lambda: state in value,
                  "family": lambda: value == version,
                  "protocol": lambda: proto in value or ("6" if proto == "tcp" else "17") in value,
                  "port": lambda: any(low <= port <= high for low, high in value)}[kind]()
            if ok == negated:
                return False
        return result

    @lru_cache(maxsize=None)
    def visit(name):
        policy, rules = chains[name]
        verdicts, fallthrough = set(), True
        for tests, (action, target) in rules:
            matched = matches(tests)
            if matched is False or action == "next":
                continue
            if action == "unknown":
                verdicts.add("unsupported")
            elif action == "return":
                verdicts.add(policy or "return")
            elif action in ("jump", "goto"):
                outcomes = visit(target)
                verdicts.update(outcomes - {"return"})
                if "return" in outcomes:
                    if action == "goto":
                        verdicts.add(policy or "return")
                    else:
                        continue
            else:
                verdicts.add(action)
            if matched is True:
                fallthrough = False
                break
        if fallthrough:
            verdicts.add(policy or "return")
        return verdicts

    outcomes = [visit(name) for name in roots]
    if any("unsupported" in o for o in outcomes):
        return "unsupported"
    if {"drop"} in outcomes:
        return "drop"
    if all(o == {"accept"} for o in outcomes):
        return "accept"
    return "unknown"


def _fw_legacy_absent(version):
    # These procfs entries list registered legacy tables, not nft compatibility tables.
    # When the legacy subsystem is not loaded its proc entry is absent.
    path = "/proc/net/" + ("ip_tables_names" if version == 4 else "ip6_tables_names")
    try:
        with open(path) as f:
            return "filter" not in f.read().split()
    except FileNotFoundError:
        return os.path.isdir("/proc/net")
    except OSError:
        return False


def _fw_layers():
    """Read actual kernel rules. A frontend status line cannot substitute for them."""
    layers, missing = [], {4: [], 6: []}
    rc, out = run(["nft", "-j", "list", "ruleset"], timeout=10)
    try:
        if rc != 0:
            raise ValueError
        layers.extend(_fw_nft_rules(out))
    except (AttributeError, KeyError, TypeError, ValueError, RecursionError):
        for version in missing:
            missing[version].append("nftables")
    for version, prefix, family in ((4, "iptables", "ip"), (6, "ip6tables", "ip6")):
        if _fw_legacy_absent(version):
            continue
        rc, out = run([prefix + "-legacy-save", "-t", "filter"], timeout=10)
        if rc is None and out == prefix + "-legacy-save not installed":
            vr, ver = run([prefix, "--version"], timeout=10)
            if vr == 0 and "(legacy)" in ver:
                rc, out = run([prefix + "-save", "-t", "filter"], timeout=10)
        try:
            if rc != 0:
                raise ValueError
            parsed = _fw_iptables_rules(out, family)
            # The proc listing indicated a filter could exist. Empty output cannot prove otherwise.
            if not parsed:
                raise ValueError
            layers.extend(parsed)
        except (KeyError, TypeError, ValueError, RecursionError):
            missing[version].append(prefix + " legacy filter")
    return layers, missing


def t_firewall(ctx):
    try:
        allowed = set(ctx.cfg["allowed_ports"])
        if any(type(p) is not int or not 1 <= p <= 65535 for p in allowed):
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise Skip("allowed_ports must be a list of TCP/UDP port numbers")
    layers, missing = _fw_layers()
    scope = ("Non-loopback TCP/UDP packets at the host INPUT hook in NEW, UNTRACKED or INVALID state; "
             "excludes forwarding, container ingress and upstream controls.")
    metrics = {"scope": scope}
    findings, incomplete = [], []
    for version, family in ((4, "ip"), (6, "ip6")):
        applicable = [(chains, roots) for layer, chains, roots in layers if layer in (family, "inet")]
        borders = {1, 65536} | allowed | {p + 1 for p in allowed}
        for chains, _ in applicable:
            for _, rules in chains.values():
                for tests, _ in rules:
                    for kind, value, _ in tests:
                        if kind == "port":
                            borders.update(max(1, p) for low, high in value for p in (low, high + 1))
        ordered = sorted(borders)
        example, uncertain = None, False
        rule_count = sum(len(rules) for chains, _ in applicable for _, rules in chains.values())
        intervals = zip(ordered, ordered[1:])
        if rule_count * len(ordered) * 6 > 250000:
            intervals, uncertain = (), True
        for p, end in intervals:
            if p in allowed:
                continue
            for proto in ("tcp", "udp"):
                for state in ("new", "untracked", "invalid"):
                    try:
                        outcomes = [_fw_chain_eval(chains, roots, version, proto, p, state) for chains, roots in applicable]
                    except (KeyError, RecursionError):
                        outcomes = ["unsupported"]
                    if "unsupported" in outcomes:
                        uncertain = True
                    elif "drop" in outcomes:
                        continue
                    elif missing[version] or "unknown" in outcomes:
                        uncertain = True
                    elif example is None:
                        example = f"{proto.upper()}/{p}" + (f"–{end - 1}" if end > p + 1 else "") + f" ({state.upper()})"
        if example:
            metrics[f"IPv{version} host input"] = "allows unapproved ports"
            findings.append(F("critical" if not applicable else "high",
                              "Firewall is off" if not applicable else f"Firewall allows unapproved IPv{version} inbound ports",
                              f"IPv{version} INPUT rules would admit traffic on {example}, outside allowed_ports. {scope}",
                              "Review the full rule order. Keep intended SSH access open before restricting new inbound traffic."))
        else:
            metrics[f"IPv{version} host input"] = "unverified" if uncertain else "blocks unapproved ports"
        if uncertain:
            incomplete.append(f"IPv{version}" + (f" ({', '.join(missing[version])} unreadable)" if missing[version] else " (unsupported or conditional rules)"))
    if incomplete:
        reason = "Could not verify the full effective inbound firewall: " + ", ".join(incomplete) + "."
        if not findings:
            raise Skip(reason, metrics=metrics)
        findings.append(F("info", "Firewall coverage is partial", reason))
    return findings, metrics


SSHD_CONFIG = "/etc/ssh/sshd_config"
SSH_CONTEXT_FIELDS = ("user", "host", "addr", "laddr", "lport")


def _ssh_config_has_match(path):
    """Detect Match, not its semantics. Let sshd determine all effective settings."""
    seen = set()

    def visit(fp, active):
        canonical = os.path.realpath(fp)
        if canonical in active or len(active) > 16 or len(seen) >= 128:
            raise ValueError("SSH include traversal incomplete")
        seen.add(canonical)
        has_match = False
        if not stat.S_ISREG(os.stat(fp).st_mode):
            raise ValueError("SSH config is not a regular file")
        with open(fp, encoding="utf-8") as f:
            lines = f.read(1024 * 1024 + 1)
        if len(lines) > 1024 * 1024:
            raise ValueError("SSH config too large")
        for line in lines.splitlines():
            line = line.lstrip()
            if not line or line.startswith("#"):
                continue
            m = re.match(r"^(\w+)(?=[\s=]|$)", line, re.ASCII)
            if not m:
                raise ValueError("unrecognized SSH config syntax")
            keyword = m[1].lower()
            if keyword == "match":
                has_match = True
            if keyword != "include":
                continue
            arguments = line[m.end():].lstrip()
            if arguments.startswith("="):
                arguments = arguments[1:].lstrip()
            patterns = shlex.split(arguments, comments=True)
            if not patterns:
                raise ValueError("empty SSH Include")
            for pattern in patterns:
                # Relative paths in server Includes are relative to /etc/ssh, not to the including file.
                # If shell quoting/expansion would be needed, do not claim complete source coverage.
                if not re.fullmatch(r"[\w/.*?\[\]-]+", pattern, re.ASCII) or "\\" in arguments:
                    raise ValueError("unsupported SSH Include syntax")
                spec = os.path.join(os.path.dirname(SSHD_CONFIG), pattern)
                if glob.has_magic(os.path.dirname(spec)):
                    raise ValueError("could not inspect SSH Include directories")
                matches = sorted(glob.glob(spec))
                if not matches:
                    parent = os.path.dirname(spec)
                    try:
                        os.listdir(parent)
                    except FileNotFoundError:
                        pass  # OpenSSH permits a glob with no matching file.
                for child in matches:
                    has_match = visit(child, active | {canonical}) or has_match
        return has_match

    return visit(path, set())


def _ssh_effective(spec=None):
    cmd = ["sshd", "-T", "-f", SSHD_CONFIG]
    if spec is not None:
        cmd.extend(("-C", spec))
    rc, out = run(cmd, timeout=10)
    if rc != 0:
        return None
    conf = {}
    for line in out.splitlines():
        fields = line.split(None, 1)
        if len(fields) == 2:
            conf.setdefault(fields[0].lower(), fields[1].strip().lower())
    domains = {"passwordauthentication": ("yes", "no"),
               "permitrootlogin": ("yes", "no", "prohibit-password", "without-password", "forced-commands-only"),
               "kbdinteractiveauthentication": ("yes", "no"),
               "x11forwarding": ("yes", "no")}
    if any(conf.get(k) not in values for k, values in domains.items()) or not conf.get("maxauthtries", "").isdigit():
        return None
    return conf


def _ssh_context_spec(data):
    if not isinstance(data, dict) or not set(SSH_CONTEXT_FIELDS) <= set(data) <= {*SSH_CONTEXT_FIELDS, "rdomain"}:
        raise ValueError("incomplete SSH context")
    safe = r"[A-Za-z0-9_.:@%\-]{1,255}"
    if any((not isinstance(v, str) and not (k == "lport" and type(v) is int)) or not re.fullmatch(safe, str(v))
           for k, v in data.items()):
        raise ValueError("invalid SSH context field")
    for k in ("addr", "laddr"):
        ipaddress.ip_address(data[k])
    if not str(data["lport"]).isdigit() or not 1 <= int(data["lport"]) <= 65535:
        raise ValueError("invalid SSH context port")
    return ",".join(f"{k}={data[k]}" for k in (*SSH_CONTEXT_FIELDS, "rdomain") if k in data)


def _ssh_contexts(cfg, conf):
    """Deterministic synthetic root/user samples plus operator-supplied contexts."""
    names = ["root"]
    try:
        with open("/etc/passwd") as f:
            for line in f:
                fields = line.rstrip("\n").split(":")
                if (len(fields) == 7 and fields[2].isdigit() and 1000 <= int(fields[2]) < 65534
                        and re.fullmatch(r"[A-Za-z0-9_.@-]{1,255}", fields[0])
                        and not fields[6].endswith(("/nologin", "/false"))):
                    names.append(fields[0])
                    break
    except OSError:
        pass  # Samples are not considered exhaustive.
    ports = conf.get("port", "22")
    specs = {}
    for n, user in enumerate(names):
        for addr, local in (("192.0.2.1", "192.0.2.2"), ("2001:db8::1", "2001:db8::2")):
            spec = _ssh_context_spec(dict(user=user, host=addr, addr=addr, laddr=local, lport=ports))
            specs[spec] = ("root" if n == 0 else "local user") + f" IPv{ipaddress.ip_address(addr).version} sample", user
    configured = cfg.get("ssh_contexts", [])
    invalid = not isinstance(configured, list) or len(configured) > 16
    for n, data in enumerate(configured[:16] if isinstance(configured, list) else [], 1):
        try:
            spec = _ssh_context_spec(data)
            specs[spec] = (f"configured context {n}", data["user"])
        except (ValueError, TypeError):
            invalid = True
    return specs, invalid


def _ssh_findings(settings):
    """Aggregate one finding per directive rather than penalizing every matching sample."""
    findings = []
    checks = [
        ("passwordauthentication", "high", "Password logins are allowed",
         "Password authentication is enabled; another authentication method may still be required.", "PasswordAuthentication"),
        ("permitrootlogin", "high", "Root can log in over SSH",
         "The root policy does not require a non-root SSH account.", "PermitRootLogin"),
        ("kbdinteractiveauthentication", "medium", "Keyboard-interactive login is on",
         "This may allow a password-style SSH challenge.", "KbdInteractiveAuthentication"),
        ("x11forwarding", "low", "X11 forwarding is on",
         "Rarely needed on a server and widens the attack surface.", "X11Forwarding"),
    ]
    for key, sev, title, detail, directive in checks:
        bad = [(label, conf[key]) for label, user, conf in settings
               if conf[key] != "no" and (key != "permitrootlogin" or user == "root")]
        if bad:
            if key == "permitrootlogin" and all(val != "yes" for _, val in bad):
                sev, title = "low", "SSH permits restricted root authentication"
            context = "; ".join(f"{label}: {value}" for label, value in bad)
            findings.append(F(sev, title, f"{detail} Effective setting ({context}).",
                              f"Set {directive} no in the applicable SSH configuration and validate before reloading.",
                              "sudo sshd -t && sudo systemctl reload ssh"))
    tries = [(label, int(conf["maxauthtries"])) for label, _, conf in settings if int(conf["maxauthtries"]) > 4]
    if tries:
        contexts = "; ".join(f"{label}: {val}" for label, val in tries)
        findings.append(F("low", f"MaxAuthTries is {max(v for _, v in tries)}",
                          f"Each connection may try many keys or passwords ({contexts}).", "Set MaxAuthTries 3."))
    return findings


def _ssh_keys(ctx):
    findings = []
    # authorized keys: compare with baseline
    keys = []
    homes = ["/root"] + [os.path.join("/home", d) for d in (os.listdir("/home") if os.path.isdir("/home") else [])]
    for h in homes:
        p = os.path.join(h, ".ssh", "authorized_keys")
        try:
            for l in open(p):
                l = l.strip()
                if l and not l.startswith("#"):
                    keys.append(f"{h}:{hashlib.sha256(l.encode()).hexdigest()[:16]}:{l.split()[-1] if len(l.split()) > 2 else ''}")
        except OSError:
            pass
    base = ctx.baseline.get("ssh_keys")
    if base is None:
        ctx.new_baseline["ssh_keys"] = keys
        findings.append(F("info", "SSH key baseline recorded", f"{len(keys)} authorised keys remembered for next time."))
    else:
        added = sorted(set(keys) - set(base))
        for k in added:
            h, _, comment = k.split(":", 2)
            findings.append(F("high", "New SSH key can log in", f"Added to {h} ({comment or 'no comment'}).",
                              "If you didn't add this key, remove it now. If you did, accept the baseline.",
                              f"sudo nano {h}/.ssh/authorized_keys"))
        ctx.new_baseline["ssh_keys"] = keys
    return findings, len(keys)


def t_ssh(ctx):
    conf = _ssh_effective()
    if conf is None:
        raise Skip("Could not read effective OpenSSH settings with sshd -T; unavailable, inaccessible, or invalid configuration.")
    reasons = []
    try:
        conditional = _ssh_config_has_match(SSHD_CONFIG)
    except (OSError, UnicodeError, ValueError, RecursionError):
        conditional = None
    if conditional is None:
        reasons.append("the config and its Include files could not be fully inspected for Match")
    elif conditional:
        reasons.append("Match branches were sampled, not exhaustively verified")
    specs, bad_config = _ssh_contexts(ctx.cfg, conf)
    if bad_config:
        reasons.append("ssh_contexts contains invalid entries or exceeds the 16-context limit")
    settings = [("global configuration", "root", conf)] if conditional is False else []
    successful = 0
    for spec, (label, user) in specs.items():
        effective = _ssh_effective(spec)
        if effective is not None:
            settings.append((label, user, effective))
            successful += 1
    if successful < len(specs):
        reasons.append("sshd -T -C did not return complete settings for every sampled context")
    findings = _ssh_findings(settings)
    proven = any(f["severity"] in ("high", "medium") for f in findings)
    key_findings, key_count = _ssh_keys(ctx)
    findings.extend(key_findings)
    metrics = {"settings read": len(conf), "authorised keys": key_count,
               "connection samples evaluated": successful, "connection samples attempted": len(specs),
               "config scope": "Effective settings from sshd -T/-C, not an authentication attempt or running-daemon attestation."}
    if reasons:
        reason = "SSH coverage is partial: " + "; ".join(reasons) + "."
        # Preserve confirmed settings and key findings even when the policy cannot pass.
        if not proven and not any(f["severity"] == "high" for f in key_findings):
            raise Skip(reason, findings, metrics)
        findings.append(F("info", "SSH coverage is partial", reason))
    return findings, metrics


def t_accounts(ctx):
    findings, users, admins, units, crons = [], [], [], [], []
    for l in open("/etc/passwd"):
        p = l.strip().split(":")
        if len(p) < 7:
            continue
        name, uid, shell = p[0], int(p[2]), p[6]
        if uid == 0 and name != "root":
            findings.append(F("critical", f"Second root account: {name}", "Another user has UID 0.",
                              "Remove or fix this account immediately.", f"sudo usermod -u 1999 {name}"))
        if (uid >= 1000 or uid == 0) and not shell.endswith(("nologin", "false")):
            users.append(name)
    for l in open("/etc/group"):
        p = l.strip().split(":")
        if len(p) >= 4 and p[0] in ("sudo", "wheel", "admin"):
            admins += [f"{p[0]}:{u}" for u in p[3].split(",") if u]
    rc, out = run(["systemctl", "list-unit-files", "--type=service", "--state=enabled", "--no-legend"])
    if rc == 0:
        units = sorted(l.split()[0] for l in out.splitlines() if l.strip())
    for path in ["/etc/crontab"] + [os.path.join(d, f) for d in ("/etc/cron.d", "/var/spool/cron/crontabs")
                                    if os.path.isdir(d) and os.access(d, os.R_OK) for f in os.listdir(d)]:
        try:
            for l in open(path):
                l = l.strip()
                if l and not l.startswith("#") and not re.match(r"^\w+=", l):
                    crons.append(f"{path}: {l}")
        except OSError:
            pass
    cur = {"users": users, "admins": admins, "units": units, "crons": crons}
    base = ctx.baseline.get("accounts")
    labels = {"users": ("Login account added", "high"), "admins": ("New admin (sudo) member", "high"),
              "units": ("New service enabled at boot", "medium"), "crons": ("New scheduled job", "medium")}
    if base is None:
        findings.append(F("info", "Accounts baseline recorded",
                          f"{len(users)} login users, {len(admins)} admins, {len(units)} services, {len(crons)} cron lines."))
    else:
        for k, (title, sev) in labels.items():
            for item in sorted(set(cur[k]) - set(base.get(k, []))):
                findings.append(F(sev, title, item[:240], "Confirm you made this change; if not, investigate now."))
    ctx.new_baseline["accounts"] = cur
    return findings, {"login users": len(users), "admins": len(admins), "services": len(units), "cron lines": len(crons)}


def t_updates(ctx):
    findings = []
    if shutil.which("apt-get"):
        stamp = "/var/lib/apt/periodic/update-success-stamp"
        ref = stamp if os.path.exists(stamp) else "/var/cache/apt/pkgcache.bin"
        if os.path.exists(ref):
            age_d = (time.time() - os.path.getmtime(ref)) / 86400
            if age_d > 7:
                findings.append(F("medium", f"Package lists are {age_d:.0f} days old",
                                  "Update counts below may be missing recent fixes.", "Refresh the package lists.",
                                  "sudo apt-get update"))
        rc, out = run(["apt-get", "-s", "-o", "Debug::NoLocking=1", "upgrade"], timeout=180)
        if rc is None:
            raise Skip(out)
        inst = [l for l in out.splitlines() if l.startswith("Inst ")]
        sec = [l for l in inst if "-security" in l or "security." in l]
        if sec:
            names = ", ".join(l.split()[1] for l in sec[:8]) + ("..." if len(sec) > 8 else "")
            findings.append(F("high" if len(sec) >= 5 else "medium", f"{len(sec)} security updates waiting", names,
                              "Install security updates.", "sudo apt-get update && sudo apt-get upgrade -y"))
        other = len(inst) - len(sec)
        if other > 20:
            findings.append(F("low", f"{other} other updates waiting", "Not security-tagged, but worth applying.",
                              "Upgrade when convenient.", "sudo apt-get upgrade"))
        metrics = {"security updates": len(sec), "other updates": other}
    elif shutil.which("dnf"):
        rc, out = run(["dnf", "-q", "updateinfo", "list", "--security"], timeout=180)
        n = len([l for l in out.splitlines() if l.strip()]) if rc == 0 else 0
        if n:
            findings.append(F("medium", f"{n} security advisories", "", "Install security updates.", "sudo dnf upgrade --security"))
        metrics = {"security advisories": n}
    else:
        raise Skip("no supported package manager")
    if os.path.exists("/var/run/reboot-required"):
        findings.append(F("medium", "Reboot needed", "A kernel or core library update isn't active until reboot.",
                          "Reboot at a quiet time.", "sudo reboot"))
    metrics["kernel"] = platform.release()
    return findings, metrics


def npm_cache_dir(state_dir=None):
    """A writable npm cache: <state>/npm-cache, or a temp folder. Under systemd /root (and so ~/.npm) is read-only."""
    for base in (state_dir or STATE_DIR, tempfile.gettempdir()):
        d = os.path.join(base, "npm-cache" if base != tempfile.gettempdir() else "security-audit-npm-cache")
        try:
            os.makedirs(d, mode=0o700, exist_ok=True)
            probe = tempfile.NamedTemporaryFile(dir=d)
            probe.close()
            return d
        except OSError:
            continue
    return None


def npm_audit_cmd(project, cache):
    cmd = ["npm", "audit", "--json", "--omit=dev", "--prefix", project]
    return cmd + ["--cache", cache] if cache else cmd


def npm_env(cache):
    """Keep npm's cache and logs out of $HOME and skip its update check (one fewer request, not one more)."""
    env = {"npm_config_update_notifier": "false", "npm_config_fund": "false"}
    if cache:
        env.update(npm_config_cache=cache, npm_config_logs_dir=os.path.join(cache, "_logs"))
    return env


def t_deps(ctx):
    if IS_ROOT:
        raise Skip("Dependency audit must run separately as an unprivileged user; the root scanner does not invoke package managers")
    dirs = [os.path.expanduser(d) for d in ctx.cfg["app_dirs"]]
    projects = [d for d in dirs if os.path.exists(os.path.join(d, "package-lock.json"))]
    if not dirs:
        raise Skip("no app_dirs configured")
    if not projects:
        raise Skip("no package-lock.json in app_dirs")
    if not shutil.which("npm"):
        raise Skip("npm not installed")
    findings, totals = [], {"critical": 0, "high": 0, "moderate": 0, "low": 0}
    cache = npm_cache_dir()
    for d in projects:
        rc, out = run(npm_audit_cmd(d, cache), timeout=120, env=npm_env(cache))
        try:
            data = json.loads(out[out.index("{"):])
        except ValueError:
            findings.append(F("low", f"Couldn't audit {os.path.basename(d)}", out[:200]))
            continue
        v = data.get("metadata", {}).get("vulnerabilities", {})
        for k in totals:
            totals[k] += int(v.get(k, 0))
        for name, info in list(data.get("vulnerabilities", {}).items())[:40]:
            sev = {"critical": "critical", "high": "high", "moderate": "medium"}.get(info.get("severity"), "low")
            via = info.get("via", [])
            title = next((x.get("title") for x in via if isinstance(x, dict) and x.get("title")), "known flaw")
            findings.append(F(sev, f"{name}: {title}", f"In {os.path.basename(d)}; range {info.get('range', '?')}.",
                              "Update the dependency (test before deploying).", f"cd {d} && npm audit fix"))
    return findings, {"projects": len(projects), **{f"{k} flaws": v for k, v in totals.items()}}


SECRET_PATTERNS = [
    ("critical", "nsec", "Nostr private key (nsec)", re.compile(r"\bnsec1[02-9ac-hj-np-z]{58}\b")),
    ("critical", "cashu", "Cashu token", re.compile(r"\bcashu[AB][A-Za-z0-9_\-+/=]{40,}")),
    ("high", "pem", "Private key block", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----")),
    ("high", "nwc", "Lightning connection secret", re.compile(r"\b(?:nostr\+walletconnect|lndconnect)://[^\s'\"`<>]{20,}")),
    ("high", "aws", "AWS access key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    # A quoted literal only: `token = user.token` or `token: entry.id` is code, not a secret.
    ("medium", "generic", "API key or token in config", re.compile(
        r"(?i)\b(?:api[_-]?key|secret|token|password|passwd)\b['\"]?\s*[:=]\s*(['\"])([A-Za-z0-9_\-\.]{24,})\1")),
]

# Test vectors, fixtures and examples ship with libraries and with the app itself. Their keys are public.
_TEST_DIRS = re.compile(r"/(?:test|tests|testdata|__tests__|fixtures|e2e|examples|widget-book)/")
_TEST_FILE = re.compile(r"(?:_test\.go|\.(?:test|spec)\.[A-Za-z0-9]+|^fixtures?\.[A-Za-z0-9]+)$")
# A release checkout such as /home/deployer/src/market-8b9d6d64/
_RELEASE = re.compile(r"^(.*?/)([A-Za-z0-9_.-]+?)-((?=[0-9a-f]*[0-9])[0-9a-f]{7,40})(?=/)")
_TEST_HOST = re.compile(r"^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|::1|\[::1\]|testnut\..*|.*\.(?:example|test|invalid|localhost|local)"
                        r"|(?:.*\.)?example\.(?:com|org|net))$")


def is_test_path(p):
    base = os.path.basename(p)
    return bool(_TEST_DIRS.search(p) or _TEST_FILE.search(base) or "snakeoil" in base.lower())


def is_placeholder_hex(h):
    """True for 'aaaa…', '0000…', 'abab…', '0123456789abcdef' repeated and other filler."""
    h = h.lower()
    if len(set(h)) <= 4:
        return True
    return any(len(h) % k == 0 and h == h[:k] * (len(h) // k) for k in range(1, 17))


def _bech32_polymod(values):
    gen = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    chk = 1
    for v in values:
        top = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            chk ^= gen[i] if (top >> i) & 1 else 0
    return chk


def bech32_decode(s):
    """Return (hrp, 8-bit data bytes) for a valid bech32 string, or None. Checksum is verified."""
    s = s.strip()
    if s.lower() != s and s.upper() != s:
        return None
    s = s.lower()
    pos = s.rfind("1")
    if pos < 1 or pos + 7 > len(s):
        return None
    hrp, data = s[:pos], [_B32.find(c) for c in s[pos + 1:]]
    if any(v < 0 for v in data):
        return None
    if _bech32_polymod([ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp] + data) != 1:
        return None
    acc, bits, out = 0, 0, bytearray()
    for v in data[:-6]:
        acc = (acc << 5) | v
        bits += 5
        while bits >= 8:
            bits -= 8
            out.append((acc >> bits) & 0xFF)
    return hrp, bytes(out)


def cbor_decode(b):
    """A tiny CBOR decoder: unsigned/negative ints, bytes, text, arrays, maps, tags, true/false/null.
    Enough for a NUT-00 V4 (cashuB) token. Raises ValueError on anything else."""
    def item(i):
        if i >= len(b):
            raise ValueError("truncated")
        major, ai = b[i] >> 5, b[i] & 31
        i += 1
        if ai < 24:
            n = ai
        elif ai in (24, 25, 26, 27):
            size = 1 << (ai - 24)
            if i + size > len(b):
                raise ValueError("truncated")
            n = int.from_bytes(b[i:i + size], "big")
            i += size
        else:
            raise ValueError("indefinite or reserved length")
        if major == 0:
            return n, i
        if major == 1:
            return -1 - n, i
        if major in (2, 3):
            if i + n > len(b):
                raise ValueError("truncated")
            raw = b[i:i + n]
            return (bytes(raw) if major == 2 else raw.decode("utf-8")), i + n
        if major == 4:
            out = []
            for _ in range(n):
                v, i = item(i)
                out.append(v)
            return out, i
        if major == 5:
            out = {}
            for _ in range(n):
                k, i = item(i)
                v, i = item(i)
                out[k if not isinstance(k, (list, dict)) else str(k)] = v
            return out, i
        if major == 6:
            return item(i)
        if major == 7 and ai in (20, 21, 22):
            return {20: False, 21: True, 22: None}[ai], i
        raise ValueError("unsupported CBOR item")
    return item(0)[0]


def _b64url(s):
    s = s.replace("+", "-").replace("/", "_").rstrip("=")
    if len(s) % 4 == 1:
        s = s[:-1]
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def decode_cashu(token):
    """Read a cashuA (base64url JSON) or cashuB (base64url CBOR) token.
    Returns {"mint", "amount", "unit", "keysets"} or None if it doesn't decode."""
    try:
        raw = _b64url(token[6:])
        if token.startswith("cashuA"):
            d = json.loads(raw.decode("utf-8"))
            entries = d.get("token") or []
            mint = entries[0].get("mint", "") if entries else ""
            proofs = [p for e in entries for p in (e.get("proofs") or [])]
            amount = sum(int(p.get("amount", 0)) for p in proofs)
            keysets = {str(p.get("id", "")) for p in proofs}
            unit = d.get("unit") or "sat"
        else:
            d = cbor_decode(raw)
            mint = d.get("m", "")
            groups = d.get("t") or []
            amount = sum(int(p.get("a", 0)) for g in groups for p in (g.get("p") or []))
            keysets = {g.get("i").hex() if isinstance(g.get("i"), bytes) else str(g.get("i", "")) for g in groups}
            unit = d.get("u") or "sat"
    except Exception:  # noqa: BLE001
        return None
    if not isinstance(mint, str) or not mint:
        return None
    return {"mint": mint, "amount": amount, "unit": unit, "keysets": sorted(keysets)}


def cashu_is_test(info):
    host = (urlparse(info["mint"]).hostname or "").lower()
    zero_keyset = any(k and set(k.lower()) <= {"0"} for k in info["keysets"])
    return bool(_TEST_HOST.match(host)) or zero_keyset


def classify_secret(kind, m):
    """Decide what a pattern match is: ("real", extra_title) / ("test", "") / ("placeholder", "")."""
    text = m.group(0)
    if kind == "nsec":
        dec = bech32_decode(text)
        if not dec or dec[0] != "nsec" or len(dec[1]) != 32 or is_placeholder_hex(dec[1].hex()):
            return "placeholder", ""
        return "real", ""
    if kind == "cashu":
        info = decode_cashu(text)
        if not info:
            return "placeholder", ""
        if cashu_is_test(info):
            return "test", ""
        return "real", f" (may hold {info['amount']} {info['unit'] if info['unit'] != 'sat' else 'sats'} at {info['mint']})"
    if kind == "nwc":
        if text.startswith("nostr+walletconnect://"):
            s = re.search(r"[?&]secret=([0-9a-fA-F]{64})(?![0-9a-fA-F])", text)
            return ("real", "") if s and not is_placeholder_hex(s.group(1)) else ("placeholder", "")
        mac = re.search(r"[?&]macaroon=([A-Za-z0-9_\-]{40,})", text)
        return ("real", "") if mac else ("placeholder", "")
    if kind == "aws":
        return ("placeholder", "") if text.endswith("EXAMPLE") else ("real", "")
    if kind == "generic":
        v = m.group(2)
        if re.search(r"(?i)example|changeme|placeholder|dummy|xxxx|your[_-]|redacted", v) or len(set(v.lower())) <= 4:
            return "placeholder", ""
        return "real", ""
    return "real", ""


def _release_split(p):
    """('/home/deployer/src/market', 'scripts/x.ts', '/home/deployer/src/market-8b9d6d64') or None."""
    m = _RELEASE.match(p)
    if not m:
        return None
    root = m.group(1) + m.group(2) + "-" + m.group(3)
    return m.group(1) + m.group(2), p[len(root) + 1:], root


def _mtime(p):
    try:
        return os.stat(p).st_mtime
    except OSError:
        return 0


def t_secrets(ctx):
    roots = ctx.cfg["scan_paths"] or ctx.cfg["app_dirs"]
    if not roots:
        raise Skip("no scan_paths or app_dirs configured")
    skip = ctx.cfg.get("secret_skip")
    skip = DEFAULT_CONFIG["secret_skip"] if skip is None else skip
    pruned, raw, tests = [], [], []
    scanned = placeholders = 0
    releases = {}  # "/home/deployer/src/market" -> {release roots}
    for p in walk_files(roots, skip_paths=skip, pruned=pruned):
        if p.endswith((".png", ".jpg", ".jpeg", ".gif", ".webp", ".woff", ".woff2", ".zip", ".gz", ".mp4", ".pdf")):
            continue
        if "/.ssh/" in p:
            continue
        rel = _release_split(p)
        if rel:
            releases.setdefault(rel[0], set()).add(rel[2])
        try:
            with open(p, "r", errors="ignore") as fh:
                text = fh.read()
        except OSError:
            continue
        scanned += 1
        test_file = is_test_path(p)
        for sev, kind, label, rx in SECRET_PATTERNS:
            hit = None
            for i, m in enumerate(rx.finditer(text)):
                if i >= 50:
                    break
                verdict, extra = classify_secret(kind, m)
                if verdict == "placeholder":
                    placeholders += 1
                    continue
                hit = (verdict, extra, m)
                break
            if not hit:
                continue
            verdict, extra, m = hit
            if test_file or verdict == "test":
                tests.append(p)
                break
            line = text.count("\n", 0, m.start()) + 1
            shown = (m.group(0)[:6] if kind == "cashu" else m.group(0)[:10]) + "…" + "•" * 6
            title = (label + extra) if kind == "cashu" else f"{label} in plain text"
            note = ""
            try:
                if sev != "critical" and os.stat(p).st_mode & stat.S_IROTH:
                    note = " Any user on this machine can read this file."
            except OSError:
                pass
            raw.append(dict(sev=sev, title=title, path=p, line=line, shown=shown, note=note, rel=rel))
            break
        if len(raw) > 60:
            break

    # One finding per relative path across release checkouts: report the newest copy.
    def newest(roots_):
        return max(roots_, key=_mtime)
    groups = {}
    for h in raw:
        key = (h["rel"][0], h["rel"][1], h["title"]) if h["rel"] else (h["path"], "", h["title"])
        groups.setdefault(key, []).append(h)
    findings, test_keys = [], 0
    for hs in groups.values():
        h = max(hs, key=lambda x: _mtime(x["rel"][2])) if hs[0]["rel"] else hs[0]
        older = len(hs) - 1
        also = f" Also in {older} older {'copy' if older == 1 else 'copies'}." if older else ""
        findings.append(F(h["sev"], h["title"], f"{h['path']}:{h['line']}  ({h['shown']}){also}{h['note']}",
                          "Move it into a signer, keyring or a 600-permission secrets file, then rotate it if it was ever shared.",
                          f"chmod 600 '{h['path']}'"))

    if tests:
        seen, shown_paths = {}, []
        for p in tests:
            rel = _release_split(p)
            key = (rel[0], rel[1]) if rel else (p, "")
            seen[key] = seen.get(key, 0) + 1
        for (a, b), n in seen.items():
            name = (a + "-*/" + b) if b else a
            shown_paths.append(name + (f" (×{n})" if n > 1 else ""))
        more = f", and {len(shown_paths) - 10} more" if len(shown_paths) > 10 else ""
        n = test_keys = len(seen)
        findings.append(F("info", f"{n} test {'key' if n == 1 else 'keys'} in example/test files (not secrets)",
                          ", ".join(shown_paths[:10]) + more,
                          "Nothing to do: these are public test vectors and placeholders from libraries and the app's own tests."))

    apps = [os.path.realpath(os.path.expanduser(d)) for d in ctx.cfg.get("app_dirs") or []]
    old = []
    for base, rs in releases.items():
        if len(rs) < 2:
            continue
        current = [r for r in rs if any(a == os.path.realpath(r) or a.startswith(os.path.realpath(r) + "/") for a in apps)]
        keep = current[0] if current else newest(rs)
        old += sorted(r for r in rs if r != keep)
    if old:
        listed = " ".join(f"'{r}'" for r in old[:10])
        findings.append(F("low", f"{len(old)} old release {'folder' if len(old) == 1 else 'folders'} kept on disk",
                          ", ".join(old[:10]) + (" …" if len(old) > 10 else ""),
                          "Old checkouts keep old code and any secrets they held. Remove the ones you no longer need; "
                          "keep the one the app runs from and one for rollback.",
                          f"du -sh {listed}"))

    return findings, {"files scanned": scanned, "secrets found": len(groups), "test keys (not secrets)": test_keys,
                      "placeholders ignored": placeholders, "dependency folders skipped": len(pruned)}


def t_keyperms(ctx):
    findings, checked = [], 0
    targets = []
    for h in ["/root"] + [os.path.join("/home", d) for d in (os.listdir("/home") if os.path.isdir("/home") else [])] + [os.path.expanduser("~")]:
        sd = os.path.join(h, ".ssh")
        if os.path.isdir(sd) and os.access(sd, os.R_OK):
            targets.append((sd, 0o700, True))
            for f in os.listdir(sd):
                fp = os.path.join(sd, f)
                if f.startswith("id_") and not f.endswith(".pub"):
                    targets.append((fp, 0o600, False))
                if f == "authorized_keys":
                    targets.append((fp, 0o600, False))
    for kf in ctx.cfg["key_files"]:
        targets.append((os.path.expanduser(kf), 0o600, False))
    seen = set()
    for path, want, is_dir in targets:
        if path in seen or not os.path.exists(path):
            continue
        seen.add(path)
        checked += 1
        mode = stat.S_IMODE(os.stat(path).st_mode)
        if mode & 0o077 and mode & ~want:
            sev = "high" if mode & 0o004 else "medium"
            findings.append(F(sev, f"{os.path.basename(path)} is readable by others",
                              f"{path} has mode {oct(mode)[2:]}, expected {oct(want)[2:]}.",
                              "Tighten the permissions.", f"chmod {oct(want)[2:]} '{path}'"))
    if not checked:
        raise Skip("no key files found to check")
    return findings, {"key files checked": checked}


def t_integrity(ctx):
    dirs = [os.path.expanduser(d) for d in ctx.cfg["app_dirs"] if os.path.isdir(os.path.expanduser(d))]
    if not dirs:
        raise Skip("no app_dirs configured")
    cur = {}
    for p in walk_files(dirs, max_files=60000, max_size=64 * 1024 * 1024):
        try:
            cur[p] = sha256_file(p)
        except OSError:
            pass
    base = ctx.baseline.get("integrity")
    findings = []
    ctx.new_baseline["integrity"] = cur
    if base is None:
        return [F("info", "File fingerprints recorded", f"{len(cur)} files remembered; changes show up next run.")], {"files": len(cur)}
    changed = sorted(p for p in cur if p in base and base[p] != cur[p])
    added = sorted(set(cur) - set(base))
    removed = sorted(set(base) - set(cur))
    total = len(changed) + len(added) + len(removed)
    if total:
        sample = ", ".join(os.path.relpath(p, os.path.commonpath(dirs)) for p in (changed + added)[:6])
        sev = "medium" if total < 200 else "low"
        findings.append(F(sev, f"{total} app files changed since the last accepted baseline",
                          f"{len(changed)} modified, {len(added)} added, {len(removed)} removed. e.g. {sample}",
                          "If you deployed this week, that's expected: accept the new baseline. If not, compare with your release.",
                          "sudo python3 security_audit.py --accept"))
    return findings, {"files": len(cur), "modified": len(changed), "added": len(added), "removed": len(removed)}


def t_nostr(ctx):
    pk = npub_to_hex(ctx.cfg["nostr_pubkey"])
    if not pk:
        if not ctx.cfg["nostr_relays"]:
            raise Skip("no nostr_pubkey or relays configured")
        findings, reached = [], 0
        for r in ctx.cfg["nostr_relays"]:
            try:
                ws_query(r, [{"kinds": [1], "limit": 1}])
                reached += 1
            except Exception as e:  # noqa: BLE001
                findings.append(F("low", f"Couldn't reach {r}", str(e)[:120], "Check the relay or remove it from your list."))
        if not reached:
            findings.append(F("medium", "No Nostr relay answered", "Every configured relay failed.", "Check outbound network access."))
        return findings, {"relays reached": f"{reached}/{len(ctx.cfg['nostr_relays'])}", "identity": "not configured"}
    kinds = ctx.cfg["nostr_kinds"]
    latest, reached, findings = {}, 0, []
    for r in ctx.cfg["nostr_relays"]:
        try:
            evs = ws_query(r, [{"authors": [pk], "kinds": kinds, "limit": 10}])
            reached += 1
        except Exception as e:  # noqa: BLE001
            findings.append(F("low", f"Couldn't reach {r}", str(e)[:120], "Check the relay or remove it from your list."))
            continue
        for e in evs:
            k = e.get("kind")
            if k in kinds and (k not in latest or e.get("created_at", 0) > latest[k]["created_at"]):
                latest[k] = {"id": e.get("id"), "created_at": e.get("created_at", 0)}
    if not reached:
        raise Skip("no relays reachable")
    base = ctx.baseline.get("nostr", {})
    names = {0: "Profile (kind 0)", 10002: "Relay list (kind 10002)", 10050: "DM relays (kind 10050)", 3: "Follows (kind 3)"}
    for k, ev in latest.items():
        b = base.get(str(k))
        if b and b["id"] != ev["id"] and ev["created_at"] > b["created_at"]:
            when = dt.datetime.fromtimestamp(ev["created_at"], dt.timezone.utc).strftime("%d %b %Y %H:%M UTC")
            findings.append(F("medium", f"{names.get(k, f'kind {k}')} changed", f"New version published {when}.",
                              "If you didn't make this change, your key may be in someone else's hands: rotate it and warn your contacts."))
    for k in kinds:
        if k not in latest and str(k) in base:
            findings.append(F("low", f"{names.get(k, f'kind {k}')} missing from relays", "It was there last time.",
                              "Republish it from your client."))
    ctx.new_baseline["nostr"] = {str(k): v for k, v in latest.items()}
    if not base:
        findings.append(F("info", "Nostr baseline recorded", f"{len(latest)} identity events remembered."))
    return findings, {"relays reached": f"{reached}/{len(ctx.cfg['nostr_relays'])}", "identity events": len(latest)}


def t_tls(ctx):
    if not ctx.cfg["domains"]:
        raise Skip("no domains configured")
    findings, mins, intercepted = [], [], []
    for d in ctx.cfg["domains"]:
        try:
            c = ssl.create_default_context()
            with socket.create_connection((d, 443), timeout=8) as s, c.wrap_socket(s, server_hostname=d) as ss:
                cert, ver = ss.getpeercert(), ss.version()
            exp = dt.datetime.strptime(cert["notAfter"], "%b %d %H:%M:%S %Y %Z")
            start = dt.datetime.strptime(cert["notBefore"], "%b %d %H:%M:%S %Y %Z")
            if exp - start < dt.timedelta(days=2):
                # A certificate minted for this connection: a proxy on this network is intercepting TLS.
                issuer = dict(x[0] for x in cert.get("issuer", ()) if x).get("commonName", "unknown")
                intercepted.append(f"{d} (issuer {issuer})")
                continue
            days = (exp - dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)).days
            mins.append(days)
            if days < 7:
                findings.append(F("critical", f"{d} certificate expires in {days} days", "", "Renew now.", "sudo certbot renew"))
            elif days < 21:
                findings.append(F("medium", f"{d} certificate expires in {days} days", "Auto-renew may be failing.",
                                  "Check renewal.", "sudo certbot renew --dry-run"))
            if ver in ("TLSv1", "TLSv1.1"):
                findings.append(F("high", f"{d} uses old {ver}", "", "Allow only TLS 1.2 and 1.3."))
        except ssl.SSLCertVerificationError as e:
            findings.append(F("critical", f"{d} certificate isn't trusted", str(e)[:160], "Fix the certificate chain."))
        except Exception as e:  # noqa: BLE001
            findings.append(F("medium", f"{d} unreachable on 443", str(e)[:160], "Check the service and DNS."))
    if intercepted and not mins and not findings:
        raise Skip("TLS is intercepted on this network; run from another network or the server")
    for x in intercepted:
        findings.append(F("info", f"TLS intercepted for {x}", "A proxy on this network re-signs HTTPS, so this domain wasn't checked."))
    return findings, {"domains": len(ctx.cfg["domains"]), "soonest expiry (days)": min(mins) if mins else "n/a"}


TRACKERS = ("googleapis", "gstatic", "google-analytics", "googletagmanager", "doubleclick", "facebook.net",
            "hotjar", "segment.", "mixpanel", "cloudflareinsights", "fonts.google")


def _get(url, timeout=8, accept=None):
    headers = {"User-Agent": "security-audit"}
    if accept:
        headers["Accept"] = accept
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r:
            return r.status, dict(r.headers), r.read(400_000).decode("utf-8", "ignore")
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers or {}), ""


def t_web(ctx):
    if not ctx.cfg["domains"]:
        raise Skip("no domains configured")
    findings, probes, relays = [], 0, 0
    for d in ctx.cfg["domains"]:
        base = f"https://{d}"
        for path, looks in ((".env", r"^[A-Z_]+=", ), (".git/HEAD", r"^ref: "), (".git/config", r"\[core\]"),
                            ("backup.zip", None), ("db.sqlite", None)):
            probes += 1
            try:
                code, hdrs, body = _get(f"{base}/{path}")
            except Exception:  # noqa: BLE001
                continue
            ctype = hdrs.get("Content-Type", "")
            if code == 200 and ((looks and re.search(looks, body, re.M)) or (not looks and "html" not in ctype)):
                findings.append(F("critical", f"{d}/{path} is publicly readable", "Anyone can download it.",
                                  "Block dotfiles and backups in your web server, then rotate anything it contained."))
        try:
            code, hdrs, body = _get(base)
            probes += 1
        except Exception as e:  # noqa: BLE001
            findings.append(F("medium", f"{d} home page didn't load", str(e)[:120]))
            continue
        relay = is_relay_host(d)
        relays += relay
        findings += header_findings(d, hdrs, relay)
        hosts = set(re.findall(r"""(?:src|href)=["']https?://([^/"':]+)""", body))
        third = sorted(x for x in hosts if not (x == d or x.endswith("." + d)))
        bad = [x for x in third if any(t in x for t in TRACKERS)]
        for x in bad:
            findings.append(F("high", f"{d} loads {x}", "A tracker or third-party font/script host sees every visitor.",
                              "Self-host the asset or remove it."))
        if third and not bad:
            findings.append(F("low", f"{d} loads from {len(third)} other hosts", ", ".join(third[:6]),
                              "Self-host where practical."))
    return findings, {"domains": len(ctx.cfg["domains"]), "probes": probes, "relay-only hosts": relays}


def is_relay_host(domain, get=None):
    """True for a host that only serves a Nostr relay: named relay.* or answering NIP-11 on its root."""
    if domain.lower().startswith("relay."):
        return True
    try:
        code, hdrs, body = (get or _get)(f"https://{domain}", accept="application/nostr+json")
    except Exception:  # noqa: BLE001
        return False
    ctype = {k.lower(): v for k, v in hdrs.items()}.get("content-type", "")
    if code != 200 or "html" in ctype:
        return False
    try:
        info = json.loads(body)
    except ValueError:
        return False
    return isinstance(info, dict) and any(k in info for k in ("supported_nips", "software", "limitation"))


# (header, severity, why, needed on a relay-only host)
WEB_HEADERS = (("content-security-policy", "medium", "limits what scripts can run", False),
               ("strict-transport-security", "medium", "forces HTTPS", True),
               ("x-content-type-options", "low", "stops type sniffing", True),
               ("referrer-policy", "low", "keeps URLs private", False))


def header_findings(domain, headers, relay=False):
    """Missing security headers. A report-only CSP is partial (low); relay-only hosts serve no HTML app,
    so they don't need CSP or referrer-policy."""
    h = {k.lower(): v for k, v in headers.items()}
    out = []
    for name, sev, why, on_relay in WEB_HEADERS:
        if name in h or (relay and not on_relay):
            continue
        if name == "content-security-policy" and "content-security-policy-report-only" in h:
            out.append(F("low", f"{domain}: content-security-policy header is in report-only mode",
                         "The policy is only reported, not enforced, so it doesn't block anything yet.",
                         "Once the reports show nothing legitimate is blocked, switch the header to "
                         "Content-Security-Policy so it is enforced."))
            continue
        out.append(F(sev, f"{domain}: no {name} header", f"This header {why}.", "Add it in your reverse proxy."))
    return out


def t_backups(ctx):
    dirs = [os.path.expanduser(d) for d in ctx.cfg["backup_dirs"]]
    if not dirs:
        raise Skip("Backup locations are not configured; freshness and recovery are not verified")
    findings, newest, count, enc = [], 0, 0, 0
    for d in dirs:
        if not os.path.isdir(d):
            findings.append(F("high", f"Backup folder missing: {d}", "", "Check the backup job and mount."))
            continue
        if os.path.exists(os.path.join(d, "config")) and os.path.isdir(os.path.join(d, "snapshots")):
            enc += 1  # restic repo
        for p in walk_files([d], max_files=200000, max_size=1 << 62, skip_dirs=()):
            count += 1
            newest = max(newest, os.path.getmtime(p))
            if p.endswith((".gpg", ".age", ".enc", ".asc")):
                enc += 1
    if count == 0:
        findings.append(F("high", "No backup files found", "", "Run your backup job and check it writes here."))
        return findings, {"files": 0, "restore verification": "not verified"}
    age_h = (time.time() - newest) / 3600
    lim = ctx.cfg["backup_max_age_hours"]
    if age_h > lim * 3:
        findings.append(F("high", f"Newest backup is {age_h / 24:.1f} days old", f"Expected within {lim} hours.",
                          "Your backup job has probably stopped. Check its logs."))
    elif age_h > lim:
        findings.append(F("medium", f"Newest backup is {age_h:.0f} hours old", f"Expected within {lim} hours."))
    if not enc:
        findings.append(F("medium", "Backups don't look encrypted", "No .age/.gpg files or restic repo found.",
                          "Encrypt backups (age or restic) so a stolen copy is useless."))
    return findings, {"files": count, "newest (hours)": round(age_h, 1),
                      "restore verification": "not verified (requires a witnessed restore)"}


def listening_ports(ss_listen_out):
    """Local TCP ports this host listens on, from `ss -H -tln`."""
    ports = set()
    for l in ss_listen_out.splitlines():
        parts = l.split()
        if len(parts) >= 4:
            port = parts[3].rpartition(":")[2]
            if port.isdigit():
                ports.add(int(port))
    return ports


def outbound_connections(ss_est_out, listen_ports):
    """{"ip:port": process} for established connections this host opened to a public address.
    A connection whose local port is one we listen on is inbound (a visitor on :443, an SSH login on :22)."""
    dests = {}
    for l in ss_est_out.splitlines():
        parts = l.split()
        if len(parts) < 4:
            continue
        local_port = parts[2].rpartition(":")[2]
        if local_port.isdigit() and int(local_port) in listen_ports:
            continue
        ip, _, port = parts[3].rpartition(":")
        ip = ip.strip("[]").split("%")[0]
        try:
            a = ipaddress.ip_address(ip)
            if getattr(a, "ipv4_mapped", None):
                a = a.ipv4_mapped
                ip = str(a)
            if a.is_private or a.is_loopback or a.is_link_local:
                continue
        except ValueError:
            continue
        proc = re.search(r'users:\(\("([^"]+)"', l)
        dests[f"{ip}:{port}"] = proc.group(1) if proc else "?"
    return dests


def t_egress(ctx):
    rc, out = run(["ss", "-H", "-tnp", "state", "established"])
    if rc is None:
        raise Skip(out)
    lrc, lout = run(["ss", "-H", "-tln"])
    listen = listening_ports(lout) if lrc == 0 else set()
    allow_ips = set()
    for h in ctx.cfg["egress_allow_hosts"]:
        try:
            for ai in socket.getaddrinfo(h, None):
                allow_ips.add(ai[4][0])
        except OSError:
            pass
    findings = []
    dests = outbound_connections(out, listen)
    base = set(ctx.baseline.get("egress", []))
    unknown = {k: v for k, v in dests.items() if k.rpartition(":")[0] not in allow_ips}
    new = {k: v for k, v in unknown.items() if k not in base}
    if base or ctx.baseline:
        for k, v in sorted(new.items())[:20]:
            findings.append(F("low", f"New outbound connection to {k}", f"Process: {v}.",
                              "If you don't recognise it, look it up and add trusted hosts to egress_allow_hosts."))
    ctx.new_baseline["egress"] = sorted(base | set(unknown))
    return findings, {"external connections": len(dests), "listening ports skipped": len(listen),
                      "not on allowlist": len(unknown), "new this run": len(new)}


def t_disk(ctx):
    findings = []
    for mount in ("/", "/var", "/home"):
        if not os.path.ismount(mount) and mount != "/":
            continue
        u = shutil.disk_usage(mount)
        pct = u.used / u.total * 100
        if pct > 95:
            findings.append(F("high", f"{mount} is {pct:.0f}% full", "Logs and databases may stop writing.", "Free space now.",
                              "sudo journalctl --vacuum-size=200M"))
        elif pct > ctx.cfg["disk_warn_percent"]:
            findings.append(F("medium", f"{mount} is {pct:.0f}% full", "", "Free space soon.", "sudo du -xh / | sort -h | tail -20"))
    u = shutil.disk_usage("/")
    return findings, {"root used": f"{u.used / u.total * 100:.0f}%", "free": f"{u.free / 1e9:.1f} GB"}


# --------------------------------------------------------------------------- persistence (hidden footholds)

_TMP_DIRS = ("/tmp/", "/var/tmp/", "/dev/shm/")
_SH = r"(?:sudo\s+(?:-\S+\s+)*)?(?:/usr)?(?:/bin/)?(?:ba|da|z|k|a)?sh\b"
# curl or wget piped into a shell, or a shell running what they download
_PIPE_SH = re.compile(r"\b(?:curl|wget|fetch)\b[^|;&\n]*\|\s*" + _SH
                      + r"|\b(?:ba|da|z)?sh\s+-c\s+[\"']?\$\(\s*(?:curl|wget)\b"
                      + r"|\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b")
_B64_SH = re.compile(r"\bbase64\s+(?:-\w*d\w*|--decode)\b[^|;&\n]*\|\s*" + _SH)
_LD_PRELOAD = re.compile(r"\bLD_PRELOAD\b")
# Hidden folders that toolchains install into; an ExecStart there is normal (e.g. ~/.bun/bin/bun).
_TOOL_DIRS = {".bun", ".nvm", ".local", ".cargo", ".deno", ".volta", ".npm-global", ".pyenv", ".rbenv",
              ".asdf", ".rustup", ".sdkman", ".nix-profile", ".linuxbrew", ".go"}
_WRAPPERS = {"sudo", "nohup", "env", "exec", "nice", "ionice", "setsid", "timeout", "/usr/bin/env", "command", "stdbuf"}
_INTERPRETERS = re.compile(r"(?:^|/)(?:ba|da|z|k)?sh$|(?:^|/)(?:python[0-9.]*|perl|ruby|node|bun|deno|php)$")
_KEY_TYPES = re.compile(r"^(?:ssh-(?:rsa|dss|ed25519)|ecdsa-sha2-nistp\d+|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com"
                        r"|ssh-(?:rsa|ed25519)-cert-v01@openssh\.com)$")
_WEB_ROOTS = ("/var/www", "/srv/www", "/srv/http", "/usr/share/nginx/html")
_WEB_SCRIPTS = (".php", ".phtml", ".phar", ".php5", ".php7", ".jsp", ".jspx")
_PAM_DIRS = ("/lib/x86_64-linux-gnu/security", "/usr/lib/x86_64-linux-gnu/security", "/lib/aarch64-linux-gnu/security",
             "/usr/lib/aarch64-linux-gnu/security", "/lib/security", "/usr/lib/security", "/lib64/security", "/usr/lib64/security")


def mask_line(line, limit=120):
    """One matching line, safe to show: secrets masked, then cut to `limit` characters."""
    s = " ".join(str(line).split())
    s = re.sub(r"(://[^/\s:@]+:)[^@\s]+@", r"\1••••••@", s)
    s = re.sub(r"\b(nsec1|cashu[AB])[0-9A-Za-z_\-+/=]{6,}", r"\1…••••••", s)
    s = re.sub(r"(?i)\b((?:[\w-]*(?:token|secret|passw(?:or)?d|api[_-]?key|auth))\s*[=:]\s*['\"]?)[^\s'\"&;|]+", r"\1••••••", s)
    s = re.sub(r"(?i)(authorization:\s*(?:bearer|basic)\s+)\S+", r"\1••••••", s)
    s = re.sub(r"[A-Za-z0-9+/_\-]{32,}={0,2}", lambda m: m.group(0)[:6] + "…••••••", s)
    return s if len(s) <= limit else s[:limit - 1] + "…"


def _runs_from_tmp(cmd):
    """True when a command line starts a program that lives in /tmp, /var/tmp or /dev/shm."""
    if re.search(r"\bcd\s+/(?:tmp|var/tmp|dev/shm)\b[^;&|]*[;&|]+\s*\./", cmd):
        return True
    for seg in re.split(r"[;&|`]|\$\(|\bthen\b|\bdo\b", cmd):
        words = seg.split()
        while words and (words[0] in _WRAPPERS or re.match(r"^\w+=", words[0]) or words[0].startswith("-")
                         or (words[0].isdigit())):
            words.pop(0)
        if not words:
            continue
        exe = words[0].strip("'\"")
        if exe.startswith(_TMP_DIRS):
            return True
        if _INTERPRETERS.search(exe):
            arg = next((w.strip("'\"") for w in words[1:] if not w.startswith("-")), "")
            if arg.startswith(_TMP_DIRS):
                return True
    return False


def _cron_command(path, line):
    """The command part of a crontab line (system crontabs have a user field), or the line for scripts."""
    if "/cron." in path and not path.endswith("/cron.d") and "/cron.d/" not in path:
        return line  # a script in /etc/cron.daily and friends: every line is a command
    parts = line.split()
    if not parts:
        return ""
    system = path.endswith("/etc/crontab") or "/cron.d/" in path
    if parts[0].startswith("@"):
        return " ".join(parts[2 if system else 1:])
    return " ".join(parts[6 if system else 5:])


def ssh_fingerprint(blob_b64):
    """OpenSSH-style SHA256 fingerprint of a public key blob, or '' if it doesn't decode."""
    try:
        raw = base64.b64decode(blob_b64, validate=True)
    except (ValueError, TypeError):
        return ""
    return "SHA256:" + base64.b64encode(hashlib.sha256(raw).digest()).decode().rstrip("=")


def parse_authorized_key(line):
    """(options, key type, base64 blob, comment) for one authorized_keys line, or None."""
    line = line.strip()
    if not line or line.startswith("#"):
        return None
    opts = ""
    first = line.split(None, 1)[0]
    if not _KEY_TYPES.match(first):
        q, i = False, 0
        while i < len(line):
            c = line[i]
            if c == "\\" and q:
                i += 2
                continue
            if c == '"':
                q = not q
            elif c in " \t" and not q:
                break
            i += 1
        opts, line = line[:i], line[i:].strip()
    parts = line.split(None, 2)
    if len(parts) < 2 or not _KEY_TYPES.match(parts[0]):
        return None
    return opts, parts[0], parts[1], parts[2] if len(parts) > 2 else ""


def _opt_value(opts, name):
    m = re.search(r'(?:^|,)\s*' + name + r'="((?:[^"\\]|\\.)*)"', opts)
    return m.group(1) if m else None


def dpkg_owner(path):
    """True if a dpkg package owns path, False if none does, None if dpkg isn't available."""
    if not shutil.which("dpkg"):
        return None
    cands = {path, os.path.realpath(path)}
    for c in list(cands):
        cands.add(c[4:] if c.startswith("/usr/") else "/usr" + c)
    for c in sorted(cands):
        rc, _ = run(["dpkg", "-S", c], timeout=20)
        if rc == 0:
            return True
    return False


def scan_persistence(root="/", baseline=None, new_baseline=None, is_root=None, pkg_owner=dpkg_owner):
    """Look for the places attackers hide a way back in. Read-only. `root` lets tests point it at a temp folder.
    Returns (findings, metrics). Paths in findings are shown as they are on the machine (without `root`)."""
    baseline = baseline or {}
    new_baseline = new_baseline if new_baseline is not None else {}
    is_root = IS_ROOT if is_root is None else is_root
    R = lambda p: os.path.join(root, p.lstrip("/"))  # noqa: E731
    findings, unreadable, m = [], [], dict.fromkeys(
        ("files read", "cron files", "systemd units", "authorised keys", "rc files", "PAM modules",
         "web script files", "login-shell accounts"), 0)

    def lines(p):
        """Lines of a file (p is a machine path), or None. Unreadable files are noted, not fatal."""
        try:
            with open(R(p), "r", errors="replace") as fh:
                out = fh.read(2 * 1024 * 1024).splitlines()
            m["files read"] += 1
            return out
        except PermissionError:
            unreadable.append(p)
        except OSError:
            pass
        return None

    def listdir(p):
        try:
            return sorted(os.listdir(R(p)))
        except PermissionError:
            unreadable.append(p)
        except OSError:
            pass
        return []

    def isdir(p):
        return os.path.isdir(R(p))

    homes = ["/root"] + [os.path.join("/home", d) for d in listdir("/home") if isdir(os.path.join("/home", d))]

    # 1. /etc/ld.so.preload: every program on the machine loads these libraries first.
    pre = lines("/etc/ld.so.preload")
    libs = [l.strip() for l in (pre or []) if l.strip() and not l.strip().startswith("#")]
    if libs:
        findings.append(F("high", "/etc/ld.so.preload loads a library into every program",
                          "Preloaded: " + ", ".join(mask_line(x, 80) for x in libs[:3]) + (" …" if len(libs) > 3 else ""),
                          "Almost no server needs this file. Check which package owns each library; if none does, "
                          "treat the machine as compromised and rebuild it.",
                          "cat /etc/ld.so.preload; dpkg -S " + " ".join(libs[:3]),
                          attack=["T1574.006"], d3fend=["D3-SFA"]))

    # 2. cron jobs that run from a temp folder or pipe a download into a shell
    cron_files = ["/etc/crontab"]
    for d in ("/etc/cron.d", "/etc/cron.hourly", "/etc/cron.daily", "/etc/cron.weekly", "/etc/cron.monthly",
              "/var/spool/cron", "/var/spool/cron/crontabs"):
        for f in listdir(d):
            p = os.path.join(d, f)
            if os.path.isfile(R(p)) and not f.startswith(".placeholder"):
                cron_files.append(p)
    for p in cron_files:
        ls = lines(p)
        if ls is None:
            continue
        m["cron files"] += 1
        for i, l in enumerate(ls, 1):
            s = l.strip()
            if not s or s.startswith("#") or re.match(r"^[A-Za-z_]+=", s):
                continue
            cmd = _cron_command(p, s)
            why = ("pipes a download into a shell" if _PIPE_SH.search(cmd) or _B64_SH.search(cmd)
                   else "runs a program from a temp folder" if _runs_from_tmp(cmd) else "")
            if why:
                findings.append(F("high", f"Scheduled job {why}", f"{p}:{i}  {mask_line(s)}",
                                  "Temp folders are writable by every user, and a download piped into a shell runs whatever the "
                                  "server sends. If you didn't add this job, remove it and look for how it got there.",
                                  f"sudo grep -n . '{p}'", attack=["T1053.003"], d3fend=["D3-SJA"]))

    # 3. systemd units and timers
    unit_files = []
    for base in ["/etc/systemd/system"] + [os.path.join(h, ".config/systemd/user") for h in homes]:
        if not isdir(base):
            continue
        for dirpath, dirnames, filenames in os.walk(R(base)):
            dirnames[:] = [d for d in dirnames if not d.endswith((".wants", ".requires"))]
            for fn in filenames:
                full = os.path.join(dirpath, fn)
                mp = "/" + os.path.relpath(full, root) if root != "/" else full
                if os.path.islink(full):
                    tgt = os.readlink(full)
                    if tgt == "/dev/null" or tgt.startswith(("/lib/", "/usr/lib/")):
                        continue  # a mask, or a link to a packaged unit
                if fn.endswith((".service", ".timer")) or (fn.endswith(".conf") and dirpath.endswith(".d")):
                    unit_files.append(mp)
    timers = {}
    exec_hits = []
    for p in unit_files:
        ls = lines(p)
        if ls is None:
            continue
        m["systemd units"] += 1
        name = os.path.basename(os.path.dirname(p))[:-2] if p.endswith(".conf") else os.path.basename(p)
        if name.endswith(".timer"):
            unit = next((l.split("=", 1)[1].strip() for l in ls if l.strip().startswith("Unit=")), name[:-6] + ".service")
            timers[unit] = name
            continue
        for i, l in enumerate(ls, 1):
            s = l.strip()
            mm = re.match(r"^Exec(?:Start|StartPre|StartPost|Stop|StopPost|Reload|Condition)\s*=\s*(.*)$", s)
            if not mm or not mm.group(1).strip():
                continue
            val = mm.group(1).strip().lstrip("-@:+!")
            words = val.split()
            exe = words[0].strip("'\"") if words else ""
            targets = [exe]
            if _INTERPRETERS.search(exe) or exe in _WRAPPERS:
                targets += [w.strip("'\"") for w in words[1:3] if w.startswith(("/", "'/", '"/'))]
            hidden = [t for t in targets if t.startswith("/") and any(
                c.startswith(".") and c not in (".", "..") and c not in _TOOL_DIRS for c in t.split("/"))]
            if _PIPE_SH.search(val) or _B64_SH.search(val):
                exec_hits.append(("high", name, p, i, s, "pipes a download into a shell"))
            elif any(t.startswith(_TMP_DIRS) for t in targets):
                exec_hits.append(("high", name, p, i, s, "runs a program from a temp folder"))
            elif hidden:
                exec_hits.append(("medium", name, p, i, s, "runs a program from a hidden folder"))
    for sev_, name, p, i, s, why in exec_hits:
        timer = timers.get(name)
        findings.append(F(sev_, f"Service {name} {why}",
                          f"{p}:{i}  {mask_line(s)}" + (f"  Started on a schedule by {timer}." if timer else ""),
                          "A boot or user service that starts from a temp or hidden folder, or from a download, is a classic "
                          "way back in. If you don't recognise it, stop and disable it, then find out who created it.",
                          f"systemctl cat {name}; systemctl status {name}",
                          attack=["T1543.002"] + (["T1053.006"] if timer else []), d3fend=["D3-SICA", "D3-SDM"]))

    # 4. authorized_keys: list fingerprints, flag forced commands and source limits, spot changes
    key_hashes = {}
    for h in homes:
        for fn in ("authorized_keys", "authorized_keys2"):
            p = os.path.join(h, ".ssh", fn)
            if not os.path.lexists(R(p)):
                if h == "/root" and isdir(h) and not os.access(R(h), os.X_OK):
                    if "/root/.ssh" not in unreadable:
                        unreadable.append("/root/.ssh")
                continue
            try:
                with open(R(p), "rb") as fh:
                    raw = fh.read(1024 * 1024)
                m["files read"] += 1
            except PermissionError:
                unreadable.append(p)
                continue
            except OSError:
                continue
            key_hashes[p] = hashlib.sha256(raw).hexdigest()
            prints = []
            for i, l in enumerate(raw.decode("utf-8", "replace").splitlines(), 1):
                k = parse_authorized_key(l)
                if not k:
                    continue
                opts, ktype, blob, comment = k
                fp = ssh_fingerprint(blob) or "unreadable key"
                prints.append(f"{fp} ({ktype.replace('ssh-', '')}{', ' + mask_line(comment, 40) if comment else ''})")
                forced = _opt_value(opts, "command")
                if forced is not None:
                    findings.append(F("medium", f"SSH key in {p} runs a forced command",
                                      f"{p}:{i}  {fp}  command=\"{mask_line(forced, 80)}\"",
                                      "A forced command runs every time this key logs in. Backup and deploy keys use this; "
                                      "an attacker can too. If you don't know why it's there, remove the key.",
                                      f"sudo ssh-keygen -lf '{p}'", attack=["T1098.004"], d3fend=["D3-LAM"]))
                src = _opt_value(opts, "from")
                if src is not None:
                    findings.append(F("info", f"SSH key in {p} is limited to some addresses",
                                      f"{p}:{i}  {fp}  from=\"{mask_line(src, 80)}\"",
                                      "A from= limit is a good thing, as long as the addresses are yours. Check them.",
                                      attack=["T1098.004"]))
            m["authorised keys"] += len(prints)
            findings.append(F("info", f"{len(prints)} SSH {'key' if len(prints) == 1 else 'keys'} can log in as "
                                      f"{'root' if h == '/root' else os.path.basename(h)}",
                              f"{p}: " + ("; ".join(prints[:8]) + (f"; and {len(prints) - 8} more" if len(prints) > 8 else "")
                                          if prints else "no keys"),
                              "Compare each fingerprint with `ssh-keygen -lf` on your own public keys.",
                              f"sudo ssh-keygen -lf '{p}'", attack=["T1098.004"]))
    base = baseline.get("persistence") or {}
    if "authorized_keys" in base:
        old = base["authorized_keys"]
        for p in sorted(set(key_hashes) | set(old)):
            if p in unreadable:
                continue
            if p not in old:
                what = "appeared"
            elif p not in key_hashes:
                what = "was removed"
            elif old[p] != key_hashes[p]:
                what = "changed"
            else:
                continue
            findings.append(F("medium" if p in key_hashes else "low", f"{p} {what} since the last accepted baseline",
                              "The list of keys that can log in is different from the one you accepted.",
                              "If you or your team changed it, accept the new baseline. If not, check each key now.",
                              f"sudo ssh-keygen -lf '{p}'", attack=["T1098.004"], d3fend=["D3-LAM"]))

    # 5. shell startup files
    rc_files = ["/etc/profile", "/etc/bash.bashrc", "/etc/zsh/zshrc"] + [
        os.path.join("/etc/profile.d", f) for f in listdir("/etc/profile.d")]
    for h in homes:
        rc_files += [os.path.join(h, f) for f in (".bashrc", ".profile", ".bash_profile", ".bash_login", ".zshrc")]
    for p in rc_files:
        if not os.path.isfile(R(p)):
            continue
        ls = lines(p)
        if ls is None:
            continue
        m["rc files"] += 1
        for i, l in enumerate(ls, 1):
            s = l.strip()
            if not s or s.startswith("#"):
                continue
            why = ("pipes a download into a shell" if _PIPE_SH.search(s) else
                   "decodes base64 into a shell" if _B64_SH.search(s) else
                   "sets LD_PRELOAD" if _LD_PRELOAD.search(s) else "")
            if why:
                findings.append(F("high", f"Shell startup file {why}", f"{p}:{i}  {mask_line(s)}",
                                  "This runs every time someone logs in or opens a shell. If you didn't add it, remove the line "
                                  "(back up the file first) and look for what it downloaded or loaded.",
                                  f"sudo grep -n . '{p}'", attack=["T1546.004"], d3fend=["D3-USICA"]))

    # 6. PAM: pam_exec and modules no package owns
    pam_seen, pkg_checked = {}, None
    for f in listdir("/etc/pam.d"):
        p = os.path.join("/etc/pam.d", f)
        if f.endswith(".so"):
            findings.append(F("high", f"Library file inside /etc/pam.d: {f}", f"{p} is a shared library, not a PAM config.",
                              "Nothing should keep libraries here. Find out what put it there; don't delete it until you have.",
                              f"ls -la /etc/pam.d; file '{p}'", attack=["T1556.003"], d3fend=["D3-SFA"]))
            continue
        ls = lines(p) if os.path.isfile(R(p)) else None
        for i, l in enumerate(ls or [], 1):
            mm = re.match(r"^\s*-?(auth|account|password|session)\s+(\[[^\]]*\]|\S+)\s+(\S+)(.*)$", l)
            if not mm:
                continue
            mod, args = mm.group(3), mm.group(4)
            name = os.path.basename(mod)
            if name == "pam_exec.so":
                bad = _runs_from_tmp(args) or _PIPE_SH.search(args) or re.search(r"/\.[^/\s]+/", args)
                findings.append(F("high" if bad else "medium", f"PAM runs a program at login ({f})",
                                  f"{p}:{i}  {mask_line(l)}",
                                  "pam_exec runs a program for every login or sudo, and it can read the password. "
                                  "If you didn't set this up, remove the line (keep a root shell open while you test).",
                                  f"sudo grep -n pam_exec /etc/pam.d/*", attack=["T1556.003"], d3fend=["D3-SFA"]))
            if mod.startswith("/"):
                path = mod
            else:
                path = next((os.path.join(d, mod) for d in _PAM_DIRS if os.path.isfile(R(os.path.join(d, mod)))), "")
            if path and path not in pam_seen:
                pam_seen[path] = (p, i)
    m["PAM modules"] = len(pam_seen)
    if pkg_owner is not None:
        for path, (p, i) in sorted(pam_seen.items()):
            owned = pkg_owner(path if root == "/" else R(path))
            if owned is None:
                pkg_checked = False
                break
            pkg_checked = True
            if owned is False:
                findings.append(F("high", f"PAM module {os.path.basename(path)} isn't from any package",
                                  f"{path}, used in {p}:{i}. No installed package owns this file.",
                                  "A PAM module sees every password typed at login. If you didn't build or install it yourself, "
                                  "treat the server as compromised.",
                                  f"dpkg -S '{path}'; ls -la '{path}'", attack=["T1556.003"], d3fend=["D3-SFA"]))
    m["PAM package check"] = "done" if pkg_checked else ("no dpkg" if pam_seen else "nothing to check")

    # 7. accounts: a second UID 0, and login-shell accounts that weren't there before
    shells = [l.strip() for l in (lines("/etc/shells") or []) if l.strip().startswith("/")]
    logins = []
    for l in lines("/etc/passwd") or []:
        p_ = l.strip().split(":")
        if len(p_) < 7 or not p_[2].lstrip("-").isdigit():
            continue
        name, uid, sh = p_[0], int(p_[2]), p_[6]
        if uid == 0 and name != "root":
            findings.append(F("critical", f"Second root account: {name}", f"{name} has UID 0, the same power as root.",
                              "Lock it now (sudo usermod -L), then find out who created it. Don't delete it until you know.",
                              f"grep '^{name}:' /etc/passwd; sudo lastlog -u {name}",
                              attack=["T1136.001", "T1078.003"], d3fend=["D3-LAM"]))
        is_login = (sh in shells) if shells else not sh.endswith(("nologin", "false", "sync", "halt", "shutdown"))
        if is_login and sh:
            logins.append(f"{name}:{uid}")
    m["login-shell accounts"] = len(logins)
    if "login_users" in base:
        for item in sorted(set(logins) - set(base["login_users"])):
            name, uid = item.split(":")
            findings.append(F("high", f"New login-shell account: {name}",
                              f"UID {uid}{' (a system account given a shell)' if 0 < int(uid) < 1000 else ''}. "
                              "It wasn't there at the last accepted baseline.",
                              "If you didn't create it, lock it and investigate. If you did, accept the baseline.",
                              f"grep '^{name}:' /etc/passwd", attack=["T1136.001"], d3fend=["D3-LAM"]))

    # 8. server-side scripts in web roots (web shells)
    for wr in _WEB_ROOTS:
        if not isdir(wr):
            continue
        hits, exe = [], 0
        for fp in walk_files([R(wr)], max_files=50000, max_size=1 << 62):
            if fp.lower().endswith(_WEB_SCRIPTS):
                mp = "/" + os.path.relpath(fp, root) if root != "/" else fp
                hits.append(mp)
                try:
                    exe += bool(os.stat(fp).st_mode & 0o111)
                except OSError:
                    pass
        m["web script files"] += len(hits)
        if hits:
            findings.append(F("high" if exe else "medium",
                              f"{len(hits)} server-side script {'file' if len(hits) == 1 else 'files'} in {wr}",
                              ", ".join(hits[:5]) + (f", and {len(hits) - 5} more" if len(hits) > 5 else "")
                              + (f". {exe} of them executable." if exe else ""),
                              "A Plebeian shop serves no PHP or JSP. A script file you didn't deploy is often a web shell. "
                              "Compare these with what you installed and remove the rest.",
                              f"sudo find {wr} -type f \\( -name '*.php' -o -name '*.jsp' \\) -ls",
                              attack=["T1505.003"], d3fend=["D3-FA"]))

    # 9. log tampering
    auth = next((p for p in ("/var/log/auth.log", "/var/log/secure") if os.path.lexists(R(p))), None)
    if auth is None:
        if any(os.path.exists(R(p)) for p in ("/etc/rsyslog.conf", "/etc/syslog-ng/syslog-ng.conf")):
            findings.append(F("medium", "The login log is missing", "syslog is installed but /var/log/auth.log doesn't exist.",
                              "Check rsyslog is running. A deleted login log can hide a break-in.",
                              "systemctl status rsyslog; ls -la /var/log", attack=["T1070", "T1070.002"], d3fend=["D3-SFA"], owasp=["A09:2025"]))
    else:
        try:
            if os.stat(R(auth)).st_size == 0:
                findings.append(F("medium", f"{auth} is empty", "A server that takes SSH logins writes here all day.",
                                  "Right after log rotation an empty file is normal. If it stays empty, logging stopped or was wiped.",
                                  f"ls -la {auth}*; journalctl -u ssh -n 20", attack=["T1070", "T1070.002"], d3fend=["D3-SFA"],
                                  owasp=["A09:2025"]))
        except OSError:
            pass
    if os.path.lexists(R("/var/log/wtmp")):
        try:
            if os.stat(R("/var/log/wtmp")).st_size == 0:
                findings.append(F("medium", "The login history (wtmp) is empty", "/var/log/wtmp has zero bytes.",
                                  "An empty wtmp hides who logged in. Check whether it was just rotated.",
                                  "ls -la /var/log/wtmp*; last -n 5", attack=["T1070", "T1070.002"], d3fend=["D3-SFA"], owasp=["A09:2025"]))
        except OSError:
            pass
    elif isdir("/var/log") and not isdir("/var/lib/wtmpdb"):
        findings.append(F("medium", "The login history (wtmp) is missing", "/var/log/wtmp doesn't exist.",
                          "Without it, `last` can't show who logged in. Recreate it and find out why it went.",
                          "sudo touch /var/log/wtmp && sudo chmod 664 /var/log/wtmp", attack=["T1070", "T1070.002"],
                          d3fend=["D3-SFA"], owasp=["A09:2025"]))
    for h in homes:
        for fn in (".bash_history", ".zsh_history"):
            p = os.path.join(h, fn)
            try:
                if os.path.islink(R(p)) and os.readlink(R(p)) in ("/dev/null", "../../dev/null"):
                    findings.append(F("high", f"Shell history for {os.path.basename(h)} goes to /dev/null",
                                      f"{p} is a link to /dev/null, so commands typed as this user leave no trace.",
                                      "Attackers do this to hide what they ran. If you didn't, remove the link and look at "
                                      "what else changed on this account.", f"ls -la '{p}'",
                                      attack=["T1070", "T1070.003"], d3fend=["D3-SFA"]))
            except OSError:
                pass

    if unreadable or not is_root:
        shown = sorted(set(unreadable))
        findings.append(F("info", "Ran without root: some places weren't checked" if not is_root
                          else f"{len(shown)} places couldn't be read",
                          (f"{len(shown)} files or folders couldn't be read" + (": " + ", ".join(shown[:6]) + (" …" if len(shown) > 6 else "")
                                                                                if shown else "") + ".") if shown
                          else "Other users' files, root's keys and cron spools need root.",
                          "Run the audit as root for full coverage.",
                          "sudo python3 security_audit.py --only persistence"))
    m["unreadable"] = len(set(unreadable))
    new_baseline["persistence"] = {"authorized_keys": {k: v for k, v in key_hashes.items()},
                                   "login_users": sorted(logins)}
    if "authorized_keys" not in base:
        findings.append(F("info", "Footholds baseline recorded",
                          f"{len(key_hashes)} authorized_keys files and {len(logins)} login-shell accounts remembered; "
                          "changes show up next run."))
    return findings, m


def t_persistence(ctx):
    return scan_persistence("/", ctx.baseline, ctx.new_baseline)



# id, function, name, category, type, intensity(1-5), weight, expected score, expected seconds, purpose
TESTS = [
    ("ports", t_ports, "Open ports", "Network", "Live scan", 2, 3, 95, 0.5,
     "Finds every service listening on a public interface and checks it against your approved list."),
    ("firewall", t_firewall, "Firewall", "Network", "Configuration check", 1, 3, 100, 0.4,
     "Evaluates host inbound filtering for unapproved TCP and UDP ports; records incomplete coverage."),
    ("egress", t_egress, "Outbound traffic", "Network", "Diff against baseline", 2, 2, 90, 0.6,
     "Lists where this machine is talking to and flags destinations it hasn't used before."),
    ("ssh", t_ssh, "SSH hardening", "Host", "Configuration check", 2, 3, 95, 0.6,
     "Checks SSH defaults and sampled conditional policies, and looks for new authorized keys."),
    ("accounts", t_accounts, "Accounts and startup", "Host", "Diff against baseline", 3, 2, 95, 0.8,
     "Spots new users, new admins, new boot services and new scheduled jobs since the last accepted run."),
    ("persistence", t_persistence, "Hidden footholds", "Host", "Content scan", 4, 3, 95, 1.0,
     "Looks where attackers hide a way back in: preload libraries, cron, systemd, SSH keys, shell startup files, PAM, web shells and wiped logs."),
    ("updates", t_updates, "Security updates", "Software", "Package audit", 3, 3, 90, 6.0,
     "Counts waiting security patches and whether a reboot is needed to activate them."),
    ("deps", t_deps, "App dependencies", "Software", "Dependency audit", 4, 2, 85, 10.0,
     "Checks npm packages against known advisories when run separately without root."),
    ("integrity", t_integrity, "App file integrity", "Software", "Diff against baseline", 4, 2, 90, 8.0,
     "Fingerprints every app file so any edit made outside a deploy stands out."),
    ("secrets", t_secrets, "Secrets in plain text", "Keys & money", "Content scan", 5, 3, 95, 12.0,
     "Searches files for nsecs, Cashu tokens, wallet connection strings, private keys and API keys."),
    ("keyperms", t_keyperms, "Key file permissions", "Keys & money", "Configuration check", 1, 2, 100, 0.2,
     "Makes sure private keys and key folders can only be read by their owner."),
    ("nostr", t_nostr, "Nostr identity watch", "Nostr", "Network probe", 2, 2, 95, 4.0,
     "Fetches your profile and relay lists from relays and flags changes you might not have made."),
    ("tls", t_tls, "TLS certificates", "Web", "Network probe", 2, 2, 95, 1.0,
     "Checks each domain's certificate is trusted, modern and not close to expiry."),
    ("web", t_web, "Web exposure", "Web", "Network probe", 3, 2, 90, 2.5,
     "Probes for leaked .env, .git and backups, missing security headers, trackers and third-party fonts."),
    ("backups", t_backups, "Backups", "Resilience", "Freshness check", 2, 2, 95, 0.4,
     "Checks backup freshness and signs of encryption; does not verify a restore."),
    ("disk", t_disk, "Disk space", "Resilience", "Configuration check", 1, 1, 95, 0.1,
     "Warns before a full disk stops logs, databases and relays from writing."),
]


# The tests the outside-in run (--outside DOMAIN) keeps: they only need the site's public address.
OUTSIDE_TESTS = ("tls", "web", "nostr")

# What kind of check each test is, for the Security page's list (1.4.1). The test's type decides, then its area,
# then an entry for that one test, so a new test gets a kind without anything else to edit.
#   exposure    a live probe of what an attacker can see or reach
#   config      a review of settings
#   integrity   a comparison with the accepted baseline or with what was published before
#   security    a search for known flaws, missing patches or hidden footholds
#   privacy     what leaves the machine, and to whom
#   resilience  whether you can recover and keep running
KINDS = ("exposure", "config", "integrity", "security", "privacy", "resilience")
KIND_BY_TYPE = {"Live scan": "exposure", "Network probe": "exposure", "Configuration check": "config",
                "Diff against baseline": "integrity", "Content scan": "security", "Package audit": "security",
                "Dependency audit": "security", "Freshness check": "resilience"}
KIND_BY_CATEGORY = {"Resilience": "resilience"}
KIND_BY_TEST = {"egress": "privacy", "nostr": "integrity"}

# ATT&CK techniques a test sets inline on its findings rather than through TAGS (IDs only, as above).
ATTACK_INLINE = {
    "persistence": ["T1574.006", "T1053.003", "T1543.002", "T1053.006", "T1098.004", "T1546.004", "T1556.003",
                    "T1136.001", "T1078.003", "T1505.003", "T1070", "T1070.002", "T1070.003"],
}


def test_kind(test_id, category, typ):
    """The test's kind (one of KINDS)."""
    return KIND_BY_TEST.get(test_id) or KIND_BY_CATEGORY.get(category) or KIND_BY_TYPE.get(typ, "security")


def test_attack(test_id):
    """Every ATT&CK technique (Txxxx, not mitigations) a test's findings can carry, in first-seen order."""
    ids = [a for tid, _rx, attack, _d, _o in TAGS if tid == test_id for a in attack] + ATTACK_INLINE.get(test_id, [])
    return list(dict.fromkeys(a for a in ids if a.startswith("T")))


def catalog():
    """Every test with what the Security page shows before any run: written to checks.json (--catalog)."""
    return {"version": VERSION, "checks": [
        {"id": tid, "name": name, "area": cat, "type": typ, "intensity": inten, "kind": test_kind(tid, cat, typ),
         "outside": tid in OUTSIDE_TESTS, "purpose": purpose, "attack": test_attack(tid)}
        for tid, _fn, name, cat, typ, inten, _w, _es, _ed, purpose in TESTS]}


# --------------------------------------------------------------------------- scoring

def grade(score):
    if score is None:
        return "Skipped", "skip"
    if score >= 90:
        return "Excellent", "excellent"
    if score >= 75:
        return "Good", "good"
    if score >= 60:
        return "Fair", "fair"
    if score >= 40:
        return "Poor", "poor"
    return "Bad", "bad"


def score_findings(findings):
    return max(0, 100 - sum(SEV_PENALTY[f["severity"]] for f in findings))


def status_for(score, findings):
    sevs = {f["severity"] for f in findings}
    if "critical" in sevs or score < 60:
        return "fail"
    if sevs & {"high", "medium"} or score < 85:
        return "warn"
    return "pass"


class Ctx:
    def __init__(self, cfg, baseline):
        self.cfg, self.baseline, self.new_baseline = cfg, baseline, dict(baseline)


def selected_tests(only=None):
    return [t for t in TESTS if not only or t[0] in only]


def run_audit(cfg, only=None, quiet=False, progress=None):
    """Run the selected tests. `progress(done, test_id, name)` is called before each one."""
    baseline = load_json(os.path.join(STATE_DIR, "baseline.json"), {})
    ctx = Ctx(cfg, baseline)
    results = []
    for tid, fn, name, cat, typ, inten, weight, exp_score, exp_s, purpose in selected_tests(only):
        if progress:
            progress(len(results), tid, name)
        if not quiet:
            print(f"  · {name:<26}", end="", flush=True)
        t0 = time.perf_counter()
        try:
            findings, metrics = fn(ctx)
            skipped = None
        except Skip as e:
            findings, metrics, skipped = e.findings, e.metrics, str(e)
        except Exception as e:  # noqa: BLE001
            if tid in ("firewall", "ssh"):
                findings, metrics, skipped = [], {}, f"Could not verify {name}: {type(e).__name__}."
            else:
                findings, metrics, skipped = [F("low", "Test crashed", f"{type(e).__name__}: {e}")], {}, None
        dur = time.perf_counter() - t0
        findings.sort(key=lambda f: SEV_ORDER.index(f["severity"]))
        for f in findings:
            tag(f, tid)
            if f["severity"] != "info":
                enrich(f, tid, cfg.get("instance_name"), f"python3 security_audit.py --only {tid}")
                tag_facts(f)
        sc = None if skipped else score_findings(findings)
        st = "skip" if skipped else status_for(sc, findings)
        results.append(dict(id=tid, name=name, category=cat, type=typ, intensity=inten, weight=weight,
                            kind=test_kind(tid, cat, typ), attack=test_attack(tid),
                            expected_score=cfg["expected_scores"].get(tid, exp_score), expected_duration=exp_s,
                            purpose=purpose, duration=round(dur, 3), score=sc, status=st, skip_reason=skipped,
                            findings=findings, metrics=metrics))
        if not quiet:
            print(f"{st.upper():<5} {'' if sc is None else sc:>4}  {dur:6.2f}s")
    return results, ctx


def summarise(results, history):
    scored = [r for r in results if r["score"] is not None]
    wsum = sum(r["weight"] for r in scored) or 1
    overall = round(sum(r["score"] * r["weight"] for r in scored) / wsum) if scored else 0
    crit = any(f["severity"] == "critical" for r in results for f in r["findings"])
    capped = crit and overall > 59
    if capped:
        overall = 59
    expected = round(sum(r["expected_score"] * r["weight"] for r in scored) / wsum) if scored else 0
    prev = history[-1] if history else None
    past = [h["overall"] for h in history[-8:]]
    for r in results:
        hs = [h["tests"][r["id"]] for h in history[-8:] if r["id"] in h.get("tests", {}) and h["tests"][r["id"]].get("score") is not None]
        r["average"] = round(statistics.mean(x["score"] for x in hs), 1) if hs else None
        r["previous"] = hs[-1]["score"] if hs else None
        durs = [x["duration"] for x in hs]
        if len(durs) >= 3:
            r["expected_duration"] = round(statistics.median(durs), 2)
        r["grade"], r["tone"] = grade(r["score"])
        if r["score"] is None:
            r["vs_expected"] = r["vs_average"] = "n/a"
        else:
            d = r["score"] - r["expected_score"]
            r["vs_expected"] = "Above expected" if d >= 5 or (r["score"] == 100 and d >= 0) else ("As expected" if d >= -5 else "Below expected")
            if r["average"] is None:
                r["vs_average"] = "First run"
            else:
                a = r["score"] - r["average"]
                r["vs_average"] = "Above average" if a >= 3 else ("Below average" if a <= -3 else "Average")
        ratio = r["duration"] / max(r["expected_duration"], 0.05)
        r["speed"] = "Faster than expected" if ratio < 0.8 else ("Normal speed" if ratio <= 1.25 else "Slower than expected")
    cats = {}
    for c in CATEGORIES:
        xs = [r["score"] for r in scored if r["category"] == c]
        cats[c] = round(statistics.mean(xs)) if xs else None
    counts = {s: sum(1 for r in results if r["status"] == s) for s in ("pass", "warn", "fail", "skip")}
    sev = {s: sum(1 for r in results for f in r["findings"] if f["severity"] == s) for s in SEV_ORDER}
    g, tone = grade(overall)
    return dict(overall=overall, expected=expected, grade=g, tone=tone, capped=capped,
                previous=prev["overall"] if prev else None, average=round(statistics.mean(past), 1) if past else None,
                trend=past + [overall], categories=cats,
                prev_categories=prev.get("categories") if prev else None, counts=counts, severities=sev,
                total_duration=round(sum(r["duration"] for r in results), 2))


# --------------------------------------------------------------------------- report: svg pieces

def esc(s):
    return html.escape(str(s), quote=True)


def ring(score, size, stroke, tone, big=True, label=None):
    r = (size - stroke) / 2
    c = 2 * 3.14159265 * r
    pct = 0 if score is None else score / 100
    txt = "—" if score is None else str(score)
    fs = size * (0.3 if big else 0.32)
    return (f'<svg class="ring tone-{tone}" width="{size}" height="{size}" viewBox="0 0 {size} {size}" role="img" '
            f'aria-label="Score {txt} out of 100">'
            f'<circle cx="{size / 2}" cy="{size / 2}" r="{r}" class="ring-track" stroke-width="{stroke}"/>'
            f'<circle cx="{size / 2}" cy="{size / 2}" r="{r}" class="ring-val" stroke-width="{stroke}" '
            f'stroke-dasharray="{c:.2f}" stroke-dashoffset="{c * (1 - pct):.2f}" style="--c:{c:.2f}" '
            f'transform="rotate(-90 {size / 2} {size / 2})"/>'
            f'<text x="50%" y="{50 if not label else 47}%" class="ring-num" font-size="{fs:.0f}" dominant-baseline="central" text-anchor="middle">{txt}</text>'
            + (f'<text x="50%" y="66%" class="ring-lbl" text-anchor="middle">{esc(label)}</text>' if label else "")
            + "</svg>")


def sparkline(vals, expected, w=320, h=88):
    if len(vals) < 2:
        return '<div class="muted small">Trend appears after the second run.</div>'
    pad, lo, hi = 8, 0, 100
    xs = [pad + i * (w - 2 * pad) / (len(vals) - 1) for i in range(len(vals))]
    y = lambda v: h - pad - (v - lo) / (hi - lo) * (h - 2 * pad)  # noqa: E731
    pts = " ".join(f"{x:.1f},{y(v):.1f}" for x, v in zip(xs, vals))
    area = f"{xs[0]:.1f},{h - pad} " + pts + f" {xs[-1]:.1f},{h - pad}"
    dots = "".join(f'<circle cx="{x:.1f}" cy="{y(v):.1f}" r="2.5" class="sp-dot"/>' for x, v in zip(xs[:-1], vals[:-1]))
    return (f'<svg class="spark" viewBox="0 0 {w} {h}" preserveAspectRatio="none" role="img" aria-label="Score trend">'
            f'<defs><linearGradient id="spg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".35"/>'
            f'<stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>'
            f'<line x1="{pad}" x2="{w - pad}" y1="{y(expected):.1f}" y2="{y(expected):.1f}" class="sp-exp"/>'
            f'<polygon points="{area}" fill="url(#spg)"/><polyline points="{pts}" class="sp-line"/>{dots}'
            f'<circle cx="{xs[-1]:.1f}" cy="{y(vals[-1]):.1f}" r="5" class="sp-last"/></svg>')


def radar(cur, prev, size=340):
    axes = [c for c in CATEGORIES if cur.get(c) is not None]
    if len(axes) < 3:
        return '<div class="muted small">Need three or more categories for the shape view.</div>'
    import math
    cx = cy = size / 2
    R = size / 2 - 58
    n = len(axes)
    ang = lambda i: -math.pi / 2 + 2 * math.pi * i / n  # noqa: E731
    pt = lambda i, v: (cx + R * v / 100 * math.cos(ang(i)), cy + R * v / 100 * math.sin(ang(i)))  # noqa: E731
    out = [f'<svg class="radar" viewBox="-40 -6 {size + 80} {size + 12}" role="img" aria-label="Category scores">']
    for lvl in (25, 50, 75, 100):
        ps = " ".join(f"{x:.1f},{y:.1f}" for x, y in (pt(i, lvl) for i in range(n)))
        out.append(f'<polygon points="{ps}" class="rd-grid"/>')
    for i in range(n):
        x, y = pt(i, 100)
        out.append(f'<line x1="{cx}" y1="{cy}" x2="{x:.1f}" y2="{y:.1f}" class="rd-axis"/>')
    if prev:
        ps = " ".join(f"{x:.1f},{y:.1f}" for x, y in (pt(i, prev.get(a) or 0) for i, a in enumerate(axes)))
        out.append(f'<polygon points="{ps}" class="rd-prev"/>')
    ps = " ".join(f"{x:.1f},{y:.1f}" for x, y in (pt(i, cur[a]) for i, a in enumerate(axes)))
    out.append(f'<polygon points="{ps}" class="rd-cur"/>')
    for i, a in enumerate(axes):
        x, y = pt(i, cur[a])
        out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="4" class="rd-pt tone-{grade(cur[a])[1]}"/>')
        lx, ly = pt(i, 128)
        anchor = "middle" if abs(lx - cx) < 12 else ("start" if lx > cx else "end")
        out.append(f'<text x="{lx:.1f}" y="{ly:.1f}" text-anchor="{anchor}" class="rd-lbl">{esc(a)}</text>'
                   f'<text x="{lx:.1f}" y="{ly + 15:.1f}" text-anchor="{anchor}" class="rd-val tone-{grade(cur[a])[1]}">{cur[a]}</text>')
    out.append("</svg>")
    return "".join(out)


# --------------------------------------------------------------------------- report: html

CSS = r"""
:root{
  --bg:#07090f;--bg2:#0b0f19;--surface:#111727;--surface2:#161e31;--line:#222c44;--line2:#2c3956;
  --text:#eef1f8;--muted:#98a3bd;--faint:#606b86;
  --excellent:#3ee6a1;--good:#6cb6ff;--fair:#ffc35c;--poor:#ff8f57;--bad:#ff5277;--skip:#6b7590;
  --accent:#b69cff;--accent2:#5ee7f5;
  --r:18px;--r-sm:10px;
  --font:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  --mono:ui-monospace,"SF Mono","Cascadia Code","JetBrains Mono",Menlo,Consolas,monospace;
  color-scheme:dark;
}
[data-theme=light]{
  --bg:#f4f5f9;--bg2:#eceef5;--surface:#ffffff;--surface2:#f7f8fc;--line:#e1e4ee;--line2:#d2d7e5;
  --text:#121626;--muted:#5a6380;--faint:#8b93ab;
  --excellent:#0e9f6e;--good:#2b7bd9;--fair:#c98a06;--poor:#d9622b;--bad:#d92c55;--skip:#8a92a8;
  --accent:#6d4ee6;--accent2:#0a9fb5;color-scheme:light;
}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--text);font-family:var(--font);font-size:15px;line-height:1.5;
  -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
body{background:
  radial-gradient(1100px 520px at 8% -8%,color-mix(in srgb,var(--accent) 22%,transparent),transparent 60%),
  radial-gradient(900px 480px at 100% 0%,color-mix(in srgb,var(--accent2) 14%,transparent),transparent 60%),
  var(--bg);background-repeat:no-repeat}
.tone-excellent{--t:var(--excellent)}.tone-good{--t:var(--good)}.tone-fair{--t:var(--fair)}
.tone-poor{--t:var(--poor)}.tone-bad{--t:var(--bad)}.tone-skip{--t:var(--skip)}
.wrap{max-width:1240px;margin:0 auto;padding:28px 28px 80px}
.muted{color:var(--muted)}.faint{color:var(--faint)}.small{font-size:13px}.mono{font-family:var(--mono)}
.num{font-variant-numeric:tabular-nums}
header.top{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:28px}
.brand{display:flex;align-items:baseline;gap:10px;font-weight:700;letter-spacing:-.01em;font-size:17px}
.brand b{background:linear-gradient(90deg,var(--accent),var(--accent2));-webkit-background-clip:text;background-clip:text;color:transparent}
.brand span{font-weight:500;color:var(--faint);font-size:13px}
.top-meta{display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
.chip{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;border:1px solid var(--line);
  background:color-mix(in srgb,var(--surface) 70%,transparent);font-size:12.5px;color:var(--muted);white-space:nowrap}
.chip .dot{width:7px;height:7px;border-radius:50%;background:var(--t,var(--muted));box-shadow:0 0 10px var(--t,transparent)}
button.chip{cursor:pointer;font:inherit;font-size:12.5px}
button.chip:hover{color:var(--text);border-color:var(--line2)}
.panel{background:linear-gradient(180deg,color-mix(in srgb,var(--surface) 92%,transparent),color-mix(in srgb,var(--surface) 80%,transparent));
  border:1px solid var(--line);border-radius:var(--r);box-shadow:0 1px 0 rgba(255,255,255,.03) inset,0 20px 50px -30px rgba(0,0,0,.6)}
[data-theme=light] .panel{box-shadow:0 1px 2px rgba(20,25,50,.04),0 12px 30px -18px rgba(20,25,50,.18)}
.hero{display:grid;grid-template-columns:auto 1fr;gap:40px;padding:36px 40px;align-items:center;position:relative;overflow:hidden}
.hero::after{content:"";position:absolute;inset:0;pointer-events:none;
  background-image:linear-gradient(var(--line) 1px,transparent 1px),linear-gradient(90deg,var(--line) 1px,transparent 1px);
  background-size:32px 32px;opacity:.25;mask-image:radial-gradient(600px 300px at 80% 0%,#000,transparent)}
.hero-ring{position:relative;display:grid;place-items:center}
.hero-ring .ring{filter:drop-shadow(0 0 28px color-mix(in srgb,var(--t) 45%,transparent))}
.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--faint);font-weight:600}
.headline{font-size:clamp(26px,3.4vw,40px);line-height:1.1;letter-spacing:-.025em;font-weight:750;margin:8px 0 10px;max-width:22ch}
.headline em{font-style:normal;color:var(--t)}
.sub{color:var(--muted);max-width:60ch;margin:0 0 22px}
.hero-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;position:relative;z-index:1}
.stat{padding:14px 16px;border-radius:var(--r-sm);background:color-mix(in srgb,var(--bg2) 70%,transparent);border:1px solid var(--line)}
.stat .v{font-size:24px;font-weight:700;letter-spacing:-.02em}
.stat .k{font-size:12px;color:var(--muted)}
.stat .v small{font-size:13px;font-weight:600;color:var(--muted);margin-left:4px}
.delta{font-weight:650;font-size:13px}.delta.up{color:var(--excellent)}.delta.down{color:var(--bad)}.delta.flat{color:var(--muted)}
.grid2{display:grid;grid-template-columns:1.15fr .85fr;gap:20px;margin-top:20px}
.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:20px;margin-top:20px}
.grid2>*,.grid3>*,.need>div,.cards>*,.hero>*{min-width:0}
.pad{padding:24px 26px}
h2{font-size:18px;letter-spacing:-.01em;margin:0 0 4px;font-weight:700}
.h-row{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;margin-bottom:16px;flex-wrap:wrap}
.spark{width:100%;height:96px;color:var(--t);display:block}
.sp-line{fill:none;stroke:var(--t);stroke-width:2.4;stroke-linejoin:round;stroke-linecap:round}
.sp-exp{stroke:var(--faint);stroke-dasharray:4 5;stroke-width:1.2}
.sp-dot{fill:var(--surface);stroke:var(--t);stroke-width:1.5}
.sp-last{fill:var(--t);stroke:var(--surface);stroke-width:3}
.ring-track{fill:none;stroke:color-mix(in srgb,var(--t) 14%,var(--line))}
.ring-val{fill:none;stroke:var(--t);stroke-linecap:round;animation:ringin 1.3s cubic-bezier(.2,.8,.2,1) both}
.ring-num{fill:var(--text);font-weight:750;letter-spacing:-.04em;font-family:var(--font)}
.ring-lbl{fill:var(--t);font-size:13px;font-weight:650;letter-spacing:.08em;text-transform:uppercase}
@keyframes ringin{from{stroke-dashoffset:var(--c)}}
.radar{width:100%;max-width:380px;display:block;margin:0 auto}
.rd-grid{fill:none;stroke:var(--line)}.rd-axis{stroke:var(--line)}
.rd-prev{fill:none;stroke:var(--faint);stroke-dasharray:4 4;stroke-width:1.4}
.rd-cur{fill:color-mix(in srgb,var(--accent) 22%,transparent);stroke:var(--accent);stroke-width:2;stroke-linejoin:round}
.rd-pt{fill:var(--t);stroke:var(--surface);stroke-width:2}
.rd-lbl{fill:var(--muted);font-size:12px;font-weight:600}.rd-val{fill:var(--t);font-size:12px;font-weight:700}
.legend{display:flex;gap:16px;flex-wrap:wrap;font-size:12.5px;color:var(--muted)}
.legend i{display:inline-block;width:18px;height:0;border-top:2px solid var(--accent);vertical-align:middle;margin-right:6px}
.legend i.dash{border-top:2px dashed var(--faint)}
.needs{display:flex;flex-direction:column;gap:10px}
.need{display:grid;grid-template-columns:auto 1fr auto;gap:14px;align-items:start;padding:14px 16px;border-radius:var(--r-sm);
  background:color-mix(in srgb,var(--bg2) 60%,transparent);border:1px solid var(--line);border-left:3px solid var(--s)}
.need h4{margin:0;font-size:14.5px;font-weight:650}
.need p{margin:3px 0 0;font-size:13px;color:var(--muted);word-break:break-word}
.need .fix{color:var(--text)}
.sev{--s:var(--muted);display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;
  letter-spacing:.06em;text-transform:uppercase;color:var(--s);background:color-mix(in srgb,var(--s) 14%,transparent);
  border:1px solid color-mix(in srgb,var(--s) 35%,transparent);white-space:nowrap}
.s-critical{--s:var(--bad)}.s-high{--s:var(--poor)}.s-medium{--s:var(--fair)}.s-low{--s:var(--good)}.s-info{--s:var(--skip)}
.cmd{display:flex;align-items:center;gap:8px;margin-top:8px;font-family:var(--mono);font-size:12.5px;padding:7px 10px;border-radius:8px;
  background:var(--bg);border:1px solid var(--line);color:var(--text);overflow:hidden;white-space:nowrap}
.cmd code{flex:1;min-width:0;overflow-x:auto}
.copy{font:inherit;font-family:var(--font);font-size:11.5px;color:var(--muted);background:var(--surface2);border:1px solid var(--line);
  border-radius:6px;padding:3px 8px;cursor:pointer}
.copy:hover{color:var(--text)}
.allclear{padding:22px;text-align:center;color:var(--muted);border:1px dashed var(--line2);border-radius:var(--r-sm)}
.bars{display:flex;flex-direction:column;gap:9px}
.bar-row{display:grid;grid-template-columns:170px 1fr 96px;gap:12px;align-items:center;font-size:13px}
.bar-row .nm{color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.track{position:relative;height:10px;border-radius:99px;background:color-mix(in srgb,var(--line) 70%,transparent)}
.fill{position:absolute;inset:0 auto 0 0;border-radius:99px;background:linear-gradient(90deg,color-mix(in srgb,var(--t) 55%,transparent),var(--t));
  box-shadow:0 0 14px -2px color-mix(in srgb,var(--t) 60%,transparent);animation:grow 1s cubic-bezier(.2,.8,.2,1) both;transform-origin:left}
.tick{position:absolute;top:-4px;bottom:-4px;width:2px;border-radius:2px;background:var(--text);opacity:.8}
.avg{position:absolute;top:50%;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;transform:rotate(45deg);background:var(--surface);border:2px solid var(--muted)}
@keyframes grow{from{transform:scaleX(0)}}
.bar-row .val{text-align:right;font-variant-numeric:tabular-nums}
.toolbar{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center;margin:34px 0 16px}
.seg{display:inline-flex;padding:4px;border-radius:12px;background:var(--surface);border:1px solid var(--line);gap:2px;flex-wrap:wrap}
.seg button{font:inherit;font-size:13px;border:0;background:transparent;color:var(--muted);padding:6px 12px;border-radius:9px;cursor:pointer}
.seg button[aria-pressed=true]{background:var(--surface2);color:var(--text);box-shadow:0 0 0 1px var(--line2)}
.seg button .n{margin-left:6px;color:var(--faint);font-variant-numeric:tabular-nums}
select{font:inherit;font-size:13px;color:var(--text);background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:7px 10px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(360px,100%),1fr));gap:16px}
.card{position:relative;padding:20px 22px 16px;overflow:hidden;transition:transform .2s ease,border-color .2s}
.card:hover{transform:translateY(-2px);border-color:var(--line2)}
.card::before{content:"";position:absolute;left:0;top:0;right:0;height:3px;background:linear-gradient(90deg,var(--t),transparent 80%)}
.card-top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px}
.tags{display:flex;gap:6px;flex-wrap:wrap}
.tag{font-size:11.5px;color:var(--muted);padding:3px 8px;border-radius:6px;background:var(--surface2);border:1px solid var(--line)}
.status{font-size:11px;font-weight:750;letter-spacing:.08em;text-transform:uppercase;color:var(--t)}
.card-main{display:grid;grid-template-columns:1fr auto;gap:14px;align-items:center}
.card h3{margin:0 0 4px;font-size:17px;letter-spacing:-.01em}
.card .purpose{margin:0;font-size:13px;color:var(--muted)}
.verdicts{display:flex;gap:6px;flex-wrap:wrap;margin:14px 0 12px}
.vd{font-size:12px;padding:4px 9px;border-radius:999px;border:1px solid var(--line);color:var(--muted);background:var(--bg2)}
.vd.pos{color:var(--excellent);border-color:color-mix(in srgb,var(--excellent) 35%,transparent);background:color-mix(in srgb,var(--excellent) 9%,transparent)}
.vd.neg{color:var(--bad);border-color:color-mix(in srgb,var(--bad) 35%,transparent);background:color-mix(in srgb,var(--bad) 9%,transparent)}
.vd b{color:var(--text);font-weight:650}
.meter{margin:12px 0 4px}
.meter .lab{display:flex;justify-content:space-between;font-size:12px;color:var(--faint);margin-bottom:6px}
.meter .lab b{color:var(--muted);font-weight:600}
.stats3{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:14px}
.mini{padding:9px 10px;border-radius:9px;background:var(--bg2);border:1px solid var(--line)}
.mini .k{font-size:11px;color:var(--faint);text-transform:uppercase;letter-spacing:.06em}
.mini .v{font-size:14px;font-weight:650;margin-top:2px;font-variant-numeric:tabular-nums}
.pips{display:inline-flex;gap:3px;vertical-align:middle;margin-right:6px}
.pips i{width:6px;height:12px;border-radius:2px;background:var(--line2)}
.pips i.on{background:linear-gradient(180deg,var(--accent2),var(--accent))}
details{margin-top:14px;border-top:1px solid var(--line);padding-top:10px}
summary{cursor:pointer;font-size:13px;color:var(--muted);list-style:none;display:flex;justify-content:space-between;align-items:center}
summary::-webkit-details-marker{display:none}
summary::after{content:"+";font-size:16px;color:var(--faint)}
details[open] summary::after{content:"–"}
.flist{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-direction:column;gap:10px}
.flist li{font-size:13px}
.flist .t{display:flex;gap:8px;align-items:center;font-weight:600}
.flist p{margin:3px 0 0;color:var(--muted);word-break:break-word}
.kv{display:grid;grid-template-columns:1fr auto;gap:2px 12px;font-size:12.5px;margin-top:12px;color:var(--muted)}
.kv b{color:var(--text);font-weight:600;text-align:right;font-variant-numeric:tabular-nums}
.hidden{display:none!important}
.key{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-top:20px}
.key div{padding:12px 14px;border-radius:var(--r-sm);border:1px solid var(--line);background:var(--surface);font-size:12.5px;color:var(--muted)}
.key b{display:block;color:var(--t);font-size:13px;margin-bottom:2px}
footer{margin-top:44px;padding-top:20px;border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:16px;
  flex-wrap:wrap;font-size:12.5px;color:var(--faint)}
@media (max-width:980px){.grid2,.grid3{grid-template-columns:1fr}.hero{grid-template-columns:1fr;justify-items:start;padding:28px}
  .hero-stats{grid-template-columns:repeat(2,1fr)}.key{grid-template-columns:repeat(2,1fr)}}
@media (max-width:560px){.wrap{padding:18px 14px 60px}.cards{grid-template-columns:1fr}.bar-row{grid-template-columns:110px 1fr 70px}
  header.top{flex-direction:column;align-items:flex-start}.top-meta{justify-content:flex-start}.need{grid-template-columns:1fr}.need>.sev,.need>.tag{justify-self:start}
  .hero-ring .ring{width:180px;height:180px}.pad{padding:20px}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media print{body{background:#fff}.toolbar,.copy,#theme{display:none}.panel{box-shadow:none}details{display:block}details>*{display:block}}
"""

JS = r"""
(function(){
  var root=document.documentElement;
  if(window.matchMedia&&matchMedia('(prefers-color-scheme: light)').matches) root.dataset.theme='light';
  var tb=document.getElementById('theme');
  function lab(){tb.textContent=root.dataset.theme==='light'?'Dark mode':'Light mode'}
  lab();
  tb.addEventListener('click',function(){root.dataset.theme=root.dataset.theme==='light'?'dark':'light';lab();});
  var cards=[].slice.call(document.querySelectorAll('.card')), grid=document.querySelector('.cards'), f='all';
  document.querySelectorAll('.seg button').forEach(function(b){b.addEventListener('click',function(){
    document.querySelectorAll('.seg button').forEach(function(x){x.setAttribute('aria-pressed','false')});
    b.setAttribute('aria-pressed','true'); f=b.dataset.f;
    cards.forEach(function(c){c.classList.toggle('hidden', f!=='all' && c.dataset.status!==f)})})});
  document.getElementById('sort').addEventListener('change',function(e){
    var k=e.target.value, sorted=cards.slice().sort(function(a,b){
      if(k==='name') return a.dataset.name.localeCompare(b.dataset.name);
      if(k==='order') return (+a.dataset.order)-(+b.dataset.order);
      if(k==='score') return (+a.dataset.score)-(+b.dataset.score);
      return (+b.dataset[k])-(+a.dataset[k]);});
    sorted.forEach(function(c){grid.appendChild(c)})});
  document.querySelectorAll('.copy').forEach(function(b){b.addEventListener('click',function(){
    var t=b.previousElementSibling.textContent, done=function(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy'},1400)};
    if(navigator.clipboard) navigator.clipboard.writeText(t).then(done,function(){});
    else{var r=document.createRange();r.selectNodeContents(b.previousElementSibling);var s=getSelection();s.removeAllRanges();s.addRange(r);}
  })});
})();
"""


def delta_html(cur, prev, suffix=" vs last run"):
    if prev is None:
        return '<span class="delta flat">First run</span>'
    d = round(cur - prev, 1)
    if d > 0:
        return f'<span class="delta up">▲ {d:g}{suffix}</span>'
    if d < 0:
        return f'<span class="delta down">▼ {abs(d):g}{suffix}</span>'
    return f'<span class="delta flat">● no change{suffix}</span>'


def cmd_html(cmd):
    return f'<div class="cmd"><code>{esc(cmd)}</code><button class="copy" type="button">Copy</button></div>' if cmd else ""


def fmt_s(s):
    return f"{s * 1000:.0f} ms" if s < 1 else f"{s:.1f} s"


def card_html(r, i):
    tone = r["tone"]
    pips = "".join(f'<i class="{"on" if k <= r["intensity"] else ""}"></i>' for k in range(1, 6))
    st_label = {"pass": "Pass", "warn": "Warning", "fail": "Fail", "skip": "Skipped"}[r["status"]]
    if r["score"] is None:
        body = f'<p class="muted small" style="margin:14px 0 0">Not run: {esc(r["skip_reason"])}.</p>'
    else:
        def cls(v):
            return "pos" if v.startswith(("Above", "Faster")) else ("neg" if v.startswith(("Below", "Slower")) else "")
        avg_mark = f'<span class="avg" style="left:{r["average"]}%" title="Your average {r["average"]}"></span>' if r["average"] is not None else ""
        dmax = max(r["duration"], r["expected_duration"]) * 1.25 or 1
        prev = "—" if r["previous"] is None else r["previous"]
        body = (
            f'<div class="verdicts"><span class="vd tone-{tone}" style="color:var(--t);border-color:color-mix(in srgb,var(--t) 40%,transparent)"><b style="color:var(--t)">{r["grade"]}</b></span>'
            f'<span class="vd {cls(r["vs_expected"])}">{r["vs_expected"]}</span>'
            f'<span class="vd {cls(r["vs_average"])}">{r["vs_average"]}</span>'
            f'<span class="vd {cls(r["speed"])}">{r["speed"]}</span></div>'
            f'<div class="meter"><div class="lab"><span>Score vs expected <b>{r["expected_score"]}</b></span>'
            f'<span>{"avg <b>" + str(r["average"]) + "</b>" if r["average"] is not None else ""}</span></div>'
            f'<div class="track tone-{tone}"><div class="fill" style="width:{r["score"]}%"></div>'
            f'<span class="tick" style="left:{r["expected_score"]}%" title="Expected {r["expected_score"]}"></span>{avg_mark}</div></div>'
            f'<div class="meter"><div class="lab"><span>Duration <b>{fmt_s(r["duration"])}</b></span><span>expected <b>{fmt_s(r["expected_duration"])}</b></span></div>'
            f'<div class="track tone-skip" style="height:6px"><div class="fill" style="width:{r["duration"] / dmax * 100:.1f}%;background:linear-gradient(90deg,var(--accent2),var(--accent));box-shadow:none"></div>'
            f'<span class="tick" style="left:{r["expected_duration"] / dmax * 100:.1f}%"></span></div></div>'
            f'<div class="stats3"><div class="mini"><div class="k">Last run</div><div class="v">{prev}</div></div>'
            f'<div class="mini"><div class="k">Change</div><div class="v">{delta_html(r["score"], r["previous"], "") if r["previous"] is not None else "—"}</div></div>'
            f'<div class="mini"><div class="k">Findings</div><div class="v">{len([f for f in r["findings"] if f["severity"] != "info"])}</div></div></div>'
        )
    flist = "".join(
        f'<li><div class="t"><span class="sev s-{f["severity"]}">{f["severity"]}</span>{esc(f["title"])}</div>'
        + (f'<p>{esc(f["detail"])}</p>' if f["detail"] else "")
        + (f'<p class="fix">→ {esc(f["fix"])}</p>' if f["fix"] else "") + cmd_html(f["cmd"]) + "</li>"
        for f in r["findings"])
    kv = "".join(f'<span>{esc(k)}</span><b>{esc(v)}</b>' for k, v in r["metrics"].items())
    n = len(r["findings"])
    det = (f'<details{" open" if r["status"] == "fail" else ""}><summary>{"Findings and details" if n else "Details"}'
           f'{f" · {n}" if n else ""}</summary>' + (f'<ul class="flist">{flist}</ul>' if flist else "")
           + (f'<div class="kv">{kv}</div>' if kv else "") + "</details>") if (flist or kv) else ""
    return (f'<article class="card panel tone-{tone}" data-status="{r["status"]}" data-score="{r["score"] if r["score"] is not None else 999}" '
            f'data-duration="{r["duration"]}" data-intensity="{r["intensity"]}" data-name="{esc(r["name"])}" data-order="{i}">'
            f'<div class="card-top"><div class="tags"><span class="tag">{esc(r["category"])}</span><span class="tag">{esc(r["type"])}</span>'
            f'<span class="tag"><span class="pips">{pips}</span>{INTENSITY[r["intensity"]]}</span></div>'
            f'<span class="status">{st_label}</span></div>'
            f'<div class="card-main"><div><h3>{esc(r["name"])}</h3><p class="purpose">{esc(r["purpose"])}</p></div>'
            f'{ring(r["score"], 76, 7, tone, big=False)}</div>{body}{det}</article>')


def render(results, summ, meta):
    s = summ
    c = s["counts"]
    sev = s["severities"]
    urgent = sum(sev[k] for k in ("critical", "high"))
    tidy = sev["medium"] + sev["low"]
    if c["fail"]:
        head = f'<em>{urgent or c["fail"]}</em> {"thing needs" if (urgent or c["fail"]) == 1 else "things need"} you this week.'
    elif urgent or tidy:
        head = f'Looking {s["grade"].lower()}, with <em>{urgent + tidy}</em> {"thing" if urgent + tidy == 1 else "things"} to tidy.'
    elif c["skip"]:
        head = 'Some checks were <em>not verified</em>.'
    else:
        head = 'All clear. <em>Nothing</em> needs you this week.'
    sub = (f'{c["pass"] + c["warn"] + c["fail"]} tests scored in {fmt_s(s["total_duration"])}'
           + (f'; {c["skip"]} skipped' if c["skip"] else "")
           + f'. Overall score {s["overall"]} against an expected {s["expected"]}'
           + (f', your 8-run average is {s["average"]}' if s["average"] is not None else "") + "."
           + (" A critical finding caps the score at 59 until it's fixed." if s["capped"] else ""))
    allf = sorted(((f, r) for r in results for f in r["findings"] if f["severity"] in ("critical", "high", "medium")),
                  key=lambda x: SEV_ORDER.index(x[0]["severity"]))
    needs = "".join(
        f'<div class="need s-{f["severity"]}"><span class="sev s-{f["severity"]}">{f["severity"]}</span>'
        f'<div><h4>{esc(f["title"])}</h4><p>{esc(f["detail"])}</p>'
        + (f'<p class="fix">→ {esc(f["fix"])}</p>' if f["fix"] else "") + cmd_html(f["cmd"])
        + f'</div><span class="tag">{esc(r["name"])}</span></div>' for f, r in allf[:10])
    if not needs:
        needs = '<div class="allclear">No critical, high or medium findings. Enjoy the quiet.</div>'
    more = f'<p class="muted small" style="margin:12px 0 0">+ {len(allf) - 10} more in the test cards.</p>' if len(allf) > 10 else ""
    scored = [r for r in results if r["score"] is not None]
    bars = "".join(
        f'<div class="bar-row"><span class="nm">{esc(r["name"])}</span><div class="track tone-{r["tone"]}"><div class="fill" style="width:{r["score"]}%"></div>'
        f'<span class="tick" style="left:{r["expected_score"]}%"></span>'
        + (f'<span class="avg" style="left:{r["average"]}%"></span>' if r["average"] is not None else "")
        + f'</div><span class="val"><b>{r["score"]}</b> <span class="faint">/ {r["expected_score"]}</span></span></div>'
        for r in sorted(scored, key=lambda r: r["score"] - r["expected_score"]))
    dmax = max([max(r["duration"], r["expected_duration"]) for r in results] + [0.1])
    tbars = "".join(
        f'<div class="bar-row"><span class="nm">{esc(r["name"])}</span><div class="track tone-{"skip" if r["score"] is None else r["tone"]}" style="height:8px">'
        f'<div class="fill" style="width:{r["duration"] / dmax * 100:.1f}%;background:linear-gradient(90deg,var(--accent2),var(--accent));box-shadow:none"></div>'
        f'<span class="tick" style="left:{r["expected_duration"] / dmax * 100:.1f}%"></span></div>'
        f'<span class="val">{fmt_s(r["duration"])}</span></div>'
        for r in sorted(results, key=lambda r: -r["duration"]))
    cards = "".join(card_html(r, i) for i, r in enumerate(results))
    seg = "".join(f'<button type="button" data-f="{k}" aria-pressed="{"true" if k == "all" else "false"}">{lbl}<span class="n">{n}</span></button>'
                  for k, lbl, n in (("all", "All", len(results)), ("fail", "Failing", c["fail"]), ("warn", "Warnings", c["warn"]),
                                    ("pass", "Passing", c["pass"]), ("skip", "Skipped", c["skip"])))
    key = "".join(f'<div class="tone-{t}"><b>{g}</b>{rng}</div>' for g, t, rng in
                  (("Excellent", "excellent", "90–100"), ("Good", "good", "75–89"), ("Fair", "fair", "60–74"),
                   ("Poor", "poor", "40–59"), ("Bad", "bad", "Below 40")))
    sevchips = "".join(f'<span class="sev s-{k}">{sev[k]} {k}</span> ' for k in SEV_ORDER[:4] if sev[k])
    return f"""<!doctype html>
<html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
<title>Security Audit · {esc(meta["instance"])} · {esc(meta["date_short"])}</title><style>{CSS}</style></head>
<body><div class="wrap">
<header class="top"><div class="brand"><b>Security Audit</b><span>v{VERSION}</span></div>
<div class="top-meta"><span class="chip">{esc(meta["instance"])}</span><span class="chip">{esc(meta["date"])}</span>
<span class="chip tone-{"good" if meta["root"] else "fair"}"><span class="dot"></span>{"Full coverage" if meta["root"] else "Partial coverage (not root)"}</span>
{'<span class="chip tone-fair"><span class="dot"></span>Sample data</span>' if meta.get("demo") else ""}
<button class="chip" id="theme" type="button">Light mode</button></div></header>

<section class="hero panel tone-{s["tone"]}">
  <div class="hero-ring">{ring(s["overall"], 220, 16, s["tone"], label=s["grade"])}</div>
  <div style="position:relative;z-index:1">
    <div class="eyebrow">Weekly security audit</div>
    <h1 class="headline">{head}</h1>
    <p class="sub">{sub}</p>
    <div class="hero-stats">
      <div class="stat"><div class="v num">{s["overall"]}<small>/ {s["expected"]} expected</small></div><div class="k">{delta_html(s["overall"], s["previous"])}</div></div>
      <div class="stat"><div class="v num">{c["pass"]}<small>/ {len(results) - c["skip"]} passed</small></div><div class="k">{c["warn"]} warnings · {c["fail"]} failing</div></div>
      <div class="stat"><div class="v num">{urgent}<small>urgent</small></div><div class="k">{sevchips or "no findings"}</div></div>
      <div class="stat"><div class="v num">{fmt_s(s["total_duration"])}</div><div class="k">total test time</div></div>
    </div>
  </div>
</section>

<div class="grid2">
  <section class="panel pad"><div class="h-row"><div><h2>Needs you</h2><div class="muted small">Most serious first, each with a suggested fix. Nothing is changed without you.</div></div></div>
  <div class="needs">{needs}</div>{more}</section>
  <section class="panel pad tone-{s["tone"]}"><div class="h-row"><div><h2>Shape of your defences</h2><div class="muted small">Average score per area</div></div>
  <div class="legend"><span><i></i>This run</span>{'<span><i class="dash"></i>Last run</span>' if s["prev_categories"] else ""}</div></div>
  {radar(s["categories"], s["prev_categories"])}
  <div style="margin-top:14px"><div class="h-row" style="margin-bottom:6px"><div><h2 style="font-size:15px">Overall trend</h2>
  <div class="muted small">Last {len(s["trend"])} runs · dashed line is expected</div></div>{delta_html(s["overall"], s["average"], " vs average") if s["average"] is not None else ""}</div>
  {sparkline(s["trend"], s["expected"])}</div></section>
</div>

<div class="grid2">
  <section class="panel pad"><div class="h-row"><div><h2>Score vs expected</h2><div class="muted small">Biggest shortfall first</div></div>
  <div class="legend"><span><i style="border-top:10px solid var(--good);width:12px;border-radius:3px"></i>Score</span><span><i style="border-top:0;border-left:2px solid var(--text);height:12px;width:0"></i>Expected</span><span>◇ Your average</span></div></div>
  <div class="bars">{bars}</div></section>
  <section class="panel pad"><div class="h-row"><div><h2>Time spent</h2><div class="muted small">Longest first · tick marks expected time</div></div></div>
  <div class="bars">{tbars}</div></section>
</div>

<div class="toolbar"><div><h2 style="font-size:22px">Every test</h2><div class="muted small">Name, type, intensity, purpose, score, grade and how it compares</div></div>
<div style="display:flex;gap:10px;flex-wrap:wrap"><div class="seg" role="group" aria-label="Filter tests">{seg}</div>
<select id="sort" aria-label="Sort tests"><option value="order">Run order</option><option value="score">Lowest score</option>
<option value="duration">Longest</option><option value="intensity">Most intense</option><option value="name">Name</option></select></div></div>
<div class="cards">{cards}</div>

<div class="key">{key}</div>

<footer><span>{esc(meta["host"])} · {esc(meta["os"])} · run {esc(meta["run_id"])}</span>
<span>Results fingerprint <span class="mono">{esc(meta["digest"][:16])}</span> · no external resources loaded</span></footer>
</div><script>{JS}</script></body></html>"""


# --------------------------------------------------------------------------- demo data

def demo_results():
    rnd = random.Random(7)
    D = {
        "ports": ([], {"public listeners": 3, "allowed": 3}, 0.41),
        "firewall": ([], {"firewall": "ufw active", "rules": 6}, 0.28),
        "egress": ([F("low", "New outbound connection to 185.199.108.133:443", "Process: node.",
                      "If you don't recognise it, look it up and add trusted hosts to egress_allow_hosts.")],
                   {"external connections": 14, "not on allowlist": 2, "new this run": 1}, 0.55),
        "ssh": ([F("high", "Password logins are allowed", "Password logins invite brute-force attacks.",
                   "Set PasswordAuthentication no in /etc/ssh/sshd_config, then reload ssh.", "sudo sshd -t && sudo systemctl reload ssh"),
                 F("low", "MaxAuthTries is 6", "Each connection may try many keys or passwords.", "Set MaxAuthTries 3.")],
                {"settings read": 112, "authorised keys": 2}, 0.63),
        "accounts": ([F("medium", "New service enabled at boot", "torii-teams.service",
                        "Confirm you made this change; if not, investigate now.")],
                     {"login users": 2, "admins": 1, "services": 31, "cron lines": 4}, 0.71),
        "persistence": ([F("medium", "/home/deployer/.ssh/authorized_keys changed since the last accepted baseline",
                           "The list of keys that can log in is different from the one you accepted.",
                           "If you or your team changed it, accept the new baseline. If not, check each key now.",
                           "sudo ssh-keygen -lf '/home/deployer/.ssh/authorized_keys'", attack=["T1098.004"], d3fend=["D3-LAM"]),
                         F("info", "2 SSH keys can log in as deployer",
                           "/home/deployer/.ssh/authorized_keys: SHA256:Xq3v…(ed25519, laptop); SHA256:9fKe…(ed25519, ci-deploy)",
                           "Compare each fingerprint with `ssh-keygen -lf` on your own public keys.", attack=["T1098.004"])],
                        {"files read": 61, "cron files": 6, "systemd units": 14, "authorised keys": 2, "rc files": 9,
                         "PAM modules": 11, "web script files": 0, "login-shell accounts": 2, "unreadable": 0}, 0.42),
        "updates": ([F("medium", "3 security updates waiting", "openssl, libssl3, linux-image-6.8.0-49-generic",
                       "Install security updates.", "sudo apt-get update && sudo apt-get upgrade -y"),
                     F("medium", "Reboot needed", "A kernel or core library update isn't active until reboot.",
                       "Reboot at a quiet time.", "sudo reboot")], {"security updates": 3, "other updates": 11, "kernel": "6.8.0-48-generic"}, 7.42),
        "deps": ([F("medium", "cross-spawn: Regular expression denial of service", "In reckless; range <7.0.5.",
                    "Update the dependency (test before deploying).", "cd /srv/reckless && npm audit fix")],
                 {"projects": 3, "critical flaws": 0, "high flaws": 0, "moderate flaws": 1, "low flaws": 2}, 11.8),
        "integrity": ([F("medium", "14 app files changed since the last accepted baseline",
                         "14 modified, 0 added, 0 removed. e.g. reckless/dist/index.js, reckless/dist/assets/app.css",
                         "If you deployed this week, that's expected: accept the new baseline. If not, compare with your release.",
                         "sudo python3 security_audit.py --accept")], {"files": 4821, "modified": 14, "added": 0, "removed": 0}, 8.9),
        "secrets": ([F("critical", "Nostr private key (nsec) in plain text", "/srv/continuum/.env.backup:3  (nsec1qy8z…••••••)",
                       "Move it into a signer, keyring or a 600-permission secrets file, then rotate it if it was ever shared.",
                       "chmod 600 '/srv/continuum/.env.backup'"),
                     F("info", "4 test keys in example/test files (not secrets)",
                       "/srv/reckless/scripts/fixtures.ts, /srv/reckless/e2e/tests/payments.spec.ts, "
                       "/srv/reckless/widget-book/libraries/wallet.tsx, /srv/reckless/sdk/core/nwc-wrapper/ts/wrapper.test.ts",
                       "Nothing to do: these are public test vectors and placeholders from libraries and the app's own tests.")],
                    {"files scanned": 6214, "secrets found": 1, "test keys (not secrets)": 4, "placeholders ignored": 9,
                     "dependency folders skipped": 2}, 13.6),
        "keyperms": ([], {"key files checked": 5}, 0.18),
        "nostr": ([], {"relays reached": "3/3", "identity events": 3}, 3.7),
        "tls": ([F("medium", "reckless.example certificate expires in 19 days", "Auto-renew may be failing.",
                   "Check renewal.", "sudo certbot renew --dry-run")], {"domains": 2, "soonest expiry (days)": 19}, 1.2),
        "web": ([F("low", "reckless.example: no referrer-policy header", "This header keeps URLs private.",
                   "Add it in your reverse proxy.")], {"domains": 2, "probes": 12}, 2.3),
        "backups": ([], {"files": 42, "newest (hours)": 9.5}, 0.34),
        "disk": ([], {"root used": "61%", "free": "38.2 GB"}, 0.07),
    }
    results = []
    for tid, fn, name, cat, typ, inten, weight, exp_score, exp_s, purpose in TESTS:
        findings, metrics, dur = D[tid]
        sc = score_findings(findings)
        results.append(dict(id=tid, name=name, category=cat, type=typ, intensity=inten, weight=weight,
                            kind=test_kind(tid, cat, typ), attack=test_attack(tid),
                            expected_score=exp_score, expected_duration=exp_s, purpose=purpose, duration=dur,
                            score=sc, status=status_for(sc, findings), skip_reason=None, findings=findings, metrics=metrics))
    history = []
    base_t = time.time() - 8 * 7 * 86400
    drift = [-14, -9, -10, -5, 0, -2, -4, -1]
    for w in range(8):
        tests = {}
        for r in results:
            s = max(20, min(100, r["score"] + drift[w] + rnd.randint(-6, 8)))
            tests[r["id"]] = {"score": s, "duration": round(r["duration"] * rnd.uniform(0.75, 1.15), 2), "status": "pass"}
        cats = {}
        for cname in CATEGORIES:
            xs = [tests[r["id"]]["score"] for r in results if r["category"] == cname]
            cats[cname] = round(statistics.mean(xs)) if xs else None
        ov = round(sum(tests[r["id"]]["score"] * r["weight"] for r in results) / sum(r["weight"] for r in results))
        history.append({"ts": base_t + w * 7 * 86400, "overall": [64, 70, 69, 75, 81, 79, 74, 82][w], "tests": tests, "categories": cats})
    return results, history


# --------------------------------------------------------------------------- main

def finding_keys(results):
    """Stable ids for open findings, so the report can count fixed and new ones."""
    return [f"{r['id']}:{f['title']}" for r in results for f in r["findings"] if f["severity"] != "info"]


def reckless_outside_config(domain, cfg):
    """For a Plebeian shop, read /api/config to find its relays and owner key."""
    try:
        code, _, body = _get(f"https://{domain}/api/config")
        d = json.loads(body) if code == 200 else {}
    except Exception:  # noqa: BLE001
        d = {}
    relays = [r for r in [d.get("appRelay")] + list(d.get("publicRelays") or [])[:3] if isinstance(r, str) and r.startswith("wss://")]
    if relays:
        cfg["nostr_relays"] = relays
    if isinstance(d.get("ownerPk"), str) and re.fullmatch(r"[0-9a-f]{64}", d["ownerPk"]):
        cfg["nostr_pubkey"] = d["ownerPk"]
    if d.get("displayName") or d.get("name"):
        cfg["instance_name"] = d.get("displayName") or d.get("name")
    return bool(d)


def render_standalone(payload):
    """The admin-styled report as one self-contained HTML file (no external resources)."""
    rdir = os.path.join(HERE, "report")
    try:
        with open(os.path.join(rdir, "report.css"), encoding="utf-8") as f:
            css = f.read()
        with open(os.path.join(rdir, "standalone.css"), encoding="utf-8") as f:
            page = f.read()
        with open(os.path.join(rdir, "render.js"), encoding="utf-8") as f:
            js = f.read()
    except OSError:
        return None
    js = js.replace("export function", "function")
    data = json.dumps(payload, default=str).replace("</", "<\\/")
    s = payload["summary"]
    when = payload.get("time_display", payload["time"])
    scope = "outside-in checks only" if payload.get("scope") == "outside" else ("full audit" if payload.get("root") else "partial audit (not root)")
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Security Audit · {esc(payload['instance'])} · {esc(s['overall'])} {esc(s['grade'])}</title>
<style>{page}
{css}</style></head>
<body><div class="admin-console" id="console" data-admin-style="glass" data-admin-color="teal" data-admin-mode="light">
<header class="top"><div class="brand"><span class="logo">C</span>Security Audit</div><div class="meta">{html.escape(payload['instance'])} · {html.escape(when)} · {scope}</div>
<div class="tools"><button type="button" data-mode>Dark</button><button type="button" onclick="window.print()">Print</button></div></header>
<main class="wrap"><div id="report"></div>
<footer>Security Audit {VERSION} · run {esc(payload.get('run_id', ''))} · sha256 {esc(str(payload.get('digest', ''))[:16])}… · this file loads nothing from the internet</footer></main></div>
<script>
{js}
const R={data};
const con=document.getElementById("console");
if(matchMedia("(prefers-color-scheme: dark)").matches)con.dataset.adminMode="dark";
const mb=document.querySelector("[data-mode]");const sync=()=>mb.textContent=con.dataset.adminMode==="dark"?"Light":"Dark";sync();
mb.onclick=()=>{{con.dataset.adminMode=con.dataset.adminMode==="dark"?"light":"dark";sync()}};
renderReport(document.getElementById("report"),R);
</script></body></html>"""


def write_private(path, data, owner=None):
    directory = os.path.dirname(path) or "."
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".audit-", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(fd, "w") as f:
            f.write(data)
            f.flush()
            os.fchmod(f.fileno(), 0o640)
            if owner and IS_ROOT:
                import pwd
                pw = pwd.getpwnam(owner)
                os.fchown(f.fileno(), pw.pw_uid, pw.pw_gid)
                os.chown(directory, pw.pw_uid, pw.pw_gid)
        os.replace(tmp, path)
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass


PROGRESS_STALE_SECONDS = 600

# --when-due: how often the owner wants the automatic check (schedule.json, written by the Security page).
SCHEDULE_INTERVALS = {"daily": 86400, "weekly": 7 * 86400, "monthly": 30 * 86400}
SCHEDULE_DEFAULT = "weekly"
# The timer fires hourly with a few minutes' random delay; an hour of slack keeps
# a daily check at roughly the same time of day instead of drifting an hour later.
SCHEDULE_SLACK_SECONDS = 3600


def schedule_frequency(path):
    """The owner's chosen frequency from schedule.json; weekly when it's missing or not valid."""
    if not path:
        return SCHEDULE_DEFAULT
    # The app can write the inbox. Read only a bounded regular file and never
    # follow a symlink from that directory as the privileged runner.
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as schedule:
            if not stat.S_ISREG(os.fstat(schedule.fileno()).st_mode):
                return SCHEDULE_DEFAULT
            raw = schedule.read(1025)
        if len(raw) > 1024:
            return SCHEDULE_DEFAULT
        data = json.loads(raw)
    except (OSError, ValueError, RecursionError):
        return SCHEDULE_DEFAULT
    freq = data.get("frequency") if isinstance(data, dict) else None
    return freq if isinstance(freq, str) and freq in SCHEDULE_INTERVALS else SCHEDULE_DEFAULT


def last_full_run(history):
    """Time of the newest completed run that wasn't limited with --only (manual runs count), or None."""
    times = [h["ts"] for h in history if isinstance(h, dict) and not h.get("only")
             and isinstance(h.get("ts"), (int, float)) and not isinstance(h.get("ts"), bool)]
    return max(times) if times else None


def is_due(schedule_file, history, now):
    """Whether a scheduled run should go ahead now."""
    last = last_full_run(history)
    if last is None:
        return True
    return now - last >= SCHEDULE_INTERVALS[schedule_frequency(schedule_file)] - SCHEDULE_SLACK_SECONDS


def progress_path(publish, progress=None):
    """Where the live progress goes: --progress, or progress.json next to --publish (None without either)."""
    if progress:
        return progress
    return os.path.join(os.path.dirname(publish) or ".", "progress.json") if publish else None


class Progress:
    """A small progress.json for the Security page while a run is going (1.3.2).

    It only ever holds the run id, times, counts, the current test's id and
    name, the ids of the tests already finished (1.4.1) and the state
    (running, done or failed): never findings, paths or secrets. Each write is atomic and owned like the published report. A file
    still \"running\" with no update for PROGRESS_STALE_SECONDS means the run died.
    Writing it never stops the audit.
    """

    def __init__(self, path, run_id, total, scope, owner=None, clock=time.time):
        self.path, self.owner, self.clock = path, owner, clock
        self.data = {"run_id": run_id, "scope": scope, "state": "running", "started_at": int(clock()),
                     "updated_at": int(clock()), "total": total, "done": 0, "current_id": None, "current_name": None,
                     "completed_ids": []}

    def _write(self):
        if not self.path:
            return
        self.data["updated_at"] = int(self.clock())
        try:
            write_private(self.path, json.dumps(self.data), self.owner)
        except (OSError, KeyError):  # KeyError: --publish-owner isn't a user here
            pass

    def start(self):
        self._write()

    def _complete_current(self):
        """Tests run one at a time, so the one that was running has finished."""
        cur = self.data["current_id"]
        if cur and cur not in self.data["completed_ids"]:
            self.data["completed_ids"].append(cur)

    def step(self, done, test_id, name):
        self._complete_current()
        self.data.update(done=done, current_id=test_id, current_name=name)
        self._write()

    def finish(self, state="done"):
        if state == "done":
            self._complete_current()
            self.data["done"] = self.data["total"]
        self.data.update(state=state, current_id=None, current_name=None)
        self._write()


def main():
    global STATE_DIR
    ap = argparse.ArgumentParser(description="Weekly local security audit with a visual report.")
    ap.add_argument("--config", help="config file (default <state>/config.json)")
    ap.add_argument("--state", help="state folder for history, baseline and reports (default ~/.security-audit)")
    ap.add_argument("--out", help="output folder (default <state>/reports/<timestamp>)")
    ap.add_argument("--init", action="store_true", help="write a starter config and exit")
    ap.add_argument("--demo", action="store_true", help="render a report from sample data")
    ap.add_argument("--accept", action="store_true", help="save this run's state as the new trusted baseline")
    ap.add_argument("--only", help="comma-separated test ids: " + ",".join(t[0] for t in TESTS))
    ap.add_argument("--outside", metavar="DOMAIN", help="outside-in checks only (TLS, web, Nostr) against DOMAIN")
    ap.add_argument("--publish", metavar="FILE", help="also write the report JSON (with history) here, e.g. for a dashboard")
    ap.add_argument("--publish-owner", metavar="USER", help="chown the published file to USER (when run as root)")
    ap.add_argument("--progress", metavar="FILE", help="write live progress here (default progress.json next to --publish)")
    ap.add_argument("--when-due", metavar="FILE",
                    help="run only if the schedule in FILE (schedule.json: daily, weekly or monthly) says a check is due")
    ap.add_argument("--catalog", action="store_true", help="print every test as JSON (the Security page's checks.json) and exit")
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()

    if a.catalog:
        print(json.dumps(catalog(), indent=2))
        return 0

    if a.state:
        STATE_DIR = os.path.abspath(os.path.expanduser(a.state))
    config_path = a.config or os.path.join(STATE_DIR, "config.json")

    if a.init:
        if os.path.exists(config_path):
            print(f"Config already exists: {config_path}")
        else:
            save_json(config_path, DEFAULT_CONFIG)
            print(f"Wrote {config_path}. Edit app_dirs, domains, nostr_pubkey and backup_dirs, then run again.")
        return 0

    cfg = dict(DEFAULT_CONFIG)
    cfg.update(load_json(config_path, {}))
    only = set(a.only.split(",")) if a.only else None
    scope = "full" if IS_ROOT else "partial"
    if a.outside:
        domain = re.sub(r"^https?://", "", a.outside).strip("/").split("/")[0]
        cfg["domains"] = [domain]
        cfg["instance_name"] = domain
        cfg["nostr_pubkey"] = ""
        reckless_outside_config(domain, cfg)
        cfg["instance_name"] = domain
        only = set(OUTSIDE_TESTS) & (only or set(OUTSIDE_TESTS))
        scope = "outside"
        STATE_DIR = os.path.join(STATE_DIR, "outside", domain) if not a.state else STATE_DIR
    hist_path = os.path.join(STATE_DIR, "history.json")
    now = dt.datetime.now().astimezone()
    # Not due yet: leave quietly, without touching the progress file or the report.
    if a.when_due and not a.demo and not is_due(a.when_due, load_json(hist_path, []), time.time()):
        return 0

    if a.demo:
        results, history = demo_results()
        for r in results:
            for f in r["findings"]:
                tag(f, r["id"])
                if f["severity"] != "info":
                    enrich(f, r["id"], "torii-vps-01", f"python3 security_audit.py --only {r['id']}")
                    tag_facts(f)
        ctx = None
        scope = "demo"
    else:
        if not a.quiet:
            print(f"Security Audit {VERSION} on {cfg['instance_name']}"
                  f"{'  (outside-in)' if a.outside else ('' if IS_ROOT else '  (not root: partial coverage)')}")
        history = load_json(hist_path, [])
        ppath = progress_path(a.publish, a.progress)
        if ppath:
            progress = Progress(ppath, now.strftime("%Y%m%d-%H%M%S"), len(selected_tests(only)), scope, a.publish_owner)
            progress.start()
            # systemd stops a run with SIGTERM (e.g. TimeoutStartSec): mark it failed on the way out
            signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
            try:
                return finish_run(a, cfg, scope, hist_path, now, history, *run_audit(cfg, only, a.quiet, progress.step),
                                  progress=progress)
            except BaseException:
                progress.finish("failed")
                raise
        results, ctx = run_audit(cfg, only, a.quiet)
    return finish_run(a, cfg, scope, hist_path, now, history, results, ctx)


def finish_run(a, cfg, scope, hist_path, now, history, results, ctx, progress=None):
    """Score the results, write the reports and history, then mark the progress file done."""
    summ = summarise(results, history)
    payload = {"version": VERSION, "time": now.isoformat(), "instance": cfg["instance_name"], "summary": summ, "results": results}
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()
    run_id = now.strftime("%Y%m%d-%H%M%S")
    payload.update(digest=digest, run_id=run_id, scope=scope, root=IS_ROOT or a.demo,
                   host=socket.gethostname() if not a.demo else "torii-vps-01",
                   os=f"{platform.system()} {platform.release()}", time_display=now.strftime("%a %d %b %Y · %H:%M"),
                   history=history[-11:])

    out = a.out or os.path.join(STATE_DIR, "reports", now.strftime("%Y-%m-%d-%H%M%S") + ("-demo" if a.demo else ""))
    os.makedirs(out, exist_ok=True)
    page = render_standalone(payload)
    if page is None:  # running without the report/ folder next to the script: use the built-in renderer
        meta = dict(instance=cfg["instance_name"] if not a.demo else "torii-vps-01", date=payload["time_display"],
                    date_short=now.strftime("%d %b %Y"), root=IS_ROOT or a.demo, demo=a.demo, host=payload["host"],
                    os=payload["os"], run_id=run_id, digest=digest)
        page = render(results, summ, meta)
    with open(os.path.join(out, "report.html"), "w") as f:
        f.write(page)
    save_json(os.path.join(out, "report.json"), payload)

    if not a.demo:
        history.append({"ts": time.time(), "overall": summ["overall"], "categories": summ["categories"],
                        "sev": {k: v for k, v in summ["severities"].items() if k != "info"}, "fkeys": finding_keys(results), "only": bool(a.only),
                        "tests": {r["id"]: {"score": r["score"], "duration": r["duration"], "status": r["status"]} for r in results}})
        save_json(hist_path, history[-52:])
        bpath = os.path.join(STATE_DIR, "baseline.json")
        if a.accept or not os.path.exists(bpath):
            save_json(bpath, ctx.new_baseline)
            if not a.quiet:
                print("Baseline saved." if a.accept else "First run: baseline recorded.")
        else:
            # keep first-seen keys (e.g. a newly configured test) without trusting changes to existing ones
            b = load_json(bpath, {})
            for k, v in ctx.new_baseline.items():
                b.setdefault(k, v)
            save_json(bpath, b)
        save_json(os.path.join(STATE_DIR, "latest.json"), payload)
        try:
            latest = os.path.join(STATE_DIR, "latest.html")
            if os.path.lexists(latest):
                os.remove(latest)
            os.symlink(os.path.join(out, "report.html"), latest)
        except OSError:
            pass
    if a.publish:
        write_private(a.publish, json.dumps(payload, default=str), a.publish_owner)
    if progress:  # after the report, so "done" always means the new report is there
        progress.finish()

    if not a.quiet or summ["counts"]["fail"]:
        print(f"\nScore {summ['overall']} ({summ['grade']}) · {summ['counts']['pass']} pass, {summ['counts']['warn']} warn, "
              f"{summ['counts']['fail']} fail\nReport: {os.path.join(out, 'report.html')}")
    return 2 if summ["counts"]["fail"] else (1 if summ["counts"]["warn"] else 0)


if __name__ == "__main__":
    sys.exit(main())
