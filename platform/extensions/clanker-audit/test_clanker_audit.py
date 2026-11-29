"""Unit tests for the secrets scan in clanker_audit.py.

Run: python3 -m unittest discover -s platform/extensions/clanker-audit -p 'test_*.py'

Every key and token here is made at runtime from random bytes, so this file
holds nothing that looks like a secret to a scanner.
"""

import base64
import json
import os
import secrets
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import clanker_audit as ca  # noqa: E402

B32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
PEM = "-----BEGIN " + "PRIVATE KEY-----"
NWC = "nostr+" + "walletconnect://"


def bech32(hrp, data8):
    acc = bits = 0
    d = []
    for b in data8:
        acc = (acc << 8) | b
        bits += 8
        while bits >= 5:
            bits -= 5
            d.append((acc >> bits) & 31)
    if bits:
        d.append((acc << (5 - bits)) & 31)
    hx = [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]
    pm = ca._bech32_polymod(hx + d + [0] * 6) ^ 1
    d += [(pm >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(B32[v] for v in d)


def cbor(v):
    def head(major, n):
        if n < 24:
            return bytes([major << 5 | n])
        for ai, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
            if n < 1 << (8 * size):
                return bytes([major << 5 | ai]) + n.to_bytes(size, "big")
    if isinstance(v, bool) or v is None:
        return bytes([0xF4 if v is False else 0xF5 if v is True else 0xF6])
    if isinstance(v, int):
        return head(0, v) if v >= 0 else head(1, -1 - v)
    if isinstance(v, bytes):
        return head(2, len(v)) + v
    if isinstance(v, str):
        e = v.encode()
        return head(3, len(e)) + e
    if isinstance(v, list):
        return head(4, len(v)) + b"".join(cbor(x) for x in v)
    if isinstance(v, dict):
        return head(5, len(v)) + b"".join(cbor(k) + cbor(x) for k, x in v.items())
    raise TypeError(v)


def nsec(raw=None):
    return bech32("nsec", raw if raw is not None else secrets.token_bytes(32))


def cashu_b(mint, amounts, keyset=None):
    keyset = keyset if keyset is not None else b"\x00\xad" + secrets.token_bytes(6)
    d = {"m": mint, "u": "sat", "t": [{"i": keyset, "p": [{"a": a, "s": secrets.token_hex(32), "c": secrets.token_bytes(33)} for a in amounts]}]}
    return "cashu" + "B" + base64.urlsafe_b64encode(cbor(d)).decode().rstrip("=")


def cashu_a(mint, amounts):
    d = {"token": [{"mint": mint, "proofs": [{"id": "009a" + secrets.token_hex(6), "amount": a, "secret": secrets.token_hex(32),
                                               "C": "02" + secrets.token_hex(32)} for a in amounts]}]}
    return "cashu" + "A" + base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")


_TREES = []


def tearDownModule():
    for t in _TREES:
        t.cleanup()


class Tree:
    """A temp folder to scan."""

    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        _TREES.append(self.tmp)

    def w(self, rel, text, mode=0o600):
        p = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            f.write(text)
        os.chmod(p, mode)
        return p

    def scan(self, **cfg):
        c = dict(ca.DEFAULT_CONFIG, scan_paths=[self.root], app_dirs=[])
        c.update(cfg)
        return ca.t_secrets(ca.Ctx(c, {}))


def sev(findings, s):
    return [f for f in findings if f["severity"] == s]


class Bech32(unittest.TestCase):
    def test_valid_nsec_is_real(self):
        t = Tree()
        t.w("app/.env", f"KEY={nsec()}\n")
        f, m = t.scan()
        self.assertEqual(len(sev(f, "critical")), 1)
        self.assertIn("nsec", f[0]["title"])

    def test_bad_checksum_is_a_placeholder(self):
        s = nsec()
        bad = s[:-1] + ("q" if s[-1] != "q" else "p")
        self.assertIsNone(ca.bech32_decode(bad))
        t = Tree()
        t.w("app/dist/web/_app/index.js", f'const n="{bad}";\n')
        f, m = t.scan()
        self.assertEqual(f, [])
        self.assertEqual(m["placeholders ignored"], 1)

    def test_filler_key_is_a_placeholder(self):
        t = Tree()
        t.w("app/.env", f"KEY={nsec(bytes(32))}\n")
        self.assertEqual(t.scan()[0], [])


class Cbor(unittest.TestCase):
    def test_round_trip(self):
        v = {"m": "https://mint.x", "t": [{"i": b"\x01\x02", "p": [{"a": 70000, "s": "x"}]}], "n": -5, "ok": True, "z": None}
        self.assertEqual(ca.cbor_decode(cbor(v)), v)

    def test_rejects_truncated(self):
        with self.assertRaises(ValueError):
            ca.cbor_decode(cbor({"m": "https://mint.x"})[:-3])


class Cashu(unittest.TestCase):
    def test_b_token_reports_amount_and_mint(self):
        tok = cashu_b("https://mint.coinos.io", [16, 4, 1])
        info = ca.decode_cashu(tok)
        self.assertEqual((info["mint"], info["amount"]), ("https://mint.coinos.io", 21))
        t = Tree()
        t.w("notes/backup.txt", f"spare {tok}\n")
        f, _ = t.scan()
        self.assertEqual(f[0]["severity"], "critical")
        self.assertEqual(f[0]["title"], "Cashu token (may hold 21 sats at https://mint.coinos.io)")
        self.assertNotIn(tok[6:20], json.dumps(f))

    def test_a_token_is_decoded(self):
        info = ca.decode_cashu(cashu_a("https://mint.minibits.cash/Bitcoin", [8, 2]))
        self.assertEqual((info["mint"], info["amount"]), ("https://mint.minibits.cash/Bitcoin", 10))

    def test_test_mints_and_zero_keysets_are_test_data(self):
        for tok in (cashu_b("http://localhost:3338", [1]), cashu_b("http://127.0.0.1:3338", [1]),
                    cashu_b("https://testnut.cashu.space", [50000]), cashu_a("https://mint.example", [8]),
                    cashu_b("https://mint.coinos.io", [5], keyset=bytes(8))):
            t = Tree()
            t.w("notes/wallet.txt", tok + "\n")
            f, m = t.scan()
            self.assertEqual([x["severity"] for x in f], ["info"], tok[:8])
            self.assertEqual(m["test keys (not secrets)"], 1)

    def test_undecodable_is_a_placeholder(self):
        t = Tree()
        t.w("notes/x.txt", "cashu" + "B" + "z" * 60 + "\n")
        self.assertEqual(t.scan()[0], [])


class WalletConnect(unittest.TestCase):
    def test_real_secret(self):
        t = Tree()
        t.w("app/.env", f"NWC={NWC}{secrets.token_hex(32)}?relay=wss://r.example.org&secret={secrets.token_hex(32)}\n")
        f, _ = t.scan()
        self.assertEqual([x["severity"] for x in f], ["high"])

    def test_templates_and_filler_are_placeholders(self):
        t = Tree()
        t.w("app/a.ts", f"`{NWC}${{pk}}?relay=${{r}}&secret=${{s}}`\n")
        t.w("app/b.ts", f"'{NWC}aaaa?relay=wss://relay.test&secret=bbbb'\n")
        t.w("app/c.ts", f"'{NWC}{'cd' * 32}?relay=wss://x&secret={'ab' * 32}'\n")
        t.w("app/dist/d.js", f'"{NWC}"+pk+"?relay="+r+"&secret="+s\n')
        f, m = t.scan()
        self.assertEqual(f, [])
        self.assertGreaterEqual(m["placeholders ignored"], 3)


class Generic(unittest.TestCase):
    def test_needs_a_quoted_literal(self):
        t = Tree()
        t.w("app/x.go", "token = userAuthRequestTokenFromSomewhere(x)\ntoken: entry.tokenStringForSettlement,\n")
        self.assertEqual(t.scan()[0], [])

    def test_world_readable_stays_medium(self):
        t = Tree()
        t.w("app/config.json", '{"api_key": "' + secrets.token_urlsafe(24) + '"}\n', 0o644)
        f, _ = t.scan()
        self.assertEqual([x["severity"] for x in f], ["medium"])
        self.assertIn("Any user on this machine can read this file", f[0]["detail"])

    def test_aws_doc_example_is_a_placeholder(self):
        t = Tree()
        t.w("app/x.txt", "AKIA" + "IOSFODNN7" + "EXAMPLE\n")
        self.assertEqual(t.scan()[0], [])


class Paths(unittest.TestCase):
    def test_dependency_caches_are_skipped(self):
        t = Tree()
        for d in ("go/pkg/mod/x@v1", ".cargo/registry/src/y", "lib/python3/site-packages/z", "app/vendor/w"):
            t.w(f"{d}/k.go", f'var k = "{nsec()}"\n')
        f, m = t.scan()
        self.assertEqual(f, [])
        self.assertEqual(m["files scanned"], 0)
        self.assertEqual(m["dependency folders skipped"], 4)
        f, m = t.scan(secret_skip=[])
        self.assertEqual(len(sev(f, "critical")), 4)

    def test_test_files_roll_into_one_info(self):
        t = Tree()
        paths = ["lib/nip19_test.go", "app/e2e/tests/pay.spec.ts", "app/scripts/fixtures.ts", "lib/ssh/testdata/keys.go",
                 "lib/examples/fileserver/ssl-cert-snakeoil.key", "app/widget-book/wallet.tsx", "app/src/x.test.ts"]
        for p in paths:
            t.w(p, (PEM if p.endswith((".key", "keys.go")) else f"const k = '{nsec()}'") + "\n")
        f, m = t.scan()
        self.assertEqual(len(f), 1)
        self.assertEqual(f[0]["severity"], "info")
        self.assertEqual(f[0]["title"], f"{len(paths)} test keys in example/test files (not secrets)")
        self.assertEqual(m["secrets found"], 0)

    def test_release_copies_report_once(self):
        t = Tree()
        for sha in ("7b99033b", "8b9d6d64"):
            t.w(f"src/market-{sha}/.env", f"KEY={nsec()}\n")
            t.w(f"src/market-{sha}/scripts/fixtures.ts", f"'{nsec()}'\n")
        old = time.time() - 86400 * 30
        os.utime(os.path.join(t.root, "src/market-7b99033b"), (old, old))
        f, _ = t.scan()
        crit, low, info = sev(f, "critical"), sev(f, "low"), sev(f, "info")
        self.assertEqual(len(crit), 1)
        self.assertIn("market-8b9d6d64/.env", crit[0]["detail"])
        self.assertIn("Also in 1 older copy", crit[0]["detail"])
        self.assertEqual(len(low), 1)
        self.assertIn("market-7b99033b", low[0]["detail"])
        self.assertNotIn("market-8b9d6d64", low[0]["detail"])
        self.assertIn("(×2)", info[0]["detail"])
        self.assertTrue(os.path.isdir(os.path.join(t.root, "src/market-7b99033b")))

    def test_classifier(self):
        for p in ("/a/b_test.go", "/a/x.spec.ts", "/a/test/x", "/a/fixtures.ts", "/a/testdata/k", "/a/e2e/x", "/a/snakeoil.pem"):
            self.assertTrue(ca.is_test_path(p), p)
        for p in ("/home/d/.env", "/a/contest/x", "/a/latest.json", "/a/testing.go"):
            self.assertFalse(ca.is_test_path(p), p)


if __name__ == "__main__":
    unittest.main()
