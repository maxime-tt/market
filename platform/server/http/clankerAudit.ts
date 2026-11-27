/**
 * Clanker Audit on the server (ADR-0060).
 *
 * A systemd timer runs `platform/extensions/clanker-audit/clanker_audit.py`,
 * which writes its report to `CLANKER_AUDIT_FILE`. These admin-only routes
 * serve that file and drop a flag file that asks the timer's path unit to run
 * the audit now. The web process never runs the audit itself: it needs root
 * to read the host, and the web process does not have it.
 *
 * Both routes need a NIP-98 signature from an admin or the owner. The report
 * describes the server's weak spots, so it is never public.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getEventHandler } from '../EventHandler'
import { isEventHandlerReady } from '../runtime'
import { verifyNip98 } from './nip98'
import type { BunRoutes } from './types'

export function clankerAuditPaths(file = process.env.CLANKER_AUDIT_FILE || './data/clanker-audit/latest.json') {
	return { report: file, flag: join(dirname(file), 'run-requested') }
}

export interface ClankerAuditDeps {
	paths?: () => { report: string; flag: string }
	isAdmin?: (pubkey: string) => boolean
	verify?: Parameters<typeof verifyNip98>[1]
}

function defaultIsAdmin(pubkey: string): boolean {
	return isEventHandlerReady() && getEventHandler().isAdmin(pubkey)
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

	const guard = (request: Request): Response | null => {
		const auth = verifyNip98(request, deps.verify)
		if (!auth.ok) return Response.json({ error: auth.reason }, { status: 401 })
		if (!isAdmin(auth.pubkey)) return Response.json({ error: 'not-admin' }, { status: 403 })
		return null
	}

	return {
		'/api/admin/security': {
			GET: (request) => {
				const denied = guard(request)
				if (denied) return denied
				const { report, flag } = paths()
				let body: unknown = null
				if (existsSync(report)) {
					try {
						body = JSON.parse(readFileSync(report, 'utf8'))
					} catch {
						body = null
					}
				}
				return Response.json(
					{ report: body, requestedAt: mtimeSeconds(flag), now: Math.floor(Date.now() / 1000) },
					{ headers: { 'cache-control': 'no-store' } },
				)
			},
		},
		'/api/admin/security/run': {
			POST: (request) => {
				const denied = guard(request)
				if (denied) return denied
				const { flag } = paths()
				try {
					mkdirSync(dirname(flag), { recursive: true })
					writeFileSync(flag, `${new Date().toISOString()}\n`)
				} catch {
					return Response.json({ error: 'cannot-write-flag' }, { status: 500 })
				}
				return Response.json({ requested: true, requestedAt: mtimeSeconds(flag) }, { status: 202 })
			},
		},
	}
}
