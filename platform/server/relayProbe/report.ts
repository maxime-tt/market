/**
 * The probe's files and its NIP-66 events (ADR-0035). No sockets here except
 * the one publish; `run.ts` wires it together.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate, type VerifiedEvent } from 'nostr-tools/pure'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import type { RelayHealthReport, RelayProbeSample, RelayStat } from '@sdk/config/relaySelection'
import { RELAY_PROBE_TIMEOUT_MS } from './probe'

export const RELAY_PROBE_INTERVAL_SEC = 15 * 60
const WEEK = 7 * 24 * 60 * 60

export interface ProbePaths {
	health: string
	samples: string
	key: string
}

/** Everything lives beside the health file: `RELAY_HEALTH_FILE` or `./data/relay-health.json`. */
export function probePaths(healthFile = process.env.RELAY_HEALTH_FILE || './data/relay-health.json'): ProbePaths {
	const dir = dirname(healthFile)
	return { health: healthFile, samples: join(dir, 'relay-probe-samples.jsonl'), key: join(dir, 'relay-monitor.key') }
}

function writeAtomic(path: string, data: string): void {
	mkdirSync(dirname(path), { recursive: true })
	const tmp = `${path}.tmp`
	writeFileSync(tmp, data)
	renameSync(tmp, path)
}

export function readSamples(path: string): RelayProbeSample[] {
	if (!existsSync(path)) return []
	const out: RelayProbeSample[] = []
	for (const line of readFileSync(path, 'utf8').split('\n')) {
		if (!line.trim()) continue
		try {
			out.push(JSON.parse(line) as RelayProbeSample)
		} catch {
			// a torn line from a crash: skip it
		}
	}
	return out
}

/** Keep 7 days; rewrite the whole file (a few thousand short lines). */
export function writeSamples(path: string, samples: readonly RelayProbeSample[], now: number): RelayProbeSample[] {
	const kept = samples.filter((sample) => sample.at >= now - WEEK)
	writeAtomic(path, kept.map((sample) => JSON.stringify(sample)).join('\n') + '\n')
	return kept
}

export function readReport(path: string): RelayHealthReport | null {
	try {
		const report = JSON.parse(readFileSync(path, 'utf8')) as RelayHealthReport
		return report && report.version === 1 && Array.isArray(report.relays) ? report : null
	} catch {
		return null
	}
}

export function writeReport(path: string, report: RelayHealthReport): void {
	writeAtomic(path, JSON.stringify(report, null, '\t') + '\n')
}

/** The monitor's own key, made on first use, readable only by its owner. */
export function loadMonitorKey(path: string): Uint8Array {
	if (existsSync(path)) return hexToBytes(readFileSync(path, 'utf8').trim())
	const key = generateSecretKey()
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, bytesToHex(key) + '\n', { mode: 0o600 })
	chmodSync(path, 0o600)
	return key
}

export function monitorPubkey(key: Uint8Array): string {
	return getPublicKey(key)
}

/** NIP-66 kind 10166: who we are and what we check. */
export function monitorAnnouncement(now: number): EventTemplate {
	const timeout = String(RELAY_PROBE_TIMEOUT_MS)
	return {
		kind: 10166,
		created_at: now,
		content: 'Plebeian relay monitor: opens a socket and reads one event, every 15 minutes. ADR-0035.',
		tags: [
			['frequency', String(RELAY_PROBE_INTERVAL_SEC)],
			['timeout', 'open', timeout],
			['timeout', 'read', timeout],
			['c', 'open'],
			['c', 'read'],
		],
	}
}

/** NIP-66 kind 30166 for one relay that answered its last probe. */
export function relayDiscoveryEvent(stat: RelayStat, last: RelayProbeSample, now: number): EventTemplate {
	const tags: string[][] = [['d', stat.url]]
	if (last.openMs !== null) tags.push(['rtt-open', String(last.openMs)])
	if (last.eoseMs !== null) tags.push(['rtt-read', String(last.eoseMs)])
	if (stat.uptime24h !== null) tags.push(['uptime-24h', stat.uptime24h.toFixed(3)])
	if (stat.uptime7d !== null) tags.push(['uptime-7d', stat.uptime7d.toFixed(3)])
	tags.push(['n', 'clearnet'])
	return { kind: 30166, created_at: now, content: '', tags }
}

export function signAll(templates: readonly EventTemplate[], key: Uint8Array): VerifiedEvent[] {
	return templates.map((template) => finalizeEvent(template, key))
}

/** Publish to one relay (ours) and wait for each OK, up to `timeoutMs` in total. */
export function publishEvents(url: string, events: readonly VerifiedEvent[], timeoutMs = 10_000): Promise<{ ok: number; failed: number }> {
	return new Promise((resolve) => {
		let ok = 0
		let failed = 0
		const pending = new Set(events.map((event) => event.id))
		const socket = new WebSocket(url)
		const finish = () => {
			clearTimeout(timer)
			try {
				socket.close()
			} catch {
				// already closed
			}
			resolve({ ok, failed: failed + pending.size })
		}
		const timer = setTimeout(finish, timeoutMs)
		socket.onopen = () => {
			for (const event of events) socket.send(JSON.stringify(['EVENT', event]))
			if (events.length === 0) finish()
		}
		socket.onmessage = (message) => {
			try {
				const data = JSON.parse(String(message.data))
				if (Array.isArray(data) && data[0] === 'OK' && pending.delete(data[1])) {
					if (data[2] === true) ok++
					else failed++
					if (pending.size === 0) finish()
				}
			} catch {
				// not ours
			}
		}
		socket.onerror = finish
	})
}
