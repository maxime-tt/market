/**
 * Relay performance ranking and selection (ADR-0035).
 *
 * Pure functions only: the probe, the server's `/api/config` and the admin
 * page all call these with the same inputs and get the same answer.
 */

import { isGeneralReadRelay, isNaughtyRelay, normalizeRelayUrl } from './relayHealth'

/** One probe of one relay. Times are milliseconds; `null` when that step never happened. */
export interface RelayProbeSample {
	url: string
	/** Unix seconds. */
	at: number
	ok: boolean
	openMs: number | null
	eoseMs: number | null
	error?: string
}

/** A relay's record over the sample window. Uptimes are fractions, 0–1. */
export interface RelayStat {
	url: string
	samples24h: number
	uptime24h: number | null
	samples7d: number
	uptime7d: number | null
	medianOpenMs: number | null
	medianEoseMs: number | null
	lastAt: number | null
	lastOk: boolean | null
	lastError?: string
}

export type RelaySelectionMode = 'manual' | 'top' | 'uptime'

export interface RelaySelectionSettings {
	mode: RelaySelectionMode
	/** `top` mode: how many relays. */
	topN: number
	/** `uptime` mode: minimum 24 h uptime, in percent. */
	minUptime: number
	pinned: string[]
	banned: string[]
}

/** The file the probe writes and `/api/relay-health` serves. */
export interface RelayHealthReport {
	version: 1
	/** Unix seconds. */
	generatedAt: number
	intervalSec: number
	/** Hex pubkey of the monitor key, when it publishes NIP-66 events. */
	monitorPubkey?: string
	relays: RelayStat[]
	/** What the last run selected; the next run's hysteresis starts here. */
	selected: string[]
}

export const RELAY_SELECTION_CAP = 6
/** Two hours of 15-minute probes before a relay can be picked. */
export const RELAY_SELECTION_MIN_SAMPLES = 8
/** `top` mode: a relay in use stays while it ranks within N + this. */
export const RELAY_SELECTION_RANK_SLACK = 2
/** `uptime` mode: a relay in use stays while within this many points of the threshold. */
export const RELAY_SELECTION_UPTIME_SLACK = 2
/** An older report is ignored and the manual list is used. */
export const RELAY_HEALTH_MAX_AGE_SEC = 2 * 60 * 60

export const DEFAULT_RELAY_SELECTION: RelaySelectionSettings = {
	mode: 'manual',
	topN: 4,
	minUptime: 97,
	pinned: [],
	banned: [],
}

const DAY = 24 * 60 * 60

function median(values: number[]): number | null {
	if (values.length === 0) return null
	const sorted = [...values].sort((a, b) => a - b)
	const mid = Math.floor(sorted.length / 2)
	return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

/** Samples → one record per relay. Medians use the last 24 h of successful probes. */
export function summarizeSamples(samples: readonly RelayProbeSample[], now: number): RelayStat[] {
	const byUrl = new Map<string, RelayProbeSample[]>()
	for (const sample of samples) {
		if (sample.at < now - 7 * DAY) continue
		const key = normalizeRelayUrl(sample.url)
		const list = byUrl.get(key) ?? []
		list.push(sample)
		byUrl.set(key, list)
	}
	const stats: RelayStat[] = []
	for (const [url, list] of byUrl) {
		list.sort((a, b) => a.at - b.at)
		const day = list.filter((sample) => sample.at >= now - DAY)
		const okDay = day.filter((sample) => sample.ok)
		const last = list[list.length - 1]
		stats.push({
			url,
			samples24h: day.length,
			uptime24h: day.length ? okDay.length / day.length : null,
			samples7d: list.length,
			uptime7d: list.length ? list.filter((sample) => sample.ok).length / list.length : null,
			medianOpenMs: median(okDay.map((sample) => sample.openMs).filter((ms): ms is number => ms !== null)),
			medianEoseMs: median(okDay.map((sample) => sample.eoseMs).filter((ms): ms is number => ms !== null)),
			lastAt: last?.at ?? null,
			lastOk: last ? last.ok : null,
			lastError: last && !last.ok ? last.error : undefined,
		})
	}
	return rankRelays(stats)
}

/** Best first: 24 h uptime, then answer time, then connect time. Unmeasured relays last. */
export function rankRelays(stats: readonly RelayStat[]): RelayStat[] {
	const time = (ms: number | null) => (ms === null ? Number.POSITIVE_INFINITY : ms)
	return [...stats].sort(
		(a, b) =>
			(b.uptime24h ?? -1) - (a.uptime24h ?? -1) ||
			time(a.medianEoseMs) - time(b.medianEoseMs) ||
			time(a.medianOpenMs) - time(b.medianOpenMs) ||
			a.url.localeCompare(b.url),
	)
}

export type RelaySelectionReason = 'pinned' | 'ranked' | 'kept' | 'threshold'

export interface RelaySelection {
	/** Empty when the mode is `manual` or nothing qualifies: use the manual list. */
	urls: string[]
	reasons: Record<string, RelaySelectionReason>
}

/**
 * Pick the public read relays. `previous` is the last selection, for hysteresis.
 * The app relay is never in `stats`' way: callers add it separately.
 */
export function selectRelays(input: {
	stats: readonly RelayStat[]
	settings: RelaySelectionSettings
	previous?: readonly string[]
}): RelaySelection {
	const { settings } = input
	const reasons: Record<string, RelaySelectionReason> = {}
	if (settings.mode === 'manual') return { urls: [], reasons }

	const banned = new Set(settings.banned.map(normalizeRelayUrl))
	const previous = new Set((input.previous ?? []).map(normalizeRelayUrl))
	const urls: string[] = []

	for (const raw of settings.pinned) {
		const url = normalizeRelayUrl(raw)
		if (urls.length >= RELAY_SELECTION_CAP || banned.has(url) || isNaughtyRelay(url) || url in reasons) continue
		urls.push(url)
		reasons[url] = 'pinned'
	}
	const room = Math.max(0, RELAY_SELECTION_CAP - urls.length)

	const ranked = rankRelays(input.stats).filter(
		(stat) =>
			!(stat.url in reasons) &&
			!banned.has(stat.url) &&
			!isNaughtyRelay(stat.url) &&
			isGeneralReadRelay(stat.url) &&
			stat.samples24h >= RELAY_SELECTION_MIN_SAMPLES &&
			stat.uptime24h !== null,
	)

	if (settings.mode === 'top') {
		const n = Math.min(Math.max(1, Math.round(settings.topN)), room)
		const kept = ranked.filter((stat, index) => previous.has(stat.url) && index < n + RELAY_SELECTION_RANK_SLACK)
		const chosen = new Set<string>()
		for (const stat of kept.slice(0, n)) chosen.add(stat.url)
		for (const stat of ranked) {
			if (chosen.size >= n) break
			chosen.add(stat.url)
		}
		for (const stat of ranked) {
			if (!chosen.has(stat.url)) continue
			urls.push(stat.url)
			reasons[stat.url] = ranked.indexOf(stat) < n ? 'ranked' : 'kept'
		}
	} else {
		const threshold = Math.min(100, Math.max(0, settings.minUptime)) / 100
		const slack = RELAY_SELECTION_UPTIME_SLACK / 100
		for (const stat of ranked) {
			if (urls.length >= RELAY_SELECTION_CAP) break
			const uptime = stat.uptime24h ?? 0
			if (uptime >= threshold) {
				urls.push(stat.url)
				reasons[stat.url] = 'threshold'
			} else if (previous.has(stat.url) && uptime >= threshold - slack) {
				urls.push(stat.url)
				reasons[stat.url] = 'kept'
			}
		}
	}

	return { urls, reasons }
}

/** The relays the probe should measure, deduplicated, in a stable order. */
export function relayProbeCandidates(lists: ReadonlyArray<readonly string[] | undefined>): string[] {
	const seen = new Set<string>()
	const out: string[] = []
	for (const list of lists) {
		for (const raw of list ?? []) {
			const url = normalizeRelayUrl(raw)
			if (!/^wss?:\/\//.test(url) || seen.has(url)) continue
			seen.add(url)
			out.push(url)
		}
	}
	return out
}

/** Is the report recent enough to act on? */
export function isRelayHealthFresh(report: Pick<RelayHealthReport, 'generatedAt'> | null | undefined, now: number): boolean {
	return !!report && now - report.generatedAt <= RELAY_HEALTH_MAX_AGE_SEC
}
