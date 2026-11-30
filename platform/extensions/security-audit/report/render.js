// @ts-nocheck
/**
 * Security Audit report renderer.
 *
 * One file, two hosts: the Reckless admin Security page imports it, and
 * `security_audit.py` inlines it into the standalone HTML report. Plain
 * browser JavaScript with no imports, so both can use it unchanged.
 *
 * Every chart is hand-built SVG coloured with the admin theme's CSS
 * variables (ADR-0022), so it follows the console's style, colour and mode.
 * Every string from the report is escaped before it reaches the DOM.
 */

const AREAS = ['Network', 'Host', 'Software', 'Keys & money', 'Nostr', 'Web', 'Resilience']
const AREA_COLOUR = {
	Network: '--c1',
	Host: '--c2',
	Software: '--c3',
	'Keys & money': '--c4',
	Nostr: '--c6',
	Web: '--c7',
	Resilience: '--c5',
}
const INTENSITY = ['', 'Light', 'Moderate', 'Thorough', 'Deep', 'Intense']
const SEVERITIES = ['critical', 'high', 'medium', 'low']
const TONE_VAR = { excellent: 'ok', good: 'info', fair: 'fair', poor: 'poor', bad: 'bad', skip: 'skip' }
const record = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
const objects = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : [])
const text = (v) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '')
const number = (v, max) => {
	if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim())) v = Number(v)
	return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null
}
const score = (v) => number(v, 100)
const count = (v) => Math.trunc(number(v, Number.MAX_SAFE_INTEGER) ?? 0)
const duration = (v) => number(v, Number.MAX_SAFE_INTEGER) ?? 0
const values = (v, keys, fn) => Object.fromEntries(keys.map((k) => [k, fn(record(v)[k])]))
const seconds = (v) => number(v, 8.64e12)
const timestamp = (v) => {
	const numeric = seconds(v)
	if (numeric != null) return Math.floor(numeric)
	const date = typeof v === 'string' ? Date.parse(v) : NaN
	return Number.isFinite(date) ? Math.floor(date / 1000) : null
}

const tone = (s) => (s == null ? 'skip' : s >= 90 ? 'excellent' : s >= 75 ? 'good' : s >= 60 ? 'fair' : s >= 40 ? 'poor' : 'bad')
const gradeName = (s) => ({ excellent: 'Excellent', good: 'Good', fair: 'Fair', poor: 'Poor', bad: 'Bad', skip: 'Skipped' })[tone(s)]
const toneVar = (s) => `var(--${TONE_VAR[tone(s)]})`
const esc = (s) => text(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const mean = (a) => (a.length ? a.reduce((n, x) => n + x, 0) / a.length : null)
const fmtT = (d) => (d < 1 ? Math.round(d * 1000) + ' ms' : d.toFixed(1) + ' s')
const svg = (inner, attrs) => `<svg ${attrs}>${inner}</svg>`
const P = (cx, cy, r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)]
const arc = (cx, cy, r, a0, a1) => {
	const [x0, y0] = P(cx, cy, r, a0)
	const [x1, y1] = P(cx, cy, r, a1)
	return `M${x0.toFixed(2)},${y0.toFixed(2)}A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`
}
const shortDate = (ts) =>
	ts == null ? 'Unknown date' : new Date(ts * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const sign = (n) => (n > 0 ? `▲ ${n}` : n < 0 ? `▼ ${-n}` : '±0')
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`

/** Everything the charts need, derived once from the report JSON. */
export function deriveReport(report) {
	report = record(report)
	const summary = record(report.summary)
	const S = {
		...summary,
		overall: score(summary.overall),
		expected: score(summary.expected),
		categories: values(summary.categories, AREAS, score),
		severities: values(summary.severities, SEVERITIES, count),
		counts: values(summary.counts, ['pass', 'warn', 'fail', 'skip'], count),
	}
	const results = objects(report.results).map((r) => {
		const findings = objects(r.findings)
		const skipped = r.status === 'skip' || Boolean(text(r.skip_reason))
		const scored = score(r.score)
		const unverified =
			!skipped &&
			((r.status != null && !['pass', 'warn', 'fail'].includes(r.status)) ||
				findings.some((f) => f.title === 'Test crashed') ||
				scored == null)
		return {
			...r,
			id: text(r.id),
			category: text(r.category),
			score: skipped || unverified ? null : scored,
			expected_score: score(r.expected_score),
			average: score(r.average),
			previous: score(r.previous),
			duration: duration(r.duration),
			expected_duration: duration(r.expected_duration),
			intensity: Math.trunc(number(r.intensity, 5) ?? 0),
			skipped,
			unverified,
			findings,
		}
	})
	const scored = results.filter((r) => r.score != null)
	const findings = []
	results.forEach((r) =>
		(r.findings || []).forEach((f) => {
			if (f.severity !== 'info')
				findings.push({ ...f, severity: SEVERITIES.includes(f.severity) ? f.severity : 'unknown', test: r.name, testId: r.id })
		}),
	)
	const rank = (s) => (s === 'unknown' ? SEVERITIES.length : SEVERITIES.indexOf(s))
	findings.sort((a, b) => rank(a.severity) - rank(b.severity))
	const now = {
		ts: timestamp(report.time),
		overall: S.overall,
		categories: S.categories || {},
		tests: Object.fromEntries(results.map((r) => [r.id, { score: r.score, duration: r.duration }])),
		sev: S.severities || {},
		fkeys: findings.map((f) => findingKey(f)),
	}
	const history = objects(report.history)
		.slice(-11)
		.map((r) => ({
			ts: seconds(r.ts),
			overall: score(r.overall),
			categories: values(r.categories, AREAS, score),
			sev: r.sev == null ? null : values(r.sev, SEVERITIES, count),
			tests: Object.fromEntries(
				Object.entries(record(r.tests)).map(([id, v]) => [id, { score: score(record(v).score), duration: duration(record(v).duration) }]),
			),
			fkeys: Array.isArray(r.fkeys) ? r.fkeys.filter((k) => typeof k === 'string') : null,
		}))
	const runs = [...history, now]
	const prev = runs.length > 1 ? runs[runs.length - 2] : null
	const areas = AREAS.filter((a) => S.categories && S.categories[a] != null).map((a) => {
		const ts = scored.filter((r) => r.category === a)
		const expected = mean(ts.map((r) => r.expected_score).filter((s) => s != null))
		const average = mean(ts.map((r) => r.average ?? r.score))
		return {
			a,
			s: S.categories[a],
			e: expected == null ? null : Math.round(expected),
			v: average == null ? null : Math.round(average),
			last: prev && prev.categories ? prev.categories[a] : null,
		}
	})
	const open = findings.length
	const urgent = findings.filter((f) => f.severity === 'critical' || f.severity === 'high').length
	const prevOpen = prev && prev.sev ? SEVERITIES.reduce((n, s) => n + (prev.sev[s] || 0), 0) : null
	const fixed = prev && prev.fkeys ? prev.fkeys.filter((k) => !now.fkeys.includes(k)).length : null
	const added = prev && prev.fkeys ? now.fkeys.filter((k) => !prev.fkeys.includes(k)).length : null
	const totD = results.reduce((n, r) => n + (r.duration || 0), 0)
	const totE = results.reduce((n, r) => n + (r.expected_duration || 0), 0)
	return { report, S, results, scored, findings, runs, prev, areas, open, urgent, prevOpen, fixed, added, totD, totE }
}

export function findingKey(f) {
	return `${text(f.testId || f.test)}:${text(f.title)}`
}

/* ------------------------------------------------------------------ pieces */

function burst(D) {
	const { S, scored } = D
	const cx = 105
	const cy = 105
	const n = Math.max(scored.length, 1)
	const g = n > 1 ? 0.035 : 0
	const a0 = -Math.PI / 2
	let o = `<defs><linearGradient id="ca-rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--admin-acc)"/><stop offset="1" stop-color="var(--info)"/></linearGradient></defs>`
	o += `<circle cx="${cx}" cy="${cy}" r="70" fill="none" stroke="var(--admin-line)" stroke-width="14"/>`
	const frac = Math.max(0.001, Math.min(0.999, S.overall / 100))
	if (S.overall != null)
		o += `<path class="draw" d="${arc(cx, cy, 70, a0, a0 + 2 * Math.PI * frac)}" fill="none" stroke="url(#ca-rg)" stroke-width="14" stroke-linecap="round"/>`
	if (S.expected != null) {
		const [ex, ey] = P(cx, cy, 70, a0 + 2 * Math.PI * Math.min(0.999, S.expected / 100))
		o += `<circle cx="${ex}" cy="${ey}" r="4" fill="var(--admin-solid)" stroke="var(--admin-fg)" stroke-width="2"><title>Expected ${S.expected}</title></circle>`
	}
	scored.forEach((r, i) => {
		const s = a0 + (i * 2 * Math.PI) / n + g
		const e = a0 + ((i + 1) * 2 * Math.PI) / n - g
		const len = 8 + (r.score / 100) * 10
		o += `<path d="${arc(cx, cy, 88 + len / 2 - 4, s, Math.min(e, s + 2 * Math.PI - 0.01))}" fill="none" stroke="${toneVar(r.score)}" stroke-width="${len}"><title>${esc(r.name)}: ${r.score}</title></path>`
	})
	return `<div class="burst">${svg(o, 'viewBox="0 0 210 210"')}<div class="lab"><b style="color:var(--admin-fg)">${S.overall ?? '–'}</b><span style="color:${toneVar(S.overall)}">${S.overall == null ? 'Not verified' : gradeName(S.overall)}</span><small>expected ${S.expected ?? '–'}</small></div></div>`
}

function mini(vals, colour) {
	if (vals.length < 2) return `<svg class="mini" viewBox="0 0 100 26"></svg>`
	const mn = Math.min(...vals)
	const mx = Math.max(...vals)
	const w = 100
	const h = 26
	const pts = vals.map((v, k) => [(k / (vals.length - 1)) * w, h - 3 - ((v - mn) / (mx - mn || 1)) * (h - 6)])
	const line = pts.map((p) => p.map((x) => x.toFixed(1)).join(',')).join(' L')
	return `<svg class="mini" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path d="M0,${h} L${line} L${w},${h}Z" fill="${colour}" opacity=".12"/><path d="M${line}" fill="none" stroke="${colour}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`
}

function hero(D) {
	const { S, scored, runs, prev, open, urgent, prevOpen, totD, totE, results } = D
	const t = tone(S.overall)
	const skipped = results.filter((r) => r.skipped).length
	const unverified = results.filter((r) => r.unverified).length
	const incomplete = !scored.length || skipped > 0 || unverified > 0 || S.overall == null
	const scoped = D.report.scope === 'outside' || D.report.root === false
	const hasWarnings = Boolean(S.counts.fail || S.counts.warn || results.some((r) => r.status === 'warn' || r.status === 'fail'))
	const head =
		urgent === 0 && open === 0
			? incomplete
				? 'No open findings. Coverage is incomplete.'
				: scoped || hasWarnings
					? 'No open findings in this run. Review the test results.'
					: `All clear. <em>Nothing</em> needs you.`
			: urgent === 0
				? `${t === 'excellent' || t === 'good' ? 'Looking good' : 'Mostly fine'}, with <em>${plural(open, 'small thing')}</em> to tidy.`
				: `${t === 'excellent' || t === 'good' ? 'Looking good, with' : t === 'fair' ? 'Fair, with' : 'Needs attention:'} <em>${plural(urgent, 'thing')}</em> that ${urgent === 1 ? 'needs' : 'need'} you.`
	const last8 = runs
		.slice(-9, -1)
		.map((r) => r.overall)
		.filter((s) => s != null)
	const avg = last8.length ? Math.round(mean(last8)) : null
	const sub = `${plural(scored.length, 'test')} scored in ${totD.toFixed(1)} s${skipped ? `; ${skipped} skipped` : ''}${unverified ? `; ${unverified} not verified` : ''}. Score ${S.overall ?? 'unavailable'} against an expected ${S.expected ?? '–'}${avg != null ? `; ${last8.length === 1 ? `last run scored ${avg}` : `your average over the last ${last8.length} runs is ${avg}`}` : ''}.${S.capped === true ? ' A critical finding caps the score at 59.' : ''} The outer ring is every scored test, coloured by grade.`
	const dScore = prev?.overall != null && S.overall != null ? S.overall - prev.overall : null
	const dFind = prevOpen != null ? open - prevOpen : null
	const pass = S.counts?.pass ?? 0
	const fc = runs.map((r) => (r.sev ? SEVERITIES.reduce((n, s) => n + (r.sev[s] || 0), 0) : 0))
	const kpis = [
		[
			'Score',
			`${S.overall ?? '–'}<small>/ ${S.expected ?? '–'} expected</small>`,
			dScore == null
				? prev
					? 'no comparable score'
					: 'first run'
				: `<span class="${dScore >= 0 ? 'up' : 'down'}">${sign(dScore)} vs last run</span>`,
			mini(
				runs.map((r) => r.overall).filter((s) => s != null),
				'var(--admin-acc)',
			),
		],
		[
			'Tests',
			`${pass}<small>/ ${scored.length} passed</small>`,
			`${plural(S.counts?.warn ?? 0, 'warning')} · ${S.counts?.fail ?? 0} failing`,
			mini(
				runs.map((r) => Object.values(r.tests || {}).filter((x) => x && x.score != null && x.score >= 85).length),
				'var(--ok)',
			),
		],
		[
			'Findings',
			`${open}<small>open · ${urgent} urgent</small>`,
			dFind == null ? 'first run' : `<span class="${dFind <= 0 ? 'up' : 'down'}">${sign(dFind)} vs last run</span>`,
			mini(fc, 'var(--poor)'),
		],
		[
			'Run time',
			fmtT(totD),
			totE ? `expected ${fmtT(totE)}` : '',
			mini(
				runs.map((r) => Object.values(r.tests || {}).reduce((n, x) => n + ((x && x.duration) || 0), 0)),
				'var(--info)',
			),
		],
	]
	return `<section class="box sec hero">${burst(D)}<div style="position:relative;z-index:1">
		<h2 class="headline" style="--t:${toneVar(S.overall)}">${head}</h2><div class="muted">${esc(sub)}</div>
		<div class="kpis">${kpis.map((k) => `<div class="box kpi"><div class="k">${k[0]}</div><div class="v tnum">${k[1]}</div><div class="k">${k[2]}</div>${k[3]}</div>`).join('')}</div></div></section>`
}

function radar(D) {
	const A = D.areas
	if (A.length < 3) {
		return `<section class="box sec chart-card"><h2>Shape of your security</h2><div class="desc">Scores by area. The full spider chart needs at least three areas; run the audit on the server for every area.</div>
		<div class="areas">${A.map((x) => `<div class="box area t-${tone(x.s)}"><div class="n"><span>${esc(x.a)}</span><span>exp ${x.e ?? '–'}</span></div><div class="s">${x.s}</div><div class="bar"><i style="width:${x.s}%"></i>${x.e == null ? '' : `<span class="tick" style="left:${x.e}%"></span>`}</div></div>`).join('') || '<div class="muted">No scored areas yet.</div>'}</div></section>`
	}
	const cx = 180
	const cy = 180
	const R = 118
	const n = A.length
	const lo = 40
	const sc = (v) => ((Math.max(lo, v) - lo) / (100 - lo)) * R
	const ang = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / n
	let o = `<defs><radialGradient id="ca-rf"><stop offset="0" stop-color="var(--admin-acc)" stop-opacity=".12"/><stop offset="1" stop-color="var(--admin-acc)" stop-opacity=".42"/></radialGradient></defs>`
	;[60, 70, 80, 90, 100].forEach((v) => {
		o += `<polygon class="ax" points="${A.map((_, i) => P(cx, cy, sc(v), ang(i)).join(',')).join(' ')}" ${v === 100 ? 'stroke="var(--admin-line-strong)"' : ''}/>`
		const [tx, ty] = P(cx, cy, sc(v), -Math.PI / 2 + Math.PI / n)
		o += `<text class="lbl" x="${tx + 3}" y="${ty}" font-size="9.5">${v}</text>`
	})
	A.forEach((_, i) => {
		const [x, y] = P(cx, cy, R, ang(i))
		o += `<line class="ax" x1="${cx}" y1="${cy}" x2="${x}" y2="${y}"/>`
	})
	const poly = (k) =>
		A.map((x, i) =>
			P(cx, cy, sc(x[k]), ang(i))
				.map((v) => v.toFixed(1))
				.join(','),
		).join(' ')
	if (A.every((x) => x.v != null)) o += `<polygon points="${poly('v')}" fill="none" stroke="var(--admin-mut)" stroke-width="1.5"/>`
	o += `<g class="grow"><polygon points="${poly('s')}" fill="url(#ca-rf)" stroke="var(--admin-acc)" stroke-width="2.5" stroke-linejoin="round"/>`
	A.forEach((x, i) => {
		const [px, py] = P(cx, cy, sc(x.s), ang(i))
		o += `<circle cx="${px}" cy="${py}" r="4.5" fill="var(--admin-solid)" stroke="var(--admin-acc)" stroke-width="2.5"><title>${esc(x.a)}: ${x.s} (expected ${x.e ?? '–'})</title></circle>`
	})
	o += '</g>'
	if (A.every((x) => x.e != null))
		o += `<polygon points="${poly('e')}" fill="none" stroke="var(--admin-fg2)" stroke-width="1.5" stroke-dasharray="5 4"/>`
	A.forEach((x, i) => {
		const a = ang(i)
		const [lx, ly] = P(cx, cy, R + 30, a)
		const c = Math.cos(a)
		const anc = Math.abs(c) < 0.2 ? 'middle' : c > 0 ? 'start' : 'end'
		const d = x.e == null ? null : x.s - x.e
		o += `<text x="${lx}" y="${ly - 3}" text-anchor="${anc}" class="lbl-b">${esc(x.a)}</text><text x="${lx}" y="${ly + 12}" text-anchor="${anc}" class="lbl"><tspan font-weight="700" style="fill:${toneVar(x.s)}">${x.s}</tspan>${d == null ? '' : ` · ${d >= 0 ? '+' : ''}${d} vs exp`}</text>`
	})
	return `<section class="box sec chart-card"><h2>Shape of your security</h2><div class="desc">Each spoke is an area. Further out is safer. The scale starts at 40.</div>
		${svg(o, 'viewBox="-40 0 440 370" style="max-width:520px;margin:0 auto"')}
		<div class="keys" style="justify-content:center"><span style="color:var(--admin-acc)"><i class="f"></i>This run</span><span style="color:var(--admin-fg2)"><i class="d"></i>Expected</span><span style="color:var(--admin-mut)"><i></i>Your average</span></div></section>`
}

function trend(D) {
	const { runs, S } = D
	if (runs.some((r) => r.overall == null))
		return '<section class="box sec chart-card"><h2>Score over time</h2><div class="empty">A score is not available for every run.</div></section>'
	const H = runs.map((r) => r.overall)
	const first = H[0]
	const pill =
		runs.length > 1
			? `<span class="pill ${S.overall >= first ? 't-excellent' : 't-bad'}">${sign(S.overall - first)} since ${shortDate(runs[0].ts)}</span>`
			: `<span class="pill plain">First run</span>`
	const W = 640
	const x0 = 34
	const x1 = 572
	const yT = 20
	const yB = 168
	const lo = Math.max(0, Math.min(50, Math.floor((Math.min(...H) - 5) / 10) * 10))
	const hi = 100
	const X = (k) => (runs.length === 1 ? (x0 + x1) / 2 : x0 + (k * (x1 - x0)) / (runs.length - 1))
	const Y = (v) => yB - ((v - lo) / (hi - lo)) * (yB - yT)
	let o = `<defs><linearGradient id="ca-tg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--admin-acc)" stop-opacity=".38"/><stop offset="1" stop-color="var(--admin-acc)" stop-opacity="0"/></linearGradient></defs>`
	;[
		[90, 100, '--ok', 'Excellent'],
		[75, 90, '--info', 'Good'],
		[60, 75, '--fair', 'Fair'],
		[40, 60, '--poor', 'Poor'],
		[0, 40, '--bad', 'Bad'],
	].forEach(([a, b, c, l]) => {
		const A = Math.max(a, lo)
		if (b <= lo) return
		o += `<rect x="${x0}" y="${Y(b)}" width="${x1 - x0}" height="${Y(A) - Y(b)}" fill="var(${c})" opacity=".07"/>`
		if (Y(A) - Y(b) > 12)
			o += `<text x="${x1 + 8}" y="${(Y(A) + Y(b)) / 2 + 4}" class="lbl" font-size="10" style="fill:var(${c})">${l}</text>`
	})
	;[lo, 60, 75, 90, 100]
		.filter((v, i, a) => v >= lo && a.indexOf(v) === i)
		.forEach((v) => (o += `<text x="${x0 - 6}" y="${Y(v) + 4}" text-anchor="end" class="lbl" font-size="10">${v}</text>`))
	if (S.expected != null)
		o += `<line x1="${x0}" x2="${x1}" y1="${Y(S.expected)}" y2="${Y(S.expected)}" stroke="var(--admin-fg2)" stroke-dasharray="5 4" stroke-width="1.3"/>`
	const pts = H.map((v, k) => [X(k), Y(v)])
	if (pts.length > 1) {
		o += `<path d="M${x0},${yB} L${pts.map((p) => p.join(',')).join(' L')} L${x1},${yB}Z" fill="url(#ca-tg)"/>`
		o += `<polyline class="draw" points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="var(--admin-acc)" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round"/>`
	}
	pts.forEach((p, k) => {
		const last = k === pts.length - 1
		o += `<circle cx="${p[0]}" cy="${p[1]}" r="${last ? 6 : 3.2}" fill="${last ? 'var(--admin-acc)' : 'var(--admin-solid)'}" stroke="var(--admin-acc)" stroke-width="2"><title>${shortDate(runs[k].ts)}: ${H[k]}</title></circle>`
	})
	const lp = pts[pts.length - 1]
	// Beside the point, inside the plot (the right margin holds the grade-band labels),
	// on the side the line is not coming from.
	const pp = pts[pts.length - 2]
	const labelBelow = pp ? pp[1] <= lp[1] : S.overall >= 80
	o += `<text x="${lp[0] - 9}" y="${labelBelow ? lp[1] + 22 : lp[1] - 12}" text-anchor="end" class="lbl-b" font-size="15" style="fill:var(--admin-acc)">${S.overall}</text>`
	const cols = ['--bad', '--poor', '--fair', '--info']
	const bw = 22
	const by = 250
	const maxF = Math.max(4, ...runs.map((r) => SEVERITIES.reduce((n, s) => n + ((r.sev && r.sev[s]) || 0), 0)))
	const u = Math.min(4, 60 / maxF)
	runs.forEach((r, k) => {
		let y = by
		SEVERITIES.forEach((s, j) => {
			const c = (r.sev && r.sev[s]) || 0
			if (!c) return
			const h = c * u
			y -= h
			o += `<rect class="rise" style="animation-delay:${k * 40}ms" x="${X(k) - bw / 2}" y="${y}" width="${bw}" height="${Math.max(1, h - 1)}" rx="2" fill="var(${cols[j]})" opacity=".85"><title>${shortDate(r.ts)}: ${c} ${s}</title></rect>`
		})
		if (runs.length <= 12 && (k % 2 === 1 || k === runs.length - 1 || runs.length < 7))
			o += `<text x="${X(k)}" y="${by + 14}" text-anchor="middle" class="lbl" font-size="10">${shortDate(r.ts)}</text>`
	})
	return `<section class="box sec chart-card"><div class="row-h"><div><h2>Score over time</h2><div class="desc">Last ${plural(runs.length, 'run')}, with grade bands behind. Bars show open findings at each run.</div></div>${pill}</div>
		<div class="hscroll"><div>${svg(o, `viewBox="0 0 ${W} 268"`)}</div></div>
		<div class="keys"><span style="color:var(--admin-acc)"><i></i>Score</span><span style="color:var(--admin-fg2)"><i class="d"></i>Expected ${S.expected ?? '–'}</span><span style="color:var(--bad)"><i class="f"></i>Critical</span><span style="color:var(--poor)"><i class="f"></i>High</span><span style="color:var(--fair)"><i class="f"></i>Medium</span><span style="color:var(--info)"><i class="f"></i>Low</span></div></section>`
}

function explainOf(f) {
	if (Array.isArray(f.explain) && f.explain.length) return f.explain
	return [f.detail || 'No more detail for this one.']
}

function stepsOf(f) {
	if (Array.isArray(f.steps) && f.steps.length) return f.steps
	return f.fix ? [f.fix] : []
}

function findingHtml(f, i) {
	const facts = Object.entries(record(f.facts))
	const cmd = f.cmd || ''
	return `<div class="find sv-${esc(f.severity)}${i === 0 ? ' open' : ''}" data-i="${i}" data-test="${esc(f.testId || '')}">
		<button class="find-h" type="button" data-act="toggle"><span class="pill sv-${esc(f.severity)}">${esc(f.severity)}</span><b>${esc(f.title)}</b><span class="src">${esc(f.test)}</span><svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg></button>
		<div class="find-b">
			${facts.length ? `<div class="facts">${facts.map(([k, v]) => `<span>${esc(k.replace(/_/g, ' '))} <b>${esc(v)}</b></span>`).join('')}</div>` : ''}
			<div class="answer-tabs" role="tablist"><button type="button" aria-selected="true" data-act="tab" data-t="0">What it means</button><button type="button" aria-selected="false" data-act="tab" data-t="1">Fix it yourself</button><button type="button" aria-selected="false" data-act="tab" data-t="2">Ask your clanker</button></div>
			<div class="ans on">${explainOf(f)
				.map((p) => `<p>${esc(p)}</p>`)
				.join('')}</div>
			<div class="ans">${
				stepsOf(f).length
					? `<ol>${stepsOf(f)
							.map((s) => `<li>${esc(s)}</li>`)
							.join('')}</ol>`
					: ''
			}${cmd ? `<div class="code"><span>${esc(cmd)}</span><button type="button" class="copy" data-act="copy">Copy</button></div>` : ''}</div>
			<div class="ans"><p class="muted" style="font-size:12.5px">Paste this into your clanker. It asks for your approval before changing anything.</p><div class="code prompt"><span>${esc(f.prompt || '').replace(/\n/g, '<br>')}</span><button type="button" class="copy" data-act="copy">Copy</button></div></div>
		</div></div>`
}

function needsYou(D) {
	const F = D.findings
	const c = (pred) => F.filter(pred).length
	const segs = [
		['all', `All ${F.length}`],
		['urgent', `Urgent ${c((f) => f.severity === 'critical' || f.severity === 'high')}`],
		['medium', `Medium ${c((f) => f.severity === 'medium')}`],
		['low', `Low ${c((f) => f.severity === 'low')}`],
	]
	return `<section class="box sec"><div class="row-h"><div><h2>Needs you</h2><div class="desc">Most serious first. Each one has the answer: what it means, how to fix it, or a prompt you can hand to your clanker. Nothing changes until you act.</div></div>
		${F.length ? `<div class="seg" data-role="fseg">${segs.map(([k, l], i) => `<button type="button" aria-pressed="${i === 0}" data-act="filter" data-f="${k}">${l}</button>`).join('')}</div>` : ''}</div>
		<div data-role="findings">${F.length ? F.map(findingHtml).join('') : `<div class="empty">No open findings in this run. See Every test for coverage.</div>`}</div></section>`
}

function donutWater(D) {
	const { S, open, prevOpen, fixed, added } = D
	const sev = S.severities || {}
	const c = [
		['Critical', sev.critical || 0, '--bad'],
		['High', sev.high || 0, '--poor'],
		['Medium', sev.medium || 0, '--fair'],
		['Low', sev.low || 0, '--info'],
	]
	const tot = c.reduce((n, x) => n + x[1], 0)
	let a = -Math.PI / 2
	let o = `<circle cx="95" cy="95" r="70" fill="none" stroke="var(--admin-line)" stroke-width="26"/>`
	c.forEach(([l, n, col]) => {
		if (!n) return
		const b = a + (n / tot) * 2 * Math.PI
		o += `<path d="${arc(95, 95, 70, a + 0.03, Math.max(a + 0.04, b - 0.03))}" fill="none" stroke="var(${col})" stroke-width="26"><title>${l}: ${n}</title></path>`
		const [tx, ty] = P(95, 95, 70, (a + b) / 2)
		o += `<text x="${tx}" y="${ty + 4}" text-anchor="middle" font-size="12" font-weight="800" fill="#fff">${n}</text>`
		a = b
	})
	o += `<text x="95" y="96" text-anchor="middle" font-size="34" font-weight="800" style="fill:var(--admin-fg)">${tot}</text><text x="95" y="116" text-anchor="middle" class="lbl">open findings</text>`
	const donut = `<div class="donut">${svg(o, 'viewBox="0 0 190 190"')}<div class="keys" style="justify-content:center">${c.map((x) => `<span style="color:var(${x[2]})"><i class="f"></i><b style="color:var(--admin-fg2)">${x[0]} ${x[1]}</b></span>`).join('')}</div></div>`
	let water
	if (prevOpen == null || fixed == null) {
		water = `<div class="empty">The waterfall of fixed and new findings appears after the next run.</div>`
	} else {
		const mid = prevOpen - fixed
		const steps = [
			['Last run', 0, prevOpen, '--admin-mut', String(prevOpen)],
			['Fixed', mid, prevOpen, '--ok', fixed ? `−${fixed}` : '0'],
			['New', mid, mid + added, '--poor', added ? `+${added}` : '0'],
			['Now', 0, open, '--admin-acc', String(open)],
		]
		const top = Math.max(4, prevOpen, mid + added, open)
		const Wd = 300
		const bw = 50
		const Y = (v) => 170 - (v / top) * 144
		let w = ''
		const ticks = [0, Math.round(top / 3), Math.round((2 * top) / 3), top]
		ticks
			.filter((v, i, a) => a.indexOf(v) === i)
			.forEach(
				(v) =>
					(w += `<line x1="20" x2="${Wd}" y1="${Y(v)}" y2="${Y(v)}" class="ax"/><text x="14" y="${Y(v) + 4}" text-anchor="end" class="lbl" font-size="10">${v}</text>`),
			)
		steps.forEach(([l, lo, hi, col, t], i) => {
			const x = 34 + i * 68
			const h = Math.max(2, Y(lo) - Y(hi))
			w += `<rect class="rise" style="animation-delay:${i * 120}ms" x="${x}" y="${Y(hi)}" width="${bw}" height="${h}" rx="5" fill="var(${col})" opacity="${col === '--admin-mut' ? 0.45 : 0.9}"/><text x="${x + bw / 2}" y="${Y(hi) - 6}" text-anchor="middle" class="lbl-b">${t}</text><text x="${x + bw / 2}" y="188" text-anchor="middle" class="lbl">${l}</text>`
		})
		water = svg(w, `viewBox="0 0 ${Wd} 196"`)
	}
	return `<section class="box sec chart-card"><h2>Findings: what changed</h2><div class="desc">How many are open, how serious, and how you got here from last run.</div>
		<div class="fgrid">${donut}<div>${water}</div></div></section>`
}

function heat(D) {
	const { runs, areas } = D
	if (!areas.length) return ''
	const R = runs.slice(-12)
	const old = (k) => (R.length > 6 && k < R.length - 6 ? ' old' : '')
	let o =
		`<div></div>` +
		R.map((r, k) => `<div class="h${old(k)}">${k % 2 === (R.length - 1) % 2 ? shortDate(r.ts).replace(' ', '<br>') : ''}</div>`).join('') +
		`<div class="h">Δ</div>`
	areas.forEach((x) => {
		o += `<div class="n" title="${esc(x.a)}">${esc(x.a)}</div>`
		R.forEach((r, k) => {
			const v = r.categories ? r.categories[x.a] : null
			o +=
				v == null
					? `<div class="c t-skip${old(k)}" style="--p:10%">–</div>`
					: `<div class="c t-${tone(v)}${k === R.length - 1 ? ' now' : ''}${old(k)}" style="--p:${Math.round(14 + ((Math.max(35, v) - 35) / 65) * 40)}%" title="${esc(x.a)} · ${shortDate(r.ts)}: ${v}">${v}</div>`
		})
		const d = x.last == null ? null : x.s - x.last
		o += `<div class="d" style="color:${d == null || d === 0 ? 'var(--admin-mut)' : d > 0 ? 'var(--ok)' : 'var(--bad)'}">${d == null ? '–' : d > 0 ? '+' + d : d}</div>`
	})
	return `<section class="box sec"><h2>Every area, every run</h2><div class="desc">Darker means safer. The outlined column is this run; Δ is the change since last run.</div>
		<div class="heat" style="--cols:${R.length};--colsm:${Math.min(6, R.length)}">${o}</div></section>`
}

function slope(D) {
	const m = D.results
		.filter((r) => r.score != null && r.previous != null && r.score !== r.previous)
		.map((r) => ({ n: r.name, now: r.score, was: r.previous, d: r.score - r.previous }))
		.sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
		.slice(0, 6)
		.sort((a, b) => b.d - a.d)
	const body = !m.length
		? `<div class="empty">${D.prev ? 'No test changed score since last run.' : 'Changes appear after the next run.'}</div>`
		: (() => {
				const lo = Math.max(0, Math.min(...m.map((x) => Math.min(x.was, x.now))) - 4)
				const hi = 100
				const Y = (v) => 22 + ((hi - v) / (hi - lo || 1)) * 190
				const xl = 150
				const xr = 250
				let o = `<text x="${xl}" y="10" text-anchor="middle" class="lbl" font-weight="650">Last run</text><text x="${xr}" y="10" text-anchor="middle" class="lbl" font-weight="650">This run</text><line x1="${xl}" x2="${xl}" y1="14" y2="218" class="ax"/><line x1="${xr}" x2="${xr}" y1="14" y2="218" class="ax"/>`
				const used = { l: [], r: [] }
				const place = (arr, y) => {
					while (arr.some((v) => Math.abs(v - y) < 13)) y += 13
					arr.push(y)
					return y
				}
				m.forEach((x) => {
					const c = x.d > 0 ? '--ok' : '--bad'
					const y1 = Y(x.was)
					const y2 = Y(x.now)
					o += `<line x1="${xl}" y1="${y1}" x2="${xr}" y2="${y2}" stroke="var(${c})" stroke-width="2.5" opacity=".85"/><circle cx="${xl}" cy="${y1}" r="4" fill="var(${c})"/><circle cx="${xr}" cy="${y2}" r="4" fill="var(${c})"/>`
					const ly = place(used.l, y1)
					const ry = place(used.r, y2)
					o += `<text x="${xl - 10}" y="${ly + 4}" text-anchor="end" class="lbl" font-size="11">${esc(x.n)} <tspan font-weight="700" style="fill:var(--admin-fg2)">${x.was}</tspan></text><text x="${xr + 10}" y="${ry + 4}" class="lbl" font-size="11"><tspan font-weight="700" style="fill:var(${c})">${x.now}</tspan> ${x.d > 0 ? '+' : ''}${x.d}</text>`
				})
				return `<div class="hscroll"><div class="slope">${svg(o, 'viewBox="0 0 420 226" style="max-width:560px"')}</div></div>`
			})()
	return `<section class="box sec chart-card"><h2>Biggest moves</h2><div class="desc">The tests that changed most since last run.</div>${body}</section>`
}

function threatGroup(D) {
	const g = D.report.threat_group
	if (!g) {
		return `<section class="box sec"><div class="row-h"><div><h2>Threat group</h2><div class="desc">Clankers sharing what they find, so every shop learns from each new threat.</div></div><span class="pill plain">Coming next</span></div>
			<div class="stat-row"><div><b>${D.results.length}</b>checks built in</div><div><b>${D.report.version ? esc(D.report.version) : '–'}</b>audit version</div><div><b>0</b>data shared</div></div>
			<p class="muted" style="font-size:13px;margin:6px 0 0">This shop hasn't joined a group. When the group launches, new threats arrive as signed Nostr notes and become checks here only after you approve them. Nothing from this report leaves your server.</p></section>`
	}
	return `<section class="box sec"><h2>Threat group</h2><div class="desc">${esc(g.summary || '')}</div></section>`
}

function timeWent(D) {
	const { results, totD, totE } = D
	const ran = results.filter((r) => r.score != null)
	if (!ran.length) return ''
	const quick = ran.filter((r) => r.duration < 1.5)
	const slow = ran.filter((r) => r.duration >= 1.5)
	const order = [...quick, ...slow]
	const stack = order
		.map(
			(r) =>
				`<div style="flex:${Math.max(r.duration, 0.01)};--k:var(${AREAS.includes(r.category) ? AREA_COLOUR[r.category] : '--c1'})" title="${esc(r.name)}: ${fmtT(r.duration)}"></div>`,
		)
		.join('')
	const qd = quick.reduce((n, r) => n + r.duration, 0)
	const labels = `<div class="stack-l">${quick.length ? `<span style="flex:${Math.max(qd, 0.01)}">${plural(quick.length, 'quick test')}<br><b>${fmtT(qd)}</b></span>` : ''}${slow.map((r) => `<span style="flex:${r.duration}">${esc(r.name)}<br><b>${fmtT(r.duration)}</b></span>`).join('')}</div>`
	const keys = AREAS.filter((a) => ran.some((r) => r.category === a))
		.map((a) => `<span style="color:var(${AREA_COLOUR[a]})"><i class="f"></i><span style="color:var(--admin-fg2)">${esc(a)}</span></span>`)
		.join('')
	const speed = ran
		.map((r) => {
			const ratio = r.duration / Math.max(r.expected_duration || 0.05, 0.05)
			const p = Math.max(-1, Math.min(1, Math.log2(ratio))) * 50
			const fast = ratio < 1
			return `<div class="dv"><span class="nm" title="${esc(r.name)}">${esc(r.name)}</span><span class="tr"><i style="${fast ? `right:50%;width:${-p}%;background:var(--ok)` : `left:50%;width:${p}%;background:var(--poor)`}"></i></span><span class="v" style="color:${fast ? 'var(--ok)' : ratio > 1.25 ? 'var(--poor)' : 'var(--admin-fg2)'}">${ratio < 1 ? '−' : '+'}${Math.abs(Math.round((ratio - 1) * 100))}%</span></div>`
		})
		.join('')
	const diff = totE - totD
	return `<section class="box sec"><div class="row-h"><div><h2>Where the time went</h2><div class="desc">${totD.toFixed(1)} s in total${totE ? `, ${Math.abs(diff).toFixed(1)} s ${diff >= 0 ? 'under' : 'over'} the expected ${totE.toFixed(1)} s` : ''}. Each block is one test, sized by time and coloured by area.</div></div><div class="keys">${keys}</div></div>
		<div class="stack">${stack}</div>${labels}
		<div class="muted" style="font-size:12px;margin-top:12px">Speed against expected · left is faster, right is slower</div>
		<div class="div-list">${speed}</div></section>`
}

function tspark(D, r) {
	const vals = D.runs.map((x) => (x.tests && x.tests[r.id] ? x.tests[r.id].score : null)).filter((v) => v != null)
	if (vals.length < 2) return `<span class="muted" style="font-size:12px">–</span>`
	const mn = Math.min(...vals) - 3
	const mx = Math.max(...vals) + 3
	const w = 92
	const h = 28
	const pts = vals.map((x, k) => [
		((k / (vals.length - 1)) * (w - 6) + 3).toFixed(1),
		(h - 3 - ((x - mn) / (mx - mn || 1)) * (h - 6)).toFixed(1),
	])
	const c = toneVar(r.score)
	const l = pts[pts.length - 1]
	return `<svg class="tsp" viewBox="0 0 ${w} ${h}"><polyline points="${pts.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${c}" stroke-width="1.8" stroke-linejoin="round"/><circle cx="${l[0]}" cy="${l[1]}" r="3" fill="${c}"/></svg>`
}

function testsTable(D) {
	const cls = (v) => (/^Above|^Faster/.test(v) ? 't-excellent' : /^Below|^Slower/.test(v) ? 't-bad' : 'plain')
	const rows = D.results
		.map((r, i) => {
			const s = r.score
			const tn = tone(s)
			const time = `${fmtT(r.duration || 0)} <span class="muted">/ ${fmtT(r.expected_duration || 0)}</span>`
			const score =
				s == null
					? `<span class="muted">–</span>`
					: `<div class="scorecell t-${tn}"><b class="tnum">${s}</b><div class="bar"><i style="width:${s}%"></i>${r.expected_score == null ? '' : `<span class="tick" style="left:${r.expected_score}%"></span>`}${r.average != null ? `<span class="avg" style="left:${r.average}%"></span>` : ''}</div></div>`
			const compared =
				s == null
					? `<span class="pill plain">${esc(r.skip_reason || (r.unverified ? 'No valid result' : 'Skipped'))}</span>`
					: [text(r.vs_expected), text(r.vs_average), text(r.speed).replace(' than expected', '')]
							.filter(Boolean)
							.map((v) => `<span class="pill ${cls(v)}">${esc(v)}</span>`)
							.join('')
			const metrics = Object.entries(record(r.metrics))
				.map(([k, v]) => `<div>${esc(k)}<b>${esc(v)}</b></div>`)
				.join('')
			return `<tr class="r" data-act="row" data-x="${i}" data-test="${esc(r.id)}"><td class="nm"><b>${esc(r.name)}</b><span>${esc(r.category)}</span></td><td class="hide-m">${esc(r.type)}</td>
				<td class="hide-m" style="white-space:nowrap"><span class="pips">${[1, 2, 3, 4, 5].map((k) => `<i class="${k <= r.intensity ? 'on' : ''}"></i>`).join('')}</span>${INTENSITY[r.intensity] || ''}</td>
				<td class="hide-m tnum" style="white-space:nowrap">${time}</td><td>${score}</td><td class="hide-m">${s == null ? '' : tspark(D, r)}</td><td><span class="pill t-${tn}">${r.unverified ? 'Not verified' : gradeName(s)}</span></td>
				<td class="hide-m"><div style="display:flex;gap:5px;flex-wrap:wrap">${compared}</div></td></tr>
				<tr class="x" data-x="${i}"><td colspan="8"><div>${esc(r.purpose)}</div><div class="kv"><div>Expected score<b>${r.expected_score ?? '–'}</b></div><div>Your average<b>${r.average ?? '–'}</b></div><div>Last run<b>${r.previous ?? '–'}</b></div><div>Intensity<b>${INTENSITY[r.intensity] || '–'}</b></div><div>Findings<b>${(r.findings || []).filter((f) => f.severity !== 'info').length}</b></div>${metrics}</div></td></tr>`
		})
		.join('')
	return `<section class="box sec"><div class="row-h"><div><h2>Every test</h2><div class="desc">Name, type, intensity, purpose, time, score and how it compares. Click a row for details.</div></div>
		<div class="legend"><span>▮ score</span><span>│ expected</span><span>◇ your average</span></div></div>
		<div style="overflow-x:auto"><table class="tbl"><thead><tr><th>Test</th><th class="hide-m">Type</th><th class="hide-m">Intensity</th><th class="hide-m">Time</th><th>Score</th><th class="hide-m">Trend</th><th>Grade</th><th class="hide-m">Compared</th></tr></thead><tbody>${rows}</tbody></table></div></section>`
}

/* ------------------------------------------------------------------ entry */

/**
 * Render a report into `root`. Returns a cleanup function.
 * @param {HTMLElement} root
 * @param {object} report the JSON `security_audit.py` writes
 * @param {{ onCopy?: (text: string) => void }} [options]
 */
export function renderReport(root, report, options = {}) {
	const D = deriveReport(report)
	root.classList.add('ca')
	root.innerHTML = [
		hero(D),
		`<div class="split r">${radar(D)}${trend(D)}</div>`,
		needsYou(D),
		`<div class="split">${donutWater(D)}${heat(D) || threatGroup(D)}</div>`,
		`<div class="split r">${slope(D)}${heat(D) ? threatGroup(D) : ''}</div>`,
		timeWent(D),
		testsTable(D),
	].join('')

	const onClick = (e) => {
		const el = e.target?.closest?.('[data-act]')
		if (!el || !root.contains(el)) return
		const act = el.getAttribute('data-act')
		if (act === 'toggle') el.parentNode.classList.toggle('open')
		else if (act === 'tab') {
			const fb = el.closest('.find-b')
			const t = Number(el.getAttribute('data-t'))
			fb.querySelectorAll('.answer-tabs button').forEach((x, j) => x.setAttribute('aria-selected', String(j === t)))
			fb.querySelectorAll('.ans').forEach((x, j) => x.classList.toggle('on', j === t))
		} else if (act === 'copy') {
			const text = el.previousElementSibling.innerText
			if (options.onCopy) options.onCopy(text)
			else if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {})
			el.textContent = 'Copied'
			setTimeout(() => (el.textContent = 'Copy'), 1400)
		} else if (act === 'filter') {
			const f = el.getAttribute('data-f')
			el.parentNode.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === el)))
			const list = D.findings.filter(
				(x) => f === 'all' || (f === 'urgent' ? x.severity === 'critical' || x.severity === 'high' : x.severity === f),
			)
			root.querySelector('[data-role=findings]').innerHTML = list.length
				? list.map(findingHtml).join('')
				: `<div class="empty">None at this level.</div>`
		} else if (act === 'row') {
			const index = el.getAttribute('data-x')
			if (!/^\d+$/.test(index ?? '')) return
			const x = root.querySelector(`tr.x[data-x="${index}"]`)
			if (x) x.classList.toggle('on')
		}
	}
	root.addEventListener('click', onClick)
	return () => root.removeEventListener('click', onClick)
}
