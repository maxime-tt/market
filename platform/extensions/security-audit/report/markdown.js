// @ts-nocheck
/**
 * Security Audit report as one Markdown file, to hand to a clanker (an AI agent).
 *
 * Plain JavaScript with no imports, like render.js. Every string goes through
 * `redact()` on the way out, so a key or token cannot leak into the file even
 * if the report it came from was not masked.
 */

const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']
const SEV_LABEL = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', info: 'Info' }
const STATUS_LABEL = { pass: 'Pass', warn: 'Warn', fail: 'Fail', skip: 'Skipped' }

const REDACTIONS = [
	[/-----BEGIN ([A-Z0-9 ]*?)PRIVATE KEY-----(?:[\s\S]*?-----END \1PRIVATE KEY-----|[A-Za-z0-9+/=\s]*)/g, '[private key block redacted]'],
	[/\b(nostr\+walletconnect|lndconnect):\/\/[^\s'"`<>)]+/gi, '$1://[redacted]'],
	[/\bnsec1[02-9ac-hj-np-z]{8,}/gi, 'nsec1…[redacted]'],
	[/\bcashu([AB])[A-Za-z0-9_\-+/=]{12,}/g, 'cashu$1…[redacted]'],
	[/(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/g, '[64-hex redacted]'],
]

/**
 * Short names for the ATT&CK, D3FEND and OWASP IDs the audit uses, written by us. No MITRE text is
 * shipped and nothing is fetched: an ID that isn't listed here is shown on its own.
 */
const TAG_NAMES = {
	'T1021.004': 'SSH remote login',
	'T1053.003': 'cron job',
	'T1053.006': 'systemd timer',
	T1070: 'indicator removal',
	'T1070.002': 'clearing system logs',
	'T1070.003': 'clearing command history',
	T1071: 'application-layer protocol',
	'T1078.003': 'local account',
	T1098: 'account manipulation',
	'T1098.004': 'SSH authorized keys',
	T1110: 'brute force',
	'T1136.001': 'local account created',
	T1190: 'exploit a public-facing app',
	'T1195.002': 'software supply chain',
	'T1505.003': 'web shell',
	'T1543.002': 'systemd service',
	'T1546.004': 'shell startup file',
	'T1552.001': 'credentials in files',
	'T1552.004': 'private keys',
	T1557: 'adversary in the middle',
	'T1556.003': 'PAM module',
	'T1565.001': 'stored data changed',
	'T1574.006': 'dynamic linker hijack',
	T1485: 'data destruction',
	T1486: 'data encrypted for ransom',
	M1022: 'restrict file permissions',
	M1026: 'privileged account management',
	M1037: 'filter network traffic',
	M1042: 'disable or remove the feature',
	M1051: 'update software',
	M1053: 'data backup',
	'A02:2025': 'security misconfiguration',
	'A03:2025': 'software supply chain failures',
	'A04:2025': 'cryptographic failures',
	'A07:2025': 'authentication failures',
	'A08:2025': 'software or data integrity failures',
	'A09:2025': 'security logging and alerting failures',
}

/** The attack.mitre.org page for a technique (T1552.004 → /techniques/T1552/004/) or mitigation (M1037 → /mitigations/M1037/). */
export function attackUrl(id) {
	const s = String(id || '').toUpperCase()
	if (/^T\d{4}(\.\d{3})?$/.test(s)) return `https://attack.mitre.org/techniques/${s.replace('.', '/')}/`
	if (/^M\d{4}$/.test(s)) return `https://attack.mitre.org/mitigations/${s}/`
	return ''
}

const tagList = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => oneLine(x)).filter(Boolean)
const named = (id) => (TAG_NAMES[id] ? `${id} ${TAG_NAMES[id]}` : id)

function tagLines(f) {
	const L = []
	const attack = tagList(f.attack)
	if (attack.length)
		L.push(
			`  - MITRE ATT&CK: ${attack
				.map((id) => {
					const url = attackUrl(id)
					return url ? `[${id}](${url}) ${TAG_NAMES[id] || ''}`.trim() : id
				})
				.join(' · ')}`,
		)
	const d3 = tagList(f.d3fend)
	if (d3.length) L.push(`  - D3FEND: ${d3.join(', ')}`)
	const owasp = tagList(f.owasp)
	if (owasp.length) L.push(`  - OWASP Top 10: ${owasp.map(named).join(', ')}`)
	return L
}

/** Remove anything that looks like a private key, wallet secret or token. */
export function redact(value) {
	let s = String(value ?? '')
	for (const [rx, to] of REDACTIONS) s = s.replace(rx, to)
	return s
}

const oneLine = (s) =>
	redact(s)
		.replace(/\s*\n\s*/g, ' ')
		.trim()
const cell = (s) => oneLine(s).replace(/\|/g, '\\|') || '–'
const fence = (s) => {
	const runs = s.match(/`{3,}/g) || []
	return '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)))
}
const fmtT = (d) => (d == null ? '–' : d < 1 ? Math.round(d * 1000) + ' ms' : d.toFixed(1) + ' s')
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`

function scopeLabel(report) {
	if (report.scope === 'outside') return 'outside-in checks only'
	if (report.scope === 'demo') return 'demo data'
	return report.root ? 'full audit (as root)' : 'partial audit (not root)'
}

function runTime(report) {
	if (report.time_display) return report.time_display
	const t = typeof report.time === 'number' ? new Date(report.time * 1000) : new Date(report.time)
	return Number.isNaN(t.getTime()) ? String(report.time ?? 'unknown time') : t.toISOString().replace('T', ' ').slice(0, 16) + ' UTC'
}

/** All findings, each with its test, sorted critical → info (stable within a severity). */
export function sortedFindings(report) {
	const out = []
	;(report.results || []).forEach((r) =>
		(r.findings || []).forEach((f) => out.push({ ...f, test: r.name || r.id, testId: r.id, _i: out.length })),
	)
	const rank = (s) => (SEVERITIES.indexOf(s) < 0 ? SEVERITIES.length : SEVERITIES.indexOf(s))
	return out.sort((a, b) => rank(a.severity) - rank(b.severity) || a._i - b._i)
}

function findingMd(f) {
	const L = []
	L.push(
		`- [ ] **${oneLine(f.title)}** · ${SEV_LABEL[f.severity] || f.severity} · test \`${oneLine(f.testId || f.test)}\` (${oneLine(f.test)})`,
	)
	if (f.detail) L.push(`  - Detail: ${oneLine(f.detail)}`)
	L.push(...tagLines(f))
	const explain = Array.isArray(f.explain) ? f.explain : f.explain ? [f.explain] : []
	if (explain.length) L.push(`  - What it means: ${explain.map(oneLine).join(' ')}`)
	const steps = Array.isArray(f.steps) ? f.steps.filter(Boolean) : []
	if (steps.length) {
		L.push('  - Steps:')
		steps.forEach((s, i) => L.push(`    ${i + 1}. ${oneLine(s)}`))
	}
	if (f.fix && !steps.includes(f.fix)) L.push(`  - Fix: ${oneLine(f.fix)}`)
	if (f.cmd) {
		const cmd = redact(f.cmd).trim()
		const fc = fence(cmd)
		L.push('  - Command:', '', `    ${fc}bash`, ...cmd.split('\n').map((l) => `    ${l}`), `    ${fc}`, '')
	}
	if (f.prompt) {
		L.push('  - Prompt for your clanker:', '')
		redact(f.prompt)
			.trim()
			.split('\n')
			.forEach((l) => L.push(l.trim() ? `    > ${l}` : '    >'))
		L.push('')
	}
	return L.join('\n').replace(/\n+$/, '')
}

/** The whole report as one self-contained Markdown document. */
export function reportToMarkdown(report) {
	const S = report.summary || {}
	const results = report.results || []
	const instance = oneLine(report.instance || report.host || 'this server')
	const findings = sortedFindings(report)
	const out = []

	out.push(`# Security Audit: ${instance}`, '')
	out.push(
		`Run ${oneLine(runTime(report))} · ${scopeLabel(report)}${report.version ? ` · Security Audit ${oneLine(report.version)}` : ''}`,
		'',
	)

	out.push('## For your clanker', '')
	out.push(
		`This is a security audit of ${instance}. Work through the findings below, most serious first.`,
		'',
		'- Do not print, copy or move any secret, key or token. Refer to them by file and line only.',
		'- Before changing anything, propose the exact commands or edits and wait for the owner to approve them.',
		'- Back up every file before you edit it.',
		'- Tick each item when it is done, then re-run the audit (the command is in each prompt) and report the new result.',
		'',
	)

	out.push('## Summary', '')
	const counts = S.counts || {}
	const sev = S.severities || {}
	out.push('| | |', '| --- | --- |')
	out.push(`| Overall score | ${cell(`${S.overall ?? '–'} / 100 (${S.grade || '–'})`)} |`)
	out.push(`| Expected | ${cell(S.expected ?? '–')} |`)
	if (S.capped) out.push('| Note | Capped at 59 because there is a critical finding |')
	out.push(
		`| Tests | ${cell(`${counts.pass || 0} pass, ${counts.warn || 0} warn, ${counts.fail || 0} fail, ${counts.skip || 0} skipped`)} |`,
	)
	out.push(`| Findings | ${cell(SEVERITIES.map((s) => `${sev[s] || 0} ${s}`).join(', '))} |`)
	out.push('')
	const cats = Object.entries(S.categories || {})
	if (cats.length) {
		out.push('| Area | Score |', '| --- | --- |')
		cats.forEach(([a, s]) => out.push(`| ${cell(a)} | ${s == null ? 'skipped' : cell(s)} |`))
		out.push('')
	}

	out.push('## Findings', '')
	if (!findings.length) out.push('Nothing to fix.', '')
	for (const s of SEVERITIES) {
		const group = findings.filter((f) => f.severity === s)
		if (!group.length) continue
		out.push(`### ${SEV_LABEL[s]} (${group.length})`, '')
		group.forEach((f) => out.push(findingMd(f), ''))
	}

	out.push('## Every test', '')
	out.push('| Test | Area | Status | Score | Time | Metrics |', '| --- | --- | --- | --- | --- | --- |')
	results.forEach((r) => {
		const metrics = Object.entries(r.metrics || {})
			.map(([k, v]) => `${k}: ${v}`)
			.join(', ')
		out.push(
			`| ${cell(r.name || r.id)} (\`${cell(r.id)}\`) | ${cell(r.category)} | ${STATUS_LABEL[r.status] || cell(r.status)} | ${r.score == null ? '–' : cell(r.score)} | ${fmtT(r.duration)} | ${cell(metrics)} |`,
		)
	})
	out.push('')

	const skipped = results.filter((r) => r.status === 'skip' || r.skip_reason)
	if (skipped.length) {
		out.push(`## Skipped tests (${skipped.length})`, '')
		skipped.forEach((r) => out.push(`- **${oneLine(r.name || r.id)}** (\`${oneLine(r.id)}\`): ${oneLine(r.skip_reason || 'skipped')}`))
		out.push('')
	}

	out.push('---', '')
	out.push(
		`Security Audit${report.version ? ' ' + oneLine(report.version) : ''}${report.run_id ? ` · run ${oneLine(report.run_id)}` : ''} · ${plural(findings.length, 'finding')}. Secrets in this file are redacted.`,
	)
	if (findings.some((f) => tagList(f.attack).length))
		out.push('', 'MITRE ATT&CK® and ATT&CK® are registered trademarks of The MITRE Corporation.')
	return redact(out.join('\n')) + '\n'
}

/**
 * `security-audit-<instance>-<yyyy-mm-dd>[-outside].<ext>`, dated by the report's run (not the download day),
 * with `-outside` for an outside-in report so it never shares a name with the server audit.
 */
export function reportFilename(report, ext) {
	const t = typeof report.time === 'number' ? new Date(report.time * 1000) : new Date(report.time ?? Date.now())
	const day = (Number.isNaN(t.getTime()) ? new Date() : t).toISOString().slice(0, 10)
	const name =
		String(report.instance || 'report')
			.toLowerCase()
			.replace(/[^a-z0-9.-]+/g, '-')
			.replace(/^-+|-+$/g, '') || 'report'
	return `security-audit-${name}-${day}${report.scope === 'outside' ? '-outside' : ''}.${ext}`
}

/** `security-audit-<instance>-<yyyy-mm-dd>[-outside].md` */
export function markdownFilename(report) {
	return reportFilename(report, 'md')
}

/** `security-audit-<instance>-<yyyy-mm-dd>[-outside].json`, matching the .md name. */
export function jsonFilename(report) {
	return reportFilename(report, 'json')
}
