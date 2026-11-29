/**
 * What the Security page's progress bar shows for a manual run (ADR-0060, 1.3.2).
 *
 * Pure functions so the rules are testable without React. Times are unix
 * seconds on the server's clock (`now` from `GET /api/admin/security`).
 */

/** One progress file, as `GET /api/admin/security` serves it (platform/server/http/securityAudit.ts). */
export interface RunProgress {
	runId: string
	state: 'running' | 'done' | 'failed'
	startedAt: number
	updatedAt: number
	total: number
	done: number
	currentId: string | null
	currentName: string | null
	/** Ids of the tests already finished, in order (scanner 1.4.1; missing from older servers). */
	completedIds?: string[]
	/** Still "running" but no update for over 10 minutes: the run died. */
	stale: boolean
}

/** Stop waiting for the timer after this long: it is probably not installed or not running. */
export const WAIT_LIMIT_SECONDS = 600

export type Phase =
	| { kind: 'waiting'; since: number }
	| { kind: 'running'; since: number; done: number; total: number; name: string | null }
	| { kind: 'starting'; since: number }
	| null

/** Running and recently updated. Not a type guard: a false answer still leaves a progress file to look at. */
const live = (p: RunProgress | null | undefined): boolean => !!p && p.state === 'running' && !p.stale

function runningPhase(p: RunProgress): Phase {
	return { kind: 'running', since: p.startedAt, done: p.done, total: p.total, name: p.currentName }
}

/**
 * The full audit. `requestedAt` is the run-requested flag's time: the server
 * reports it while the flag exists, and the page keeps the one from its own
 * click to bridge the moment between systemd removing the flag and the
 * script's first progress write.
 */
export function fullPhase(opts: {
	progress: RunProgress | null | undefined
	requestedAt: number | null | undefined
	now: number
	/** Only wait where the timer is installed (a server report or progress file exists). */
	installed: boolean
}): Phase {
	const { progress, requestedAt, now, installed } = opts
	if (progress && live(progress)) return runningPhase(progress)
	if (!installed || requestedAt == null || now - requestedAt > WAIT_LIMIT_SECONDS) return null
	// A run that started after the request and has finished answers it.
	if (progress && progress.startedAt >= requestedAt) return null
	return { kind: 'waiting', since: requestedAt }
}

/** The outside-in check, which the web server runs itself; it has a progress file too, but may not have written it yet. */
export function outsidePhase(opts: {
	running: boolean
	startedAt: number | null | undefined
	progress: RunProgress | null | undefined
	now: number
}): Phase {
	const { running, startedAt, progress, now } = opts
	if (!running) return null
	const since = startedAt ?? now
	if (progress && live(progress) && progress.startedAt >= since - 1) return runningPhase(progress)
	return { kind: 'starting', since }
}

/** The last full run stopped without finishing (crashed, killed or silent for 10 minutes). */
export function fullStopped(progress: RunProgress | null | undefined): boolean {
	return !!progress && (progress.state === 'failed' || progress.stale)
}

/** "Checking Secrets in plain text… (10 of 16)" */
export function phaseText(phase: NonNullable<Phase>): string {
	if (phase.kind === 'waiting') return 'Waiting for the server to start the check…'
	if (phase.kind === 'starting') return 'Starting the check…'
	const n = Math.min(phase.done + 1, phase.total)
	return `Checking ${phase.name ?? 'the next test'}… (${n} of ${phase.total})`
}

/** Share of the bar to fill, 0–100, or null for an indeterminate bar. */
export function phasePercent(phase: NonNullable<Phase>): number | null {
	if (phase.kind !== 'running' || phase.total <= 0) return null
	return Math.round((Math.min(phase.done, phase.total) / phase.total) * 100)
}

/** 75 → "1:15" */
export function formatElapsed(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds))
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
