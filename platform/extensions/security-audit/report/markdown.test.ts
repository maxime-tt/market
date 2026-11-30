import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { attackUrl, jsonFilename, markdownFilename, redact, reportToMarkdown } from './markdown.js'

/** A trimmed copy of a real server report (reckless.plebeian.app, 27 Nov 2026); its secrets were already masked. */
const sample = () => JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'security-audit-sample.json'), 'utf8'))

// Secret-shaped strings are assembled at runtime so this file trips no scanner.
const hex = (n: number) => Array.from({ length: n }, (_, i) => '0123456789abcdef'[(i * 7 + 3) % 16]).join('')
const fakeNsec = 'nsec' + '1' + 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.repeat(2).slice(0, 58)
const fakeCashu = 'cashu' + 'B' + 'o2FteBtodHRwczovL21pbnQuZXhhbXBsZS5vcmdhdWNzYXQ'
const fakeNwc = 'nostr+' + 'walletconnect://' + hex(64) + '?relay=wss://relay.example.org&secret=' + hex(64)
const fakePem = ['-----BEGIN ' + 'EC PRIVATE KEY-----', 'MHcCAQEEIBb4', 'AwEHoUQDQgAE', '-----END ' + 'EC PRIVATE KEY-----'].join('\n')

describe('reportToMarkdown', () => {
	test('has the title, preamble, summary and per-test table', () => {
		const md = reportToMarkdown(sample())
		expect(md.startsWith('# Security Audit: reckless.plebeian.app\n')).toBe(true)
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
		expect(md).toContain('  - Prompt for your clanker:\n\n    > Security Audit found a secret')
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
		const html = Bun.markdown.html(md)
		expect(html).toContain('nsec1…[redacted]')
		expect(html).toContain('cashuB…[redacted]')
		expect(html).toContain('nostr+walletconnect://[redacted]')
		expect(html).toContain('[private key block redacted]')
	})

	test('exports scalar evidence and metrics without active markup or credential values', () => {
		const r = sample()
		const f = r.results[0].findings[0]
		const evidence = 'https://example.invalid/diagnostic'
		const marker = 'private-marker'
		f.detail = 'Repeated detail'
		f.facts = { Detail: f.detail, URL: evidence, result: false, attempts: 0, token: marker, nested: { marker } }
		f.attack = ['T1053.003', '[label](https://example.invalid)']
		f.severity = '<mark>unexpected severity</mark>'
		f.prompt = '<mark>quoted markup</mark>'
		r.results[0].metrics = { 'Set-Cookie': marker, Source: `${evidence}?token=${marker}`, result: false }
		const md = reportToMarkdown(r)
		const html = Bun.markdown.html(md)
		expect(md).toContain('### Unknown severity (1)')
		expect(md).toContain('  - Detail: Repeated detail')
		expect(md).not.toContain('    - Detail: Repeated detail')
		expect(md).toContain('    - result: false')
		expect(md).toContain('    - attempts: 0')
		expect(md).not.toContain(marker)
		expect(html).toContain('Source: https://example.invalid/diagnostic?token=[redacted]')
		expect(html).toContain('URL: https://example.invalid/diagnostic')
		expect(html).not.toContain('<mark>')
		expect(html).not.toContain('href="https://example.invalid')
		expect(html).toContain('href="https://attack.mitre.org/techniques/T1053/003/"')
	})

	test('does not confuse a crash, a missing result, and a recorded skip', () => {
		const md = reportToMarkdown({
			scope: 'outside',
			results: [
				{ id: 'missing', name: 'Missing result', status: 'pass', score: null, duration: '1.25' },
				{
					id: 'broken',
					name: 'Crashed check',
					status: 'warn',
					score: 80,
					findings: [{ title: 'Test crashed', detail: 'No result available', severity: 'low' }],
				},
				{ id: 'excluded', name: 'Skipped check', status: 'skip', skip_reason: 'Not applicable' },
			],
		})
		expect(md).toContain('## Skipped tests (1)')
		expect(md).toContain('## Tests not verified (2)')
		expect(md).toContain('| Missing result (`missing`) | – | Not verified | – | 1.3 s |')
		expect(md).toContain('- **Crashed check** (`broken`): No result available')
		expect(md).toContain('Checks outside this report’s scope were not verified')
	})

	test('keeps already-masked previews and ordinary text', () => {
		expect(redact('nsec180cvv…•••••• at /a/b.go:22')).toBe('nsec180cvv…•••••• at /a/b.go:22')
		expect(redact('chmod 600 /home/deployer/reckless.env')).toBe('chmod 600 /home/deployer/reckless.env')
	})

	test('shows ATT&CK, D3FEND and OWASP tags as plain text with attack.mitre.org links', () => {
		const r = sample()
		const f = r.results.find((x: { id: string }) => x.id === 'secrets').findings[0]
		f.attack = ['T1552.004', 'T1552.001', 'M1037', 'T9999']
		f.d3fend = ['D3-FE', 'D3-CRO']
		f.owasp = ['A02:2025']
		const md = reportToMarkdown(r)
		expect(md).toContain(
			'  - MITRE ATT&CK: [T1552.004](https://attack.mitre.org/techniques/T1552/004/) private keys · ' +
				'[T1552.001](https://attack.mitre.org/techniques/T1552/001/) credentials in files · ' +
				'[M1037](https://attack.mitre.org/mitigations/M1037/) filter network traffic · ' +
				'[T9999](https://attack.mitre.org/techniques/T9999/)',
		)
		expect(md).toContain('  - D3FEND: D3-FE, D3-CRO')
		expect(md).toContain('  - OWASP Top 10: A02:2025 security misconfiguration')
		expect(md).toContain('MITRE ATT&CK® and ATT&CK® are registered trademarks of The MITRE Corporation.')
		// Only links: no scripts, images or other hosts.
		const hosts = [...md.matchAll(/\]\((https?:\/\/[^/)]+)/g)].map((m) => m[1])
		expect(new Set(hosts)).toEqual(new Set(['https://attack.mitre.org']))
		expect(md).not.toContain('<img')
	})

	test('leaves the tag lines and trademark out when a report has no tags', () => {
		const md = reportToMarkdown(sample())
		expect(md).not.toContain('MITRE ATT&CK')
		expect(md).not.toContain('D3FEND')
	})

	test('builds attack.mitre.org URLs only for technique and mitigation IDs', () => {
		expect(attackUrl('T1190')).toBe('https://attack.mitre.org/techniques/T1190/')
		expect(attackUrl('t1098.004')).toBe('https://attack.mitre.org/techniques/T1098/004/')
		expect(attackUrl('M1042')).toBe('https://attack.mitre.org/mitigations/M1042/')
		expect(attackUrl('D3-FE')).toBe('')
		expect(attackUrl('T1190/../x')).toBe('')
	})

	test('names the file after the instance and run date', () => {
		expect(markdownFilename(sample())).toBe('security-audit-reckless.plebeian.app-2026-11-27.md')
		expect(markdownFilename({ instance: 'My Shop!', time: '2026-01-02T03:04:05Z' })).toBe('security-audit-my-shop-2026-01-02.md')
	})

	test('names the .json the same way, with -outside for outside-in reports', () => {
		expect(jsonFilename(sample())).toBe('security-audit-reckless.plebeian.app-2026-11-27.json')
		const outside = { instance: 'shop.example.com', time: '2026-11-20T09:00:00+00:00', scope: 'outside' }
		expect(jsonFilename(outside)).toBe('security-audit-shop.example.com-2026-11-20-outside.json')
		expect(markdownFilename(outside)).toBe('security-audit-shop.example.com-2026-11-20-outside.md')
		expect(jsonFilename({ instance: 'x', time: 1795910400 })).toBe('security-audit-x-2026-11-29.json')
	})
})
