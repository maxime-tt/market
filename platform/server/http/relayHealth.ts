/**
 * Relay performance on the server (ADR-0035).
 *
 * `GET /api/relay-health` serves the probe's report as it stands. Read-only and
 * public: it holds relay timings and nothing about visitors.
 *
 * `/api/config` calls `resolvePublicRelays` so an automatic selection reaches
 * browsers as their ordinary `publicRelays`.
 */

import { statSync } from 'node:fs'
import type { AppSettings } from '@sdk/config/schemas/app'
import {
	DEFAULT_RELAY_SELECTION,
	isRelayHealthFresh,
	selectRelays,
	type RelayHealthReport,
	type RelaySelection,
	type RelaySelectionSettings,
} from '@sdk/config/relaySelection'
import { probePaths, readReport } from '../relayProbe/report'
import type { BunRoutes } from './types'

let cache: { path: string; mtimeMs: number; report: RelayHealthReport | null } | null = null

/** The report on disk, re-read only when the file changes. */
export function loadRelayHealthReport(path = probePaths().health): RelayHealthReport | null {
	let mtimeMs: number
	try {
		mtimeMs = statSync(path).mtimeMs
	} catch {
		return null
	}
	if (cache && cache.path === path && cache.mtimeMs === mtimeMs) return cache.report
	const report = readReport(path)
	cache = { path, mtimeMs, report }
	return report
}

export interface ResolvedPublicRelays {
	/** What browsers get as `publicRelays`. */
	relays: string[]
	/** `auto` when the selection replaced the manual list. */
	source: 'manual' | 'auto'
	settings: RelaySelectionSettings
	selection: RelaySelection
	/** Why the manual list is used, when a mode other than `manual` is set. */
	fallback?: 'no-report' | 'stale-report' | 'nothing-qualifies'
}

export function resolvePublicRelays(
	manual: readonly string[],
	appSettings: Pick<AppSettings, 'relaySelection'> | null | undefined,
	report: RelayHealthReport | null,
	now = Math.floor(Date.now() / 1000),
): ResolvedPublicRelays {
	const settings = appSettings?.relaySelection ?? DEFAULT_RELAY_SELECTION
	const empty: RelaySelection = { urls: [], reasons: {} }
	const manualResult = (fallback?: ResolvedPublicRelays['fallback'], selection = empty): ResolvedPublicRelays => ({
		relays: [...manual],
		source: 'manual',
		settings,
		selection,
		...(fallback ? { fallback } : {}),
	})
	if (settings.mode === 'manual') return manualResult()
	if (!report) return manualResult('no-report')
	if (!isRelayHealthFresh(report, now)) return manualResult('stale-report')
	const selection = selectRelays({ stats: report.relays, settings, previous: report.selected })
	if (selection.urls.length === 0) return manualResult('nothing-qualifies', selection)
	return { relays: selection.urls, source: 'auto', settings, selection }
}

export function buildRelayHealthRoutes(deps: {
	manualRelays: () => readonly string[]
	appSettings: () => Pick<AppSettings, 'relaySelection'> | null | undefined
}): BunRoutes {
	return {
		'/api/relay-health': {
			GET: () => {
				const report = loadRelayHealthReport()
				const resolved = resolvePublicRelays(deps.manualRelays(), deps.appSettings(), report)
				return Response.json({ report, resolved, now: Math.floor(Date.now() / 1000) }, { headers: { 'cache-control': 'no-store' } })
			},
		},
	}
}
