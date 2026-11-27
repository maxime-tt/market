/**
 * Clanker Audit on the server (ADR-0060).
 *
 * Two kinds of run feed the Security page:
 *
 * - The full audit. A systemd timer runs
 *   `platform/extensions/clanker-audit/clanker_audit.py` as root and writes
 *   its report to `CLANKER_AUDIT_FILE`. "Run now" drops a flag file that the
 *   timer's path unit watches. The web process never runs this one: it needs
 *   root to read the host.
 * - The outside-in check. The same script with `--outside <domain>` looks at
 *   the site the way a visitor does (TLS, security headers, leaked files,
 *   trackers, Nostr relays). It needs no root, so the web process runs it
 *   itself, right after the plugin is added and on every "Run now". It writes
 *   `outside.json` next to the full report.
 *
 * The routes only exist for a site that has added the plugin in the Workshop
 * (its app settings list it); otherwise they answer 404. They also need a
 * NIP-98 signature from an admin or the owner: the report describes the
 * server's weak spots, so it is never public.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isPluginAdded } from '@sdk/config/plugins'
import { getEventHandler } from '../EventHandler'
import { getAppSettings, isEventHandlerReady } from '../runtime'
import { verifyNip98 } from './nip98'
import type { BunRoutes } from './types'

/** The plugin's Workshop id; its manifest declares the same one. */
export const CLANKER_AUDIT_PLUGIN_ID = 'plebeian.clanker-audit'

export interface ClankerAuditPaths {
	report: string
	flag: string
	outside: string
	outsideState: string
}

export function clankerAuditPaths(file = process.env.CLANKER_AUDIT_FILE || './data/clanker-audit/latest.json'): ClankerAuditPaths {
	const dir = dirname(file)
	return { report: file, flag: join(dir, 'run-requested'), outside: join(dir, 'outside.json'), outsideState: join(dir, 'outside-state') }
}

const SCRIPT = join(import.meta.dir, '../../extensions/clanker-audit/clanker_audit.py')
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
export type OutsideRunner = (domain: string, paths: ClankerAuditPaths) => Promise<number>

const spawnOutside: OutsideRunner = async (domain, paths) => {
	mkdirSync(paths.outsideState, { recursive: true })
	const child = Bun.spawn(['python3', SCRIPT, '--outside', domain, '--state', paths.outsideState, '--publish', paths.outside, '--quiet'], {
		stdout: 'ignore',
		stderr: 'pipe',
		env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', LANG: 'C.UTF-8' },
	})
	const timer = setTimeout(() => child.kill(), OUTSIDE_TIMEOUT_MS)
	const code = await child.exited
	clearTimeout(timer)
	if (code > 2) console.warn(`clanker-audit outside check exited ${code}: ${(await new Response(child.stderr).text()).slice(0, 400)}`)
	return code
}

export interface ClankerAuditDeps {
	paths?: () => ClankerAuditPaths
	isAdmin?: (pubkey: string) => boolean
	/** Whether this site has added the plugin in the Workshop. */
	isAdded?: () => boolean
	siteUrl?: () => string | undefined
	runOutside?: OutsideRunner
	verify?: Parameters<typeof verifyNip98>[1]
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

export function buildClankerAuditRoutes(deps: ClankerAuditDeps = {}): BunRoutes {
	const paths = deps.paths ?? (() => clankerAuditPaths())
	const isAdmin = deps.isAdmin ?? defaultIsAdmin
	const isAdded = deps.isAdded ?? (() => isPluginAdded(getAppSettings(), CLANKER_AUDIT_PLUGIN_ID))
	const siteUrl = deps.siteUrl ?? (() => getAppSettings()?.siteUrl)
	const runOutside = deps.runOutside ?? spawnOutside
	const outside = { running: false, startedAt: null as number | null, lastExit: null as number | null, lastError: null as string | null }

	const guard = (request: Request): Response | null => {
		if (!isAdded()) return Response.json({ error: 'plugin-not-added' }, { status: 404 })
		const auth = verifyNip98(request, deps.verify)
		if (!auth.ok) return Response.json({ error: auth.reason }, { status: 401 })
		if (!isAdmin(auth.pubkey)) return Response.json({ error: 'not-admin' }, { status: 403 })
		return null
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
				const denied = guard(request)
				if (denied) return denied
				const p = paths()
				return Response.json(
					{
						report: readJson(p.report),
						outside: readJson(p.outside),
						requestedAt: mtimeSeconds(p.flag),
						outsideRunning: outside.running,
						outsideStartedAt: outside.startedAt,
						outsideError: outside.lastError,
						now: Math.floor(Date.now() / 1000),
					},
					{ headers: { 'cache-control': 'no-store' } },
				)
			},
		},
		'/api/admin/security/run': {
			POST: (request) => {
				const denied = guard(request)
				if (denied) return denied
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
				if (!requested && !outsideStarted) return Response.json({ error: 'cannot-start' }, { status: 500 })
				return Response.json(
					{ requested, requestedAt: mtimeSeconds(flag), outsideStarted, outsideRunning: outside.running },
					{ status: 202 },
				)
			},
		},
	}
}
