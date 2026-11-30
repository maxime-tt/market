/**
 * Security Audit on the server (ADR-0060).
 *
 * Two kinds of run feed the Security page:
 *
 * - The full audit. A systemd timer runs
 *   `platform/extensions/security-audit/security_audit.py` as root and writes
 *   its report to `SECURITY_AUDIT_FILE`. "Run now" drops a flag file that the
 *   timer's path unit watches. The web process never runs this one: it needs
 *   root to read the host.
 * - The outside-in check. The same script with `--outside <domain>` looks at
 *   the site the way a visitor does (TLS, security headers, leaked files,
 *   trackers, Nostr relays). It needs no root, so the web process runs it
 *   itself, right after the plugin is added and on every "Run now". It writes
 *   `outside.json` next to the full report.
 *
 * While either runs, the script keeps a small progress file next to its
 * report (`progress.json`, `outside-progress.json`): counts, the current
 * test's name, the ids of the tests already done and a state, never findings. The status route passes it on so
 * the page can show a progress bar.
 *
 * The routes only exist for a site that has added the plugin in the Workshop
 * (its app settings list it); otherwise they answer 404. They also need a
 * NIP-98 signature from an admin or the owner: the report describes the
 * server's weak spots, so it is never public. A good signature also gets a
 * 30-minute session cookie (adminSession.ts), so the page's polls and "Run
 * now" don't ask the signer again; the admin and plugin checks still run on
 * every request.
 *
 * The owner also picks how often the full audit runs on its own (daily,
 * weekly or monthly). The web process can't touch systemd, so it only writes
 * `schedule.json` next to the report; the root timer fires hourly and the
 * script's `--when-due` reads that file to decide whether a check is due.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isPluginAdded } from '@sdk/config/plugins'
import { isFrequency, nextDueAt, scheduleFrequency, type ScheduleFrequency } from '../../extensions/security-audit/schedule'
import { getEventHandler } from '../EventHandler'
import { getAppSettings, isEventHandlerReady } from '../runtime'
import { verifyNip98 } from './nip98'
import { clearSessionCookie, createAdminSessions, SESSION_HEADER, sessionCookie, sessionToken, type AdminSessions } from './adminSession'
import type { BunRoutes } from './types'

/** The plugin's Workshop id; its manifest declares the same one. */
export const SECURITY_AUDIT_PLUGIN_ID = 'plebeian.security-audit'

export interface SecurityAuditPaths {
	report: string
	flag: string
	outside: string
	outsideState: string
	/** The full audit's live progress (the script writes it next to `report`). */
	progress: string
	outsideProgress: string
	/** The owner's choice of daily, weekly or monthly; the root timer's `--when-due` reads it. */
	schedule: string
}

export function securityAuditPaths(file = process.env.SECURITY_AUDIT_FILE || './data/security-audit/latest.json'): SecurityAuditPaths {
	const dir = dirname(file)
	return {
		report: file,
		flag: join(dir, 'run-requested'),
		outside: join(dir, 'outside.json'),
		outsideState: join(dir, 'outside-state'),
		progress: join(dir, 'progress.json'),
		outsideProgress: join(dir, 'outside-progress.json'),
		schedule: join(dir, 'schedule.json'),
	}
}

const SCRIPT = join(import.meta.dir, '../../extensions/security-audit/security_audit.py')
const OUTSIDE_TIMEOUT_MS = 180_000
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i

/** The domain to check from outside: a bare hostname, or null for anything else (no ports, paths or localhost). */
export function outsideDomain(siteUrl: string | undefined, host: string | null): string | null {
	const candidates = [siteUrl, host ? `https://${host}` : undefined]
	for (const value of candidates) {
		if (!value) continue
		try {
			const { hostname, port } = new URL(value)
			if (!port && HOSTNAME.test(hostname)) return hostname.toLowerCase()
		} catch {
			// try the next one
		}
	}
	return null
}

/** Runs the script's outside-in check; resolves with its exit code (0 pass, 1 warn, 2 fail). */
export type OutsideRunner = (domain: string, paths: SecurityAuditPaths) => Promise<number>

/** The outside-in command: its own report, state and progress file, so it never touches the full audit's. */
export function outsideArgs(domain: string, paths: SecurityAuditPaths): string[] {
	return [
		'python3',
		SCRIPT,
		'--outside',
		domain,
		'--state',
		paths.outsideState,
		'--publish',
		paths.outside,
		'--progress',
		paths.outsideProgress,
		'--quiet',
	]
}

const spawnOutside: OutsideRunner = async (domain, paths) => {
	mkdirSync(paths.outsideState, { recursive: true })
	const child = Bun.spawn(outsideArgs(domain, paths), {
		stdout: 'ignore',
		stderr: 'pipe',
		env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', LANG: 'C.UTF-8' },
	})
	const timer = setTimeout(() => child.kill(), OUTSIDE_TIMEOUT_MS)
	const code = await child.exited
	clearTimeout(timer)
	if (code > 2) console.warn(`security-audit outside check exited ${code}: ${(await new Response(child.stderr).text()).slice(0, 400)}`)
	return code
}

export interface SecurityAuditDeps {
	paths?: () => SecurityAuditPaths
	isAdmin?: (pubkey: string) => boolean
	/** Whether this site has added the plugin in the Workshop. */
	isAdded?: () => boolean
	siteUrl?: () => string | undefined
	runOutside?: OutsideRunner
	verify?: Parameters<typeof verifyNip98>[1]
	sessions?: AdminSessions
}

type Guarded = { ok: true; pubkey: string; setCookie?: string } | { ok: false; response: Response }

function withCookie(response: Response, cookie: string | undefined): Response {
	if (cookie) response.headers.append('set-cookie', cookie)
	return response
}

function defaultIsAdmin(pubkey: string): boolean {
	return isEventHandlerReady() && getEventHandler().isAdmin(pubkey)
}

function readJson(path: string): unknown {
	if (!existsSync(path)) return null
	try {
		return JSON.parse(readFileSync(path, 'utf8'))
	} catch {
		return null
	}
}

function mtimeSeconds(path: string): number | null {
	try {
		return Math.floor(statSync(path).mtimeMs / 1000)
	} catch {
		return null
	}
}

/** A run with no progress update for this long has died (the script writes after every test). */
export const PROGRESS_STALE_SECONDS = 600

export interface SecurityAuditProgress {
	runId: string
	state: 'running' | 'done' | 'failed'
	startedAt: number
	updatedAt: number
	total: number
	done: number
	currentId: string | null
	currentName: string | null
	/** Ids of the tests already finished in this run, in order (scanner 1.4.1; empty from older ones). */
	completedIds: string[]
	/** Still "running" but silent for over PROGRESS_STALE_SECONDS: the run crashed or was killed. */
	stale: boolean
}

const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null)
const str = (v: unknown, pattern: RegExp): string | null => (typeof v === 'string' && pattern.test(v) ? v : null)

const TEST_ID = /^[a-z0-9_-]{1,32}$/

/** A list of test ids: known-shaped strings only, no repeats, at most `max` (the run's total). */
function testIds(v: unknown, max: number): string[] {
	if (!Array.isArray(v)) return []
	const ids = v.filter((x): x is string => typeof x === 'string' && TEST_ID.test(x))
	return [...new Set(ids)].slice(0, max)
}

/** The script's progress file, reduced to known fields (anything else in it is dropped), or null. */
export function readProgress(path: string, now = Math.floor(Date.now() / 1000)): SecurityAuditProgress | null {
	const raw = readJson(path)
	if (!raw || typeof raw !== 'object') return null
	const p = raw as Record<string, unknown>
	const state = p.state === 'running' || p.state === 'done' || p.state === 'failed' ? p.state : null
	const startedAt = int(p.started_at)
	const total = int(p.total)
	if (!state || startedAt == null || total == null) return null
	const updatedAt = int(p.updated_at) ?? startedAt
	return {
		runId: str(p.run_id, /^[\w-]{1,40}$/) ?? '',
		state,
		startedAt,
		updatedAt,
		total,
		done: Math.min(int(p.done) ?? 0, total),
		currentId: str(p.current_id, TEST_ID),
		currentName: str(p.current_name, /^[^\n<>]{1,60}$/),
		completedIds: testIds(p.completed_ids, total),
		stale: state === 'running' && now - updatedAt > PROGRESS_STALE_SECONDS,
	}
}

export interface SecurityAuditSchedule {
	frequency: ScheduleFrequency
	/** When and by whom it was last changed; null while it's still the default. */
	updatedAt: number | null
	updatedBy: string | null
	/** The full audit's last run (from the report), or null before the first one. */
	lastRunAt: number | null
	/** Roughly when the timer will run the next check. */
	nextDueAt: number
	/** Whether the server audit is installed (it has written a report or progress). */
	installed: boolean
	now: number
}

const PUBKEY = /^[0-9a-f]{64}$/

/** A report's run time in unix seconds (the script writes ISO strings), or null. */
export function reportSeconds(report: unknown): number | null {
	const time = report && typeof report === 'object' ? (report as Record<string, unknown>).time : undefined
	const t = typeof time === 'number' ? time : typeof time === 'string' ? Date.parse(time) / 1000 : NaN
	return Number.isFinite(t) && t > 0 ? Math.floor(t) : null
}

export function readSchedule(paths: SecurityAuditPaths, now = Math.floor(Date.now() / 1000)): SecurityAuditSchedule {
	const raw = readJson(paths.schedule)
	const valid = raw && typeof raw === 'object' && isFrequency((raw as Record<string, unknown>).frequency)
	const r = (valid ? raw : {}) as Record<string, unknown>
	const frequency = scheduleFrequency(raw)
	const report = readJson(paths.report)
	const lastRunAt = reportSeconds(report)
	return {
		frequency,
		updatedAt: int(r.updated_at),
		updatedBy: str(r.updated_by, PUBKEY),
		lastRunAt,
		nextDueAt: nextDueAt(lastRunAt, frequency, now),
		installed: report != null || existsSync(paths.progress),
		now,
	}
}

/** Writes schedule.json atomically (temp file, then rename), readable by the owner and group only. */
export function writeSchedule(path: string, frequency: ScheduleFrequency, pubkey: string, now = Math.floor(Date.now() / 1000)): void {
	if (!isFrequency(frequency) || !PUBKEY.test(pubkey)) throw new Error('invalid-schedule')
	mkdirSync(dirname(path), { recursive: true })
	const tmp = `${path}.${process.pid}.tmp`
	try {
		writeFileSync(tmp, `${JSON.stringify({ frequency, updated_at: now, updated_by: pubkey })}\n`, { mode: 0o640 })
		chmodSync(tmp, 0o640)
		renameSync(tmp, path)
	} catch (error) {
		rmSync(tmp, { force: true })
		throw error
	}
}

/** The PUT body: exactly `{"frequency": "daily" | "weekly" | "monthly"}`, small, as JSON. */
export async function parseScheduleBody(request: Request): Promise<ScheduleFrequency | null> {
	if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return null
	const text = await request.text()
	if (text.length > 256) return null
	let body: unknown
	try {
		body = JSON.parse(text)
	} catch {
		return null
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null
	const keys = Object.keys(body)
	const frequency = (body as Record<string, unknown>).frequency
	return keys.length === 1 && keys[0] === 'frequency' && isFrequency(frequency) ? frequency : null
}

export function buildSecurityAuditRoutes(deps: SecurityAuditDeps = {}): BunRoutes {
	const paths = deps.paths ?? (() => securityAuditPaths())
	const isAdmin = deps.isAdmin ?? defaultIsAdmin
	const isAdded = deps.isAdded ?? (() => isPluginAdded(getAppSettings(), SECURITY_AUDIT_PLUGIN_ID))
	const siteUrl = deps.siteUrl ?? (() => getAppSettings()?.siteUrl)
	const runOutside = deps.runOutside ?? spawnOutside
	const outside = { running: false, startedAt: null as number | null, lastExit: null as number | null, lastError: null as string | null }

	const sessions = deps.sessions ?? createAdminSessions()

	/**
	 * Who is asking: a live session cookie, or else a NIP-98 signature (which
	 * starts a session). Anything but GET needs the page's custom header before
	 * the cookie counts. Either way the pubkey must still be an admin now.
	 */
	const guard = (request: Request): Guarded => {
		const deny = (status: number, error: string, cookie?: string): Guarded => ({
			ok: false,
			response: withCookie(Response.json({ error }, { status }), cookie),
		})
		if (!isAdded()) return deny(404, 'plugin-not-added')
		const token = sessionToken(request)
		const cookieOk = request.method === 'GET' || request.headers.get(SESSION_HEADER) === '1'
		const fromCookie = cookieOk ? sessions.lookup(token) : null
		if (fromCookie) {
			if (isAdmin(fromCookie)) return { ok: true, pubkey: fromCookie }
			sessions.revoke(token)
			return deny(403, 'not-admin', clearSessionCookie(request))
		}
		const auth = verifyNip98(request, deps.verify)
		if (!auth.ok) return deny(401, auth.reason)
		if (!isAdmin(auth.pubkey)) return deny(403, 'not-admin')
		return { ok: true, pubkey: auth.pubkey, setCookie: sessionCookie(sessions.issue(auth.pubkey), request) }
	}

	/** Starts the outside-in check unless one is already running. Never throws. */
	const startOutside = (request: Request): boolean => {
		if (outside.running) return false
		const domain = outsideDomain(siteUrl(), request.headers.get('x-forwarded-host') ?? request.headers.get('host'))
		if (!domain) {
			outside.lastError = 'no-public-domain'
			return false
		}
		outside.running = true
		outside.startedAt = Math.floor(Date.now() / 1000)
		outside.lastError = null
		void runOutside(domain, paths())
			.then((code) => {
				outside.lastExit = code
				if (code > 2) outside.lastError = 'check-failed'
			})
			.catch((error: unknown) => {
				outside.lastExit = null
				outside.lastError = error instanceof Error ? error.message.slice(0, 120) : 'check-failed'
			})
			.finally(() => {
				outside.running = false
			})
		return true
	}

	return {
		'/api/admin/security': {
			GET: (request) => {
				const auth = guard(request)
				if (!auth.ok) return auth.response
				const p = paths()
				const now = Math.floor(Date.now() / 1000)
				const response = Response.json(
					{
						report: readJson(p.report),
						outside: readJson(p.outside),
						requestedAt: mtimeSeconds(p.flag),
						outsideRunning: outside.running,
						outsideStartedAt: outside.startedAt,
						outsideError: outside.lastError,
						progress: readProgress(p.progress, now),
						outsideProgress: readProgress(p.outsideProgress, now),
						now,
					},
					{ headers: { 'cache-control': 'no-store' } },
				)
				return withCookie(response, auth.setCookie)
			},
		},
		'/api/admin/security/schedule': {
			GET: (request) => {
				const auth = guard(request)
				if (!auth.ok) return auth.response
				return withCookie(Response.json(readSchedule(paths()), { headers: { 'cache-control': 'no-store' } }), auth.setCookie)
			},
			PUT: async (request) => {
				const auth = guard(request)
				if (!auth.ok) return auth.response
				const frequency = await parseScheduleBody(request)
				if (!frequency) return withCookie(Response.json({ error: 'invalid-frequency' }, { status: 400 }), auth.setCookie)
				const p = paths()
				try {
					writeSchedule(p.schedule, frequency, auth.pubkey)
				} catch {
					return withCookie(Response.json({ error: 'cannot-save' }, { status: 500 }), auth.setCookie)
				}
				return withCookie(Response.json(readSchedule(p), { headers: { 'cache-control': 'no-store' } }), auth.setCookie)
			},
		},
		'/api/admin/security/run': {
			POST: (request) => {
				const auth = guard(request)
				if (!auth.ok) return auth.response
				const { flag } = paths()
				// Ask the server's timer for a full audit (picked up only where the operator installed it)…
				let requested = true
				try {
					mkdirSync(dirname(flag), { recursive: true })
					writeFileSync(flag, `${new Date().toISOString()}\n`)
				} catch {
					requested = false
				}
				// …and run the outside-in check here, which needs nothing installed.
				const outsideStarted = startOutside(request)
				if (!requested && !outsideStarted) return withCookie(Response.json({ error: 'cannot-start' }, { status: 500 }), auth.setCookie)
				return withCookie(
					Response.json({ requested, requestedAt: mtimeSeconds(flag), outsideStarted, outsideRunning: outside.running }, { status: 202 }),
					auth.setCookie,
				)
			},
		},
	}
}
