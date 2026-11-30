import { describe, expect, test } from 'bun:test'
import { renderReport, type SecurityAuditReport } from './render.js'

function html(report: SecurityAuditReport) {
	const root = { classList: new Set(), addEventListener() {}, innerHTML: '' }
	renderReport(root as unknown as HTMLElement, report)
	return root.innerHTML
}

describe('renderReport', () => {
	test('validates numeric fields before they reach HTML, styles, and SVG', () => {
		const untrusted = '91"<mark>numeric field marker</mark>'
		const markup = html({
			summary: {
				overall: untrusted,
				expected: untrusted,
				categories: { Web: '83', Network: untrusted },
				counts: { pass: '1', fail: untrusted, warn: untrusted },
				severities: { critical: untrusted, low: '2' },
			},
			results: [
				{
					id: 'web',
					category: 'Web',
					name: 'Numeric strings',
					score: '83',
					expected_score: untrusted,
					average: untrusted,
					previous: untrusted,
					intensity: untrusted,
					duration: '2.5',
					expected_duration: '2',
				},
				{ id: 'invalid', name: 'Invalid scores', score: untrusted, duration: Number.POSITIVE_INFINITY, intensity: 'constructor' },
			],
			history: [{ overall: untrusted, ts: untrusted, categories: { Web: untrusted }, sev: { low: untrusted } }],
		})
		expect(markup).toContain('width:83%')
		expect(markup).toContain('2.5 s')
		expect(markup).toContain('Not verified')
		expect(markup).toContain('0 warnings · 0 failing')
		expect(markup).not.toMatch(/numeric field marker|NaN|Infinity|undefined/)
	})

	test('treats report-provided text and URLs as inert in every HTML context', () => {
		const label = '<mark>literal label</mark>'
		const url = 'https://example.invalid/fixture'
		const markup = html({
			summary: { overall: 90, expected: 95 },
			results: [
				{
					id: label,
					category: 'constructor',
					name: label,
					purpose: url,
					score: 93,
					duration: 1,
					speed: 1,
					findings: [{ title: label, severity: label, detail: url, facts: { [label]: url } }],
				},
			],
		})
		expect(markup).toContain('&lt;mark&gt;literal label&lt;/mark&gt;')
		expect(markup).toContain(url)
		expect(markup).toContain('var(--c1)')
		expect(markup).not.toMatch(/<mark>|(?:href|src)="https?:/)
	})

	test('distinguishes skips and unverified results without claiming all checks passed', () => {
		const markup = html({
			summary: { overall: 100, expected: 95 },
			results: [
				{ id: 'completed', score: 100, status: 'pass' },
				{ id: 'skipped', score: null, status: 'skip', skip_reason: 'Not applicable' },
				{ id: 'unverified', score: null, status: 'pass' },
			],
		})
		expect(markup).toContain('No open findings. Coverage is incomplete.')
		expect(markup).toContain('1 skipped; 1 not verified')
		expect(markup).toContain('Skipped</span>')
		expect(markup).toContain('Not verified</span>')
		expect(markup).toContain('Not applicable')
		expect(markup).not.toContain('Every test passed')
	})

	test('can render malformed collection fields without implying success', () => {
		const markup = html({ results: { unexpected: null }, summary: [], history: [null, false, {}] })
		expect(markup).toContain('Coverage is incomplete.')
		expect(markup).not.toContain('All clear')
	})
})
