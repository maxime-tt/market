/**
 * "What we check" on the Security page (scanner 1.4.1): every check the
 * Security Audit runs, grouped by area, with its status from the last report
 * or, while a run is going, whether it is done, running or waiting.
 *
 * Pure functions so the rules are testable without React. The list itself
 * comes from the scanner (checks.json), so it shows before any run.
 */

import { AREAS, CHECKS, type CheckInfo, type CheckKind } from '@platform/extensions/security-audit/checks'
import type { Phase, RunProgress } from '@platform/web/workshop/securityProgress'
import { attackUrl as markdownAttackUrl } from '@platform/extensions/security-audit/report/markdown.js'

export type ResultStatus = 'pass' | 'warn' | 'fail' | 'skip'

/** Where a row's check runs: in the server audit, or in the outside-in check. */
export type CheckSource = 'full' | 'outside'

export type RowState =
	| { kind: 'result'; status: ResultStatus; score: number | null; duration: number | null; findings: number; skipReason: string | null }
	| { kind: 'live'; live: 'done' | 'running' | 'waiting' }
	| { kind: 'none' }

export interface CheckRow {
	check: CheckInfo
	source: CheckSource
	state: RowState
}

export interface CheckGroup {
	/** An area name, or "From outside". */
	title: string
	source: CheckSource
	rows: CheckRow[]
}

/** The kind chip: a short label and what it means (for the chip's title). */
export const KIND_META: Record<CheckKind, { label: string; plural: string; hint: string }> = {
	exposure: { label: 'Exposure probe', plural: 'exposure probes', hint: 'A live probe of what an attacker can see or reach' },
	config: { label: 'Config review', plural: 'config reviews', hint: 'Reads settings and checks them' },
	integrity: { label: 'Integrity', plural: 'integrity', hint: 'Compares with what you accepted or published before' },
	security: { label: 'Security', plural: 'security', hint: 'Looks for known flaws, missing patches or hidden footholds' },
	privacy: { label: 'Privacy', plural: 'privacy', hint: 'What leaves the machine, and to whom' },
	resilience: { label: 'Resilience', plural: 'resilience', hint: 'Whether you can recover and keep running' },
}

/** Most telling first: the header chips and nothing else depend on this order. */
export const KIND_ORDER: CheckKind[] = ['exposure', 'security', 'privacy', 'integrity', 'config', 'resilience']

export const OUTSIDE_TITLE = 'From outside'

/** The bits of a report this list reads (a report from any scanner version). */
export type ReportLike = Record<string, unknown>

interface ResultLike {
	id?: unknown
	status?: unknown
	score?: unknown
	duration?: unknown
	findings?: unknown
	skip_reason?: unknown
}

const STATUSES: ResultStatus[] = ['pass', 'warn', 'fail', 'skip']

/** A report's results by test id, reduced to what a row shows. */
export function resultsById(report: ReportLike | null | undefined): Map<string, Extract<RowState, { kind: 'result' }>> {
	const out = new Map<string, Extract<RowState, { kind: 'result' }>>()
	if (!report || !Array.isArray(report.results)) return out
	for (const raw of report.results as ResultLike[]) {
		if (!raw || typeof raw.id !== 'string' || !STATUSES.includes(raw.status as ResultStatus)) continue
		const findings = Array.isArray(raw.findings)
			? raw.findings.filter((f) => f && typeof f === 'object' && (f as { severity?: unknown }).severity !== 'info').length
			: 0
		out.set(raw.id, {
			kind: 'result',
			status: raw.status as ResultStatus,
			score: typeof raw.score === 'number' ? raw.score : null,
			duration: typeof raw.duration === 'number' ? raw.duration : null,
			findings,
			skipReason: typeof raw.skip_reason === 'string' ? raw.skip_reason : null,
		})
	}
	return out
}

/** What a run in progress knows: the tests done and the one running now. Null when nothing runs. */
export interface LiveRun {
	completed: ReadonlySet<string>
	current: string | null
}

/** A phase from securityProgress, as the rows need it. Waiting or starting: every row waits. */
export function liveRun(phase: Phase, progress: RunProgress | null | undefined): LiveRun | null {
	if (!phase) return null
	if (phase.kind !== 'running' || !progress) return { completed: new Set(), current: null }
	return { completed: new Set(progress.completedIds ?? []), current: progress.currentId }
}

/** One row's state: live while its run is going, otherwise the last report's result, otherwise nothing yet. */
export function rowState(id: string, results: Map<string, Extract<RowState, { kind: 'result' }>>, live: LiveRun | null): RowState {
	if (live) {
		if (live.completed.has(id)) return { kind: 'live', live: 'done' }
		if (live.current === id) return { kind: 'live', live: 'running' }
		return { kind: 'live', live: 'waiting' }
	}
	return results.get(id) ?? { kind: 'none' }
}

/**
 * The server audit's checks by area (in the report's order), then the
 * outside-in ones in their own group. Areas with no checks are left out.
 */
export function checkGroups(opts: {
	full: ReportLike | null | undefined
	outside: ReportLike | null | undefined
	fullLive: LiveRun | null
	outsideLive: LiveRun | null
	checks?: readonly CheckInfo[]
}): CheckGroup[] {
	const checks = opts.checks ?? CHECKS
	const full = resultsById(opts.full)
	const outside = resultsById(opts.outside)
	const areas: string[] = [...AREAS, ...checks.map((c) => c.area).filter((a) => !(AREAS as readonly string[]).includes(a))]
	const groups: CheckGroup[] = []
	for (const area of new Set(areas)) {
		const rows = checks
			.filter((c) => c.area === area)
			.map((check) => ({ check, source: 'full' as const, state: rowState(check.id, full, opts.fullLive) }))
		if (rows.length) groups.push({ title: area, source: 'full', rows })
	}
	const outsideRows = checks
		.filter((c) => c.outside)
		.map((check) => ({ check, source: 'outside' as const, state: rowState(check.id, outside, opts.outsideLive) }))
	if (outsideRows.length) groups.push({ title: OUTSIDE_TITLE, source: 'outside', rows: outsideRows })
	return groups
}

export interface ChecksSummary {
	total: number
	outside: number
	/** Kinds with at least one check, most telling first. */
	kinds: { kind: CheckKind; count: number }[]
	/** From the server audit's report, or the outside check's when that's all there is; null before any run. */
	statuses: Record<ResultStatus, number> | null
	/** While a run is going: its rows done, running and waiting (the server audit's when both run). */
	live: { done: number; running: number; waiting: number } | null
	/** Each run's own counts, for announcing the end of that run. */
	fullStatuses: Record<ResultStatus, number> | null
	outsideStatuses: Record<ResultStatus, number> | null
}

/** "16 checks · 3 exposure probes · …" and "12 pass · 3 warn · 1 fail" for the header. */
export function checksSummary(groups: CheckGroup[]): ChecksSummary {
	const fullRows = groups.filter((g) => g.source === 'full').flatMap((g) => g.rows)
	const outsideRows = groups.filter((g) => g.source === 'outside').flatMap((g) => g.rows)
	const counts = new Map<CheckKind, number>()
	for (const r of fullRows) counts.set(r.check.kind, (counts.get(r.check.kind) ?? 0) + 1)
	const tally = (rows: CheckRow[]) => {
		const done = rows.filter((r) => r.state.kind === 'result')
		if (!done.length) return null
		const s: Record<ResultStatus, number> = { pass: 0, warn: 0, fail: 0, skip: 0 }
		for (const r of done) if (r.state.kind === 'result') s[r.state.status]++
		return s
	}
	const liveCount = (rows: CheckRow[]) => {
		if (!rows.some((r) => r.state.kind === 'live')) return null
		const c = { done: 0, running: 0, waiting: 0 }
		for (const r of rows)
			if (r.state.kind === 'live') c[r.state.live === 'done' ? 'done' : r.state.live === 'running' ? 'running' : 'waiting']++
		return c
	}
	const live = liveCount(fullRows) ?? liveCount(outsideRows)
	return {
		total: fullRows.length,
		outside: outsideRows.length,
		kinds: KIND_ORDER.filter((k) => counts.has(k)).map((kind) => ({ kind, count: counts.get(kind)! })),
		// During a run the live counts take this place, rather than another report's results.
		statuses: live ? null : (tally(fullRows) ?? tally(outsideRows)),
		live,
		fullStatuses: tally(fullRows),
		outsideStatuses: tally(outsideRows),
	}
}

/** "3 exposure probes", "1 exposure probe", "4 security". */
export function kindCountText(kind: CheckKind, count: number): string {
	const m = KIND_META[kind]
	return `${count} ${count === 1 ? m.label.toLowerCase() : m.plural}`
}

/** 0.412 → "0.4 s", 12.3 → "12 s", 75 → "1:15". */
export function formatDuration(seconds: number | null): string {
	if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return ''
	if (seconds < 10) return `${seconds.toFixed(1)} s`
	if (seconds < 60) return `${Math.round(seconds)} s`
	const s = Math.round(seconds)
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** The ATT&CK page for a technique id, or null for anything else (the report's own helper, report/markdown.js). */
export function attackUrl(id: string): string | null {
	return /^T\d{4}(\.\d{3})?$/.test(id) ? markdownAttackUrl(id) || null : null
}

/** The few words a row shows next to its icon. */
export function stateLabel(state: RowState): string {
	if (state.kind === 'none') return 'Not run yet'
	if (state.kind === 'live') return state.live === 'done' ? 'Done' : state.live === 'running' ? 'Checking' : 'Waiting'
	return { pass: 'Pass', warn: 'Warn', fail: 'Fail', skip: 'Skipped' }[state.status]
}

/**
 * One sentence for the screen-reader live region, only when something
 * changes: a run starts or ends. Rows don't announce themselves.
 */
export function liveAnnouncement(
	label: string,
	wasRunning: boolean,
	isRunning: boolean,
	statuses: Record<ResultStatus, number> | null,
): string | null {
	if (!wasRunning && isRunning) return `${label} started.`
	if (wasRunning && !isRunning) {
		if (!statuses) return `${label} finished.`
		const parts = [`${statuses.pass} passed`, `${statuses.warn} with warnings`, `${statuses.fail} failed`]
		if (statuses.skip) parts.push(`${statuses.skip} skipped`)
		return `${label} finished: ${parts.join(', ')}.`
	}
	return null
}

/** A dot's look in the teaser: a result, a live state, or nothing yet. */
export type DotTone = ResultStatus | 'none' | 'done' | 'running' | 'waiting'

export interface TeaserDot {
	id: string
	source: CheckSource
	tone: DotTone
	/** "SSH hardening: Warn, 77" for the dot's label and tooltip. */
	label: string
}

export interface TeaserStrip {
	title: string
	source: CheckSource
	dots: TeaserDot[]
}

/** The tone a row's state shows as a dot. */
export function dotTone(state: RowState): DotTone {
	if (state.kind === 'none') return 'none'
	if (state.kind === 'live') return state.live
	return state.status
}

/** The element id of a check's row in the full list, so a dot can jump to it. */
export function checkRowId(source: CheckSource, id: string): string {
	return `security-check-${source}-${id}`
}

/**
 * The collapsed view: one line per group ("Host ● ● ▲"), a dot per check in
 * the list's order, live while a run is going (the same states as the rows).
 */
export function teaserStrips(groups: CheckGroup[]): TeaserStrip[] {
	return groups.map((g) => ({
		title: g.title,
		source: g.source,
		dots: g.rows.map(({ check, source, state }) => {
			const score = state.kind === 'result' && state.score != null ? `, ${state.score}` : ''
			return { id: check.id, source, tone: dotTone(state), label: `${check.name}: ${stateLabel(state)}${score}` }
		}),
	}))
}
