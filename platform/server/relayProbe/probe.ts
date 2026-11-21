/**
 * One relay probe (ADR-0035): open a socket, ask for one kind-0 event, time
 * the EOSE, close. A sample is up when the EOSE arrives before the timeout.
 */

import type { RelayProbeSample } from '@sdk/config/relaySelection'

export const RELAY_PROBE_TIMEOUT_MS = 8000

export interface ProbeDeps {
	/** WebSocket constructor; Bun's global by default. */
	WebSocketImpl?: typeof WebSocket
	now?: () => number
	timeoutMs?: number
}

export function probeRelay(url: string, deps: ProbeDeps = {}): Promise<RelayProbeSample> {
	const WS = deps.WebSocketImpl ?? WebSocket
	const now = deps.now ?? (() => performance.now())
	const timeoutMs = deps.timeoutMs ?? RELAY_PROBE_TIMEOUT_MS
	const at = Math.floor(Date.now() / 1000)
	const started = now()
	let openMs: number | null = null
	let reqAt = 0

	return new Promise((resolve) => {
		let done = false
		let socket: WebSocket | null = null
		const finish = (ok: boolean, eoseMs: number | null, error?: string) => {
			if (done) return
			done = true
			clearTimeout(timer)
			try {
				if (socket && socket.readyState === 1) socket.send(JSON.stringify(['CLOSE', 'probe']))
				socket?.close()
			} catch {
				// already gone
			}
			resolve({ url, at, ok, openMs, eoseMs, ...(error ? { error } : {}) })
		}
		const timer = setTimeout(() => finish(false, null, openMs === null ? 'connect timeout' : 'no EOSE in time'), timeoutMs)
		try {
			socket = new WS(url)
		} catch (error) {
			finish(false, null, error instanceof Error ? error.message : 'cannot connect')
			return
		}
		socket.onopen = () => {
			openMs = Math.round(now() - started)
			reqAt = now()
			socket?.send(JSON.stringify(['REQ', 'probe', { kinds: [0], limit: 1 }]))
		}
		socket.onmessage = (message) => {
			let data: unknown
			try {
				data = JSON.parse(String(message.data))
			} catch {
				return
			}
			if (!Array.isArray(data)) return
			if (data[0] === 'EOSE' && data[1] === 'probe') finish(true, Math.round(now() - reqAt))
			else if (data[0] === 'CLOSED' && data[1] === 'probe') finish(false, null, `refused: ${String(data[2] ?? '').slice(0, 120)}`)
		}
		socket.onerror = () => finish(false, null, openMs === null ? 'cannot connect' : 'socket error')
		socket.onclose = () => finish(false, null, openMs === null ? 'cannot connect' : 'closed before EOSE')
	})
}

/** Probe a list a few at a time, so the server opens only a handful of sockets at once. */
export async function probeRelays(urls: readonly string[], concurrency = 6, deps: ProbeDeps = {}): Promise<RelayProbeSample[]> {
	const out: RelayProbeSample[] = []
	let next = 0
	const worker = async () => {
		while (next < urls.length) {
			const url = urls[next++]
			out.push(await probeRelay(url, deps))
		}
	}
	await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker))
	return out.sort((a, b) => urls.indexOf(a.url) - urls.indexOf(b.url))
}
