import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { markdownFilename, redact, reportToMarkdown } from './markdown.js'

/** A trimmed copy of a real server report (reckless.plebeian.app, 27 Nov 2026); its secrets were already masked. */
const sample = () => JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'clanker-audit-sample.json'), 'utf8'))

// Secret-shaped strings are assembled at runtime so this file trips no scanner.
const hex = (n: number) => Array.from({ length: n }, (_, i) => '0123456789abcdef'[(i * 7 + 3) % 16]).join('')
const fakeNsec = 'nsec' + '1' + 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.repeat(2).slice(0, 58)
const fakeCashu = 'cashu' + 'B' + 'o2FteBtodHRwczovL21pbnQuZXhhbXBsZS5vcmdhdWNzYXQ'
const fakeNwc = 'nostr+' + 'walletconnect://' + hex(64) + '?relay=wss://relay.example.org&secret=' + hex(64)
const fakePem = ['-----BEGIN ' + 'EC PRIVATE KEY-----', 'MHcCAQEEIBb4', 'AwEHoUQDQgAE', '-----END ' + 'EC PRIVATE KEY-----'].join('\n')

describe('reportToMarkdown', () => {
	test('has the title, preamble, summary and per-test table', () => {
		const md = reportToMarkdown(sample())
		expect(md.startsWith('# Clanker Audit: reckless.plebeian.app\n')).toBe(true)
		expect(md).toContain('Fri 27 Nov 2026 · 12:12 · full audit (as root)')
		expect(md).toContain('## For your clanker')
		expect(md).toContain('wait for the owner to approve')
		expect(md).toContain('Back up every file')
		expect(md).toContain('re-run the audit')
		expect(md).toContain('| Overall score | 59 / 100 (Poor) |')
		expect(md).toContain('| Expected | 94 |')
		expect(md).toContain('| Keys & money | 50 |')
		expect(md).toMatch(
			/\| Secrets in plain text \(`secrets`\) \| Keys & money \| Fail \| 0 \| .* \| files scanned: 19775, secrets found: 42 \|/,
		)
	})

	test('lists findings as a checklist, critical first, info last', () => {
		const md = reportToMarkdown(sample())
		const order = ['### Critical (1)', '### High (1)', '### Medium (2)', '### Low (3)', '### Info (1)'].map((h) => md.indexOf(h))
		expect(order.every((i) => i > 0)).toBe(true)
		expect([...order].sort((a, b) => a - b)).toEqual(order)
		const first = md.indexOf('- [ ] ')
		expect(md.slice(first, first + 80)).toContain('**Nostr private key (nsec) in plain text** · Critical · test `secrets`')
		expect(md).toContain('    ```bash\n    chmod 600')
		expect(md).toContain('  - Prompt for your clanker:\n\n    > Clanker Audit found a secret')
		expect(md).toContain('  - What it means: ')
		expect(md).toContain('  - Steps:\n    1. ')
	})

	test('lists skipped tests with their reason', () => {
		const md = reportToMarkdown(sample())
		expect(md).toContain('## Skipped tests (1)')
		expect(md).toContain('- **Backups** (`backups`): no backup_dirs configured')
		expect(md).toMatch(/\| Backups \(`backups`\) \| Resilience \| Skipped \| – \|/)
	})

	test('redacts secrets even from an unmasked report', () => {
		const r = sample()
		const f = r.results.find((x: { id: string }) => x.id === 'secrets').findings[0]
		f.detail = `/srv/app/.env:3 (${fakeNsec}) and ${fakeCashu}`
		f.prompt = `Use ${fakeNwc} then\n${fakePem}`
		f.cmd = `echo ${fakeNsec} | grep lndconnect://host:10009?macaroon=AgEDbG5k`
		r.results[0].metrics = { seed: hex(64) }
		const md = reportToMarkdown(r)
		for (const s of [fakeNsec, fakeCashu, fakeNwc, hex(64), 'MHcCAQEEIBb4', 'AgEDbG5k', fakeNsec.slice(5, 20), fakeCashu.slice(6, 20)])
			expect(md).not.toContain(s)
		expect(md).toContain('nsec1…[redacted]')
		expect(md).toContain('cashuB…[redacted]')
		expect(md).toContain('nostr+walletconnect://[redacted]')
		expect(md).toContain('[private key block redacted]')
	})

	test('keeps already-masked previews and ordinary text', () => {
		expect(redact('nsec180cvv…•••••• at /a/b.go:22')).toBe('nsec180cvv…•••••• at /a/b.go:22')
		expect(redact('chmod 600 /home/deployer/reckless.env')).toBe('chmod 600 /home/deployer/reckless.env')
	})

	test('names the file after the instance and run date', () => {
		expect(markdownFilename(sample())).toBe('clanker-audit-reckless.plebeian.app-2026-11-27.md')
		expect(markdownFilename({ instance: 'My Shop!', time: '2026-01-02T03:04:05Z' })).toBe('clanker-audit-my-shop-2026-01-02.md')
	})
})
