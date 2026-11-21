/**
 * Relay probe entry point (ADR-0035). Run every 15 minutes by a systemd timer:
 *
 *   bun platform/server/relayProbe/run.ts
 *
 * Environment:
 *   RELAY_HEALTH_FILE          where the report goes (default ./data/relay-health.json)
 *   RELAY_PROBE_CONFIG_URL     where to read app settings (default http://127.0.0.1:$PORT/api/config)
 *   RELAY_PROBE_PUBLISH_RELAY  our own relay, for the NIP-66 events; unset = don't publish
 */

import { DEFAULT_PUBLIC_RELAYS, ZAP_RELAYS } from '@sdk/config/constants'
import { NAUGHTY_RELAYS, RELIABLE_RELAYS } from '@sdk/config/relayHealth'
import {
	DEFAULT_RELAY_SELECTION,
	relayProbeCandidates,
	selectRelays,
	summarizeSamples,
	type RelayHealthReport,
	type RelaySelectionSettings,
} from '@sdk/config/relaySelection'
import { probeRelays } from './probe'
import {
	RELAY_PROBE_INTERVAL_SEC,
	loadMonitorKey,
	monitorAnnouncement,
	monitorPubkey,
	probePaths,
	publishEvents,
	readReport,
	readSamples,
	relayDiscoveryEvent,
	signAll,
	writeReport,
	writeSamples,
} from './report'

interface ConfigShape {
	appSettings?: { publicRelays?: string[]; relaySelection?: RelaySelectionSettings } | null
}

async function readSettings(): Promise<ConfigShape['appSettings']> {
	const url = process.env.RELAY_PROBE_CONFIG_URL || `http://127.0.0.1:${process.env.PORT || 3000}/api/config`
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
		if (!response.ok) return null
		return ((await response.json()) as ConfigShape).appSettings ?? null
	} catch {
		console.warn(`[relay-probe] could not read ${url}; probing the built-in lists only`)
		return null
	}
}

async function main() {
	const paths = probePaths()
	const appSettings = await readSettings()
	const settings = appSettings?.relaySelection ?? DEFAULT_RELAY_SELECTION
	const candidates = relayProbeCandidates([
		RELIABLE_RELAYS.map((relay) => relay.url),
		NAUGHTY_RELAYS.map((relay) => relay.url),
		DEFAULT_PUBLIC_RELAYS,
		ZAP_RELAYS,
		appSettings?.publicRelays,
		settings.pinned,
		settings.banned,
	])

	const fresh = await probeRelays(candidates)
	const now = Math.floor(Date.now() / 1000)
	const samples = writeSamples(paths.samples, [...readSamples(paths.samples), ...fresh], now)
	// Only report relays still on a candidate list; old samples age out on their own.
	const wanted = new Set(candidates)
	const stats = summarizeSamples(samples, now).filter((stat) => wanted.has(stat.url))
	const previous = readReport(paths.health)?.selected ?? []
	const selection = selectRelays({ stats, settings, previous })

	const publishTo = process.env.RELAY_PROBE_PUBLISH_RELAY?.trim()
	let pubkey: string | undefined
	if (publishTo) {
		const key = loadMonitorKey(paths.key)
		pubkey = monitorPubkey(key)
		const lastByUrl = new Map(fresh.map((sample) => [sample.url, sample]))
		const templates = [monitorAnnouncement(now)]
		for (const stat of stats) {
			const last = lastByUrl.get(stat.url)
			if (last?.ok) templates.push(relayDiscoveryEvent(stat, last, now))
		}
		const result = await publishEvents(publishTo, signAll(templates, key))
		console.log(`[relay-probe] published ${result.ok}/${templates.length} NIP-66 events to ${publishTo}`)
	}

	const report: RelayHealthReport = {
		version: 1,
		generatedAt: now,
		intervalSec: RELAY_PROBE_INTERVAL_SEC,
		...(pubkey ? { monitorPubkey: pubkey } : {}),
		relays: stats,
		selected: selection.urls,
	}
	writeReport(paths.health, report)
	const up = fresh.filter((sample) => sample.ok).length
	console.log(`[relay-probe] ${up}/${fresh.length} up; mode ${settings.mode}; selected ${selection.urls.join(', ') || '(manual list)'}`)
}

await main()
process.exit(0)
