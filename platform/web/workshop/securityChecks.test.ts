import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHECKS, CHECKS_VERSION } from '@platform/extensions/security-audit/checks'
import { SECURITY_AUDIT_VERSION } from '@platform/extensions/security-audit/manifest'
import {
	attackUrl,
	checkGroups,
	checksSummary,
	formatDuration,
	KIND_META,
	KIND_ORDER,
	kindCountText,
	liveAnnouncement,
	liveRun,
	OUTSIDE_TITLE,
	resultsById,
	rowState,
	stateLabel,
	checkRowId,
	dotTone,
	teaserStrips,
} from './securityChecks'
import type { RunProgress } from './securityProgress'

const sample = () =>
	JSON.parse(
		readFileSync(join(import.meta.dir, '../../extensions/security-audit/report/__fixtures__/security-audit-sample.json'), 'utf8'),
	) as Record<string, unknown>

function progress(over: Partial<RunProgress> = {}): RunProgress {
	return {
		runId: 'r',
		state: 'running',
		startedAt: 1,
		updatedAt: 2,
		total: 16,
		done: 2,
		currentId: 'egress',
		currentName: 'Outbound traffic',
		completedIds: ['ports', 'firewall'],
		stale: false,
		...over,
	}
}

describe('the catalog from the scanner (checks.json)', () => {
	test('is the same version as the plugin', () => {
		expect(CHECKS_VERSION).toBe(SECURITY_AUDIT_VERSION)
	})
	test('every check has a kind the page can label, a purpose and an area', () => {
		expect(CHECKS.length).toBe(16)
		for (const c of CHECKS) {
			expect(KIND_META[c.kind]).toBeDefined()
			expect(KIND_ORDER).toContain(c.kind)
			expect(c.purpose.length).toBeGreaterThan(10)
			expect(c.area.length).toBeGreaterThan(0)
		}
	})
	test('the outside-in checks are TLS, web and Nostr', () => {
		expect(CHECKS.filter((c) => c.outside).map((c) => c.id)).toEqual(['nostr', 'tls', 'web'])
	})
})

describe('groups', () => {
	test('before any run: every area in the report order, then the outside checks, nothing run yet', () => {
		const groups = checkGroups({ full: null, outside: null, fullLive: null, outsideLive: null })
		expect(groups.map((g) => g.title)).toEqual(['Host', 'Network', 'Software', 'Keys & money', 'Nostr', 'Web', 'Resilience', OUTSIDE_TITLE])
		expect(groups.at(-1)!.rows.every((r) => r.source === 'outside')).toBe(true)
		expect(groups.flatMap((g) => g.rows).every((r) => r.state.kind === 'none')).toBe(true)
		expect(groups.slice(0, -1).flatMap((g) => g.rows).length).toBe(16)
	})
	test('status, score, duration and open findings come from the matching report', () => {
		const report = sample()
		const groups = checkGroups({ full: report, outside: null, fullLive: null, outsideLive: null })
		const rows = new Map(groups.filter((g) => g.source === 'full').flatMap((g) => g.rows.map((r) => [r.check.id, r.state])))
		const results = report.results as {
			id: string
			status: string
			score: number | null
			duration: number
			findings: { severity: string }[]
		}[]
		for (const r of results) {
			const state = rows.get(r.id)
			expect(state).toMatchObject({ kind: 'result', status: r.status, score: r.score, duration: r.duration })
			if (state?.kind === 'result') expect(state.findings).toBe(r.findings.filter((f) => f.severity !== 'info').length)
		}
		// the outside group reads the outside report only
		expect(groups.at(-1)!.rows.every((r) => r.state.kind === 'none')).toBe(true)
	})
	test('a test a report doesn\u2019t have stays "not run yet"; junk results are ignored', () => {
		const states = resultsById({
			results: [{ id: 'ports', status: 'pass', score: 100, duration: 0.4 }, { id: 'x', status: 'boom' }, null, 7],
		})
		expect([...states.keys()]).toEqual(['ports'])
		expect(rowState('disk', states, null)).toEqual({ kind: 'none' })
		expect(resultsById({ results: 'nope' }).size).toBe(0)
		expect(resultsById(null).size).toBe(0)
	})
})

describe('live', () => {
	test('done, running and waiting from completed ids, not from the order', () => {
		const live = liveRun(
			{ kind: 'running', since: 1, done: 2, total: 16, name: 'Outbound traffic' },
			progress({ completedIds: ['firewall', 'disk'] }),
		)
		const empty = new Map()
		expect(rowState('firewall', empty, live)).toEqual({ kind: 'live', live: 'done' })
		expect(rowState('disk', empty, live)).toEqual({ kind: 'live', live: 'done' })
		expect(rowState('egress', empty, live)).toEqual({ kind: 'live', live: 'running' })
		expect(rowState('ports', empty, live)).toEqual({ kind: 'live', live: 'waiting' })
	})
	test('an older server without completed ids: only the running one is known', () => {
		const live = liveRun({ kind: 'running', since: 1, done: 2, total: 16, name: null }, progress({ completedIds: undefined }))
		expect(live?.completed.size).toBe(0)
		expect(rowState('egress', new Map(), live)).toEqual({ kind: 'live', live: 'running' })
	})
	test('waiting for the timer or starting: every row waits; no run: the report shows', () => {
		expect(rowState('ports', new Map(), liveRun({ kind: 'waiting', since: 1 }, null))).toEqual({ kind: 'live', live: 'waiting' })
		expect(rowState('tls', new Map(), liveRun({ kind: 'starting', since: 1 }, progress()))).toEqual({ kind: 'live', live: 'waiting' })
		expect(liveRun(null, progress())).toBeNull()
	})
	test('a live server run leaves the outside group on its own report, and the other way round', () => {
		const outside = { results: [{ id: 'tls', status: 'warn', score: 80, duration: 1 }] }
		const groups = checkGroups({
			full: null,
			outside,
			fullLive: liveRun({ kind: 'running', since: 1, done: 0, total: 16, name: null }, progress({ currentId: 'tls', completedIds: [] })),
			outsideLive: null,
		})
		const web = groups.find((g) => g.title === 'Web')!.rows.find((r) => r.check.id === 'tls')!
		const out = groups.at(-1)!.rows.find((r) => r.check.id === 'tls')!
		expect(web.state).toEqual({ kind: 'live', live: 'running' })
		expect(out.state).toMatchObject({ kind: 'result', status: 'warn' })
	})
})

describe('summary', () => {
	test('counts by kind over the server checks, most telling first, and by status', () => {
		const s = checksSummary(checkGroups({ full: sample(), outside: null, fullLive: null, outsideLive: null }))
		expect(s.total).toBe(16)
		expect(s.outside).toBe(3)
		expect(s.kinds.reduce((n, k) => n + k.count, 0)).toBe(16)
		expect(s.kinds[0]).toEqual({ kind: 'exposure', count: 3 })
		const results = sample().results as { status: string }[]
		expect(s.statuses).toEqual({
			pass: results.filter((r) => r.status === 'pass').length,
			warn: results.filter((r) => r.status === 'warn').length,
			fail: results.filter((r) => r.status === 'fail').length,
			skip: results.filter((r) => r.status === 'skip').length,
		})
		expect(s.outsideStatuses).toBeNull()
		expect(s.live).toBeNull()
	})
	test('outside-only sites count the outside report; nothing before any run', () => {
		const outside = {
			results: [
				{ id: 'tls', status: 'pass' },
				{ id: 'web', status: 'fail' },
			],
		}
		expect(checksSummary(checkGroups({ full: null, outside, fullLive: null, outsideLive: null })).statuses).toEqual({
			pass: 1,
			warn: 0,
			fail: 1,
			skip: 0,
		})
		expect(checksSummary(checkGroups({ full: null, outside: null, fullLive: null, outsideLive: null })).statuses).toBeNull()
	})
	test('during a server run: live counts, not the outside report’s results', () => {
		const outside = { results: [{ id: 'tls', status: 'pass' }] }
		const s = checksSummary(
			checkGroups({
				full: sample(),
				outside,
				fullLive: liveRun({ kind: 'running', since: 1, done: 2, total: 16, name: null }, progress()),
				outsideLive: null,
			}),
		)
		expect(s.statuses).toBeNull()
		expect(s.live).toEqual({ done: 2, running: 1, waiting: 13 })
		expect(s.fullStatuses).toBeNull()
		expect(s.outsideStatuses).toEqual({ pass: 1, warn: 0, fail: 0, skip: 0 })
	})
	test('kind counts read naturally', () => {
		expect(kindCountText('exposure', 3)).toBe('3 exposure probes')
		expect(kindCountText('exposure', 1)).toBe('1 exposure probe')
		expect(kindCountText('privacy', 2)).toBe('2 privacy')
		expect(kindCountText('config', 3)).toBe('3 config reviews')
	})
})

describe('small text', () => {
	test('durations', () => {
		expect(formatDuration(0.412)).toBe('0.4 s')
		expect(formatDuration(12.3)).toBe('12 s')
		expect(formatDuration(75)).toBe('1:15')
		expect(formatDuration(null)).toBe('')
		expect(formatDuration(-1)).toBe('')
	})
	test('ATT&CK links only for technique ids', () => {
		expect(attackUrl('T1190')).toBe('https://attack.mitre.org/techniques/T1190/')
		expect(attackUrl('T1070.002')).toBe('https://attack.mitre.org/techniques/T1070/002/')
		expect(attackUrl('M1037')).toBeNull()
		expect(attackUrl('T1190"><script>')).toBeNull()
	})
	test('state labels', () => {
		expect(stateLabel({ kind: 'none' })).toBe('Not run yet')
		expect(stateLabel({ kind: 'live', live: 'running' })).toBe('Checking')
		expect(stateLabel({ kind: 'result', status: 'skip', score: null, duration: 0, findings: 0, skipReason: 'not root' })).toBe('Skipped')
	})
	test('the live region speaks at the start and end of a run only', () => {
		expect(liveAnnouncement('Server audit', false, true, null)).toBe('Server audit started.')
		expect(liveAnnouncement('Server audit', true, true, null)).toBeNull()
		expect(liveAnnouncement('Server audit', false, false, null)).toBeNull()
		expect(liveAnnouncement('Server audit', true, false, { pass: 12, warn: 3, fail: 1, skip: 0 })).toBe(
			'Server audit finished: 12 passed, 3 with warnings, 1 failed.',
		)
	})
})

describe('teaser strips', () => {
	test('one line per group, a dot per check in order, with results', () => {
		const groups = checkGroups({ full: sample(), outside: null, fullLive: null, outsideLive: null })
		const strips = teaserStrips(groups)
		expect(strips.map((s) => s.title)).toEqual(groups.map((g) => g.title))
		expect(strips.map((s) => s.dots.map((d) => d.id))).toEqual(groups.map((g) => g.rows.map((r) => r.check.id)))
		const results = sample().results as { id: string; status: string; score: number | null; name: string }[]
		const dots = new Map(strips.filter((s) => s.source === 'full').flatMap((s) => s.dots.map((d) => [d.id, d])))
		for (const r of results) {
			expect(dots.get(r.id)!.tone).toBe(r.status as never)
			if (r.score != null) expect(dots.get(r.id)!.label).toEndWith(`, ${r.score}`)
		}
		expect(strips.at(-1)!.dots.every((d) => d.source === 'outside' && d.tone === 'none')).toBe(true)
		expect(strips.at(-1)!.dots[0].label).toBe('Nostr identity watch: Not run yet')
	})
	test('live during a run: done, running, waiting', () => {
		const groups = checkGroups({
			full: sample(),
			outside: null,
			fullLive: liveRun({ kind: 'running', since: 1, done: 2, total: 16, name: null }, progress()),
			outsideLive: null,
		})
		const net = teaserStrips(groups).find((s) => s.title === 'Network')!
		expect(net.dots.map((d) => [d.id, d.tone])).toEqual([
			['ports', 'done'],
			['firewall', 'done'],
			['egress', 'running'],
		])
		expect(net.dots[2].label).toBe('Outbound traffic: Checking')
	})
	test('dot tones and row ids', () => {
		expect(dotTone({ kind: 'none' })).toBe('none')
		expect(dotTone({ kind: 'live', live: 'waiting' })).toBe('waiting')
		expect(dotTone({ kind: 'result', status: 'fail', score: 40, duration: 1, findings: 2, skipReason: null })).toBe('fail')
		expect(checkRowId('outside', 'tls')).toBe('security-check-outside-tls')
	})
})
