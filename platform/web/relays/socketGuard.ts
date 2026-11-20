/**
 * One guard over every relay WebSocket the page opens (ADR-0032).
 *
 * NDK, applesauce and nostr-tools each create their own sockets and none of
 * them closes a socket that is still CONNECTING. A browser lets only one
 * WebSocket handshake per server address wait at a time (RFC 6455 §4.1), so
 * one handshake that never answers holds every later socket to that address,
 * silently, until the tab or browser is closed. That is how a Brave session
 * lost every auction read while the same site worked in a private window.
 *
 * The guard wraps the global WebSocket once, at boot, before any relay client
 * starts:
 *   - a socket that is not OPEN within CONNECT_TIMEOUT_MS is closed, which
 *     aborts the handshake, frees the browser's per-address slot and hands the
 *     library its normal close event to retry or give up on;
 *   - a relay that fails DEAD_AFTER_FAILURES times in a row with no successful
 *     open is marked dead for DEAD_FOR_MS and listeners are told, so relay
 *     clients can drop it instead of reconnecting forever. Dead marks are
 *     saved in localStorage so the next page load skips them too.
 *
 * The app relay is never marked dead: it is the one relay the instance cannot
 * work without, and dropping it would hide a real outage behind silence.
 */
import { normalizeRelayUrl } from '@sdk/config/relayHealth'

export const CONNECT_TIMEOUT_MS = 8_000
export const DEAD_AFTER_FAILURES = 3
export const DEAD_FOR_MS = 15 * 60_000
export const DEAD_RELAYS_STORAGE_KEY = 'plebeian_dead_relays'

type DeadListener = (url: string) => void

interface GuardState {
	failures: Map<string, number>
	deadUntil: Map<string, number>
	listeners: Set<DeadListener>
	protect: () => string | undefined
	now: () => number
	storage: Pick<Storage, 'getItem' | 'setItem'> | null
}

const state: GuardState = {
	failures: new Map(),
	deadUntil: new Map(),
	listeners: new Set(),
	protect: () => undefined,
	now: () => Date.now(),
	storage: null,
}

let installed = false

function isProtected(key: string): boolean {
	const main = state.protect()
	return !!main && normalizeRelayUrl(main) === key
}

function save() {
	if (!state.storage) return
	try {
		state.storage.setItem(DEAD_RELAYS_STORAGE_KEY, JSON.stringify(Object.fromEntries(state.deadUntil)))
	} catch {
		// Storage full or blocked: dead marks still hold for this page.
	}
}

function load() {
	if (!state.storage) return
	try {
		const raw = state.storage.getItem(DEAD_RELAYS_STORAGE_KEY)
		if (!raw) return
		const now = state.now()
		for (const [url, until] of Object.entries(JSON.parse(raw) as Record<string, number>)) {
			if (typeof until === 'number' && until > now) state.deadUntil.set(url, until)
		}
	} catch {
		// Corrupt entry: start clean.
	}
}

/** Record a socket that opened: the relay is healthy again. */
export function recordRelayOpen(url: string) {
	const key = normalizeRelayUrl(url)
	state.failures.delete(key)
	if (state.deadUntil.delete(key)) save()
}

/** Record a socket that closed or timed out before it ever opened. */
export function recordRelayFailure(url: string) {
	const key = normalizeRelayUrl(url)
	if (isProtected(key)) return
	const count = (state.failures.get(key) ?? 0) + 1
	state.failures.set(key, count)
	if (count < DEAD_AFTER_FAILURES || isRelayDead(key)) return
	state.deadUntil.set(key, state.now() + DEAD_FOR_MS)
	save()
	console.warn(`Relay ${url} failed ${count} times in a row; skipping it for ${DEAD_FOR_MS / 60_000} minutes`)
	for (const listener of state.listeners) {
		try {
			listener(url)
		} catch (error) {
			console.warn('Dead relay listener failed:', error)
		}
	}
}

export function isRelayDead(url: string): boolean {
	const key = normalizeRelayUrl(url)
	if (isProtected(key)) return false
	const until = state.deadUntil.get(key)
	if (until === undefined) return false
	if (until > state.now()) return true
	state.deadUntil.delete(key)
	state.failures.delete(key)
	save()
	return false
}

/** Called once per relay as it is marked dead. Returns an unsubscribe. */
export function onRelayDead(listener: DeadListener): () => void {
	state.listeners.add(listener)
	return () => state.listeners.delete(listener)
}

export interface SocketGuardOptions {
	/** The app relay: never marked dead. Read lazily, config may load later. */
	protect?: () => string | undefined
	connectTimeoutMs?: number
	/** Test seams. */
	target?: { WebSocket?: typeof WebSocket }
	storage?: Pick<Storage, 'getItem' | 'setItem'> | null
	now?: () => number
}

/** Wrap the global WebSocket. Idempotent; returns false when there is nothing to wrap. */
export function installSocketGuard(options: SocketGuardOptions = {}): boolean {
	const target = options.target ?? (globalThis as { WebSocket?: typeof WebSocket })
	const Native = target.WebSocket
	if (!Native) return false
	if ((Native as unknown as { __plebeianGuard?: boolean }).__plebeianGuard) return true
	if (installed && !options.target) return true

	state.protect = options.protect ?? state.protect
	state.now = options.now ?? state.now
	state.storage = options.storage !== undefined ? options.storage : typeof localStorage !== 'undefined' ? localStorage : null
	load()
	const timeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS

	class GuardedWebSocket extends Native {
		static __plebeianGuard = true

		constructor(url: string | URL, protocols?: string | string[]) {
			super(url, protocols)
			const href = typeof url === 'string' ? url : url.href
			let opened = false
			let settled = false
			const timer = setTimeout(() => {
				if (opened || settled) return
				settled = true
				recordRelayFailure(href)
				try {
					// Aborts the handshake and frees the browser's slot for this address.
					this.close()
				} catch {
					// Already closing.
				}
			}, timeoutMs)
			this.addEventListener('open', () => {
				opened = true
				clearTimeout(timer)
				recordRelayOpen(href)
			})
			this.addEventListener('close', () => {
				clearTimeout(timer)
				if (opened || settled) return
				settled = true
				recordRelayFailure(href)
			})
		}
	}

	target.WebSocket = GuardedWebSocket as unknown as typeof WebSocket
	if (!options.target) installed = true
	return true
}

/** Test-only: forget every failure, dead mark and listener. */
export function resetSocketGuardForTests() {
	state.failures.clear()
	state.deadUntil.clear()
	state.listeners.clear()
	state.protect = () => undefined
	state.now = () => Date.now()
	state.storage = null
	installed = false
}
