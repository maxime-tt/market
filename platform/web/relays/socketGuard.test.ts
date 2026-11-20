import { afterEach, describe, expect, test } from 'bun:test'
import { DEAD_AFTER_FAILURES, DEAD_FOR_MS, installSocketGuard, isRelayDead, onRelayDead, resetSocketGuardForTests } from './socketGuard'

/** A socket that never answers unless told to; no network (ADR-0005). */
class FakeSocket extends EventTarget {
	static made: FakeSocket[] = []
	closed = false
	constructor(public url: string) {
		super()
		FakeSocket.made.push(this)
	}
	open() {
		this.dispatchEvent(new Event('open'))
	}
	close() {
		if (this.closed) return
		this.closed = true
		this.dispatchEvent(new Event('close'))
	}
}

function guarded(opts: { now?: () => number; protect?: () => string | undefined; storage?: Map<string, string> } = {}) {
	const target = { WebSocket: FakeSocket as unknown as typeof WebSocket }
	const store = opts.storage
	installSocketGuard({
		target,
		connectTimeoutMs: 5,
		now: opts.now,
		protect: opts.protect,
		storage: store ? { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) } : null,
	})
	return target.WebSocket as unknown as new (url: string) => FakeSocket
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

afterEach(() => {
	resetSocketGuardForTests()
	FakeSocket.made = []
})

describe('socket guard (ADR-0032)', () => {
	test('closes a handshake that never opens', async () => {
		const WS = guarded()
		const ws = new WS('wss://stuck.example')
		await wait(20)
		expect(ws.closed).toBe(true)
	})

	test('leaves an opened socket alone', async () => {
		const WS = guarded()
		const ws = new WS('wss://ok.example')
		ws.open()
		await wait(20)
		expect(ws.closed).toBe(false)
	})

	test('marks a relay dead after repeated failures, then forgives it', async () => {
		let now = 1_000
		const dead: string[] = []
		const WS = guarded({ now: () => now })
		onRelayDead((url) => dead.push(url))
		for (let i = 0; i < DEAD_AFTER_FAILURES; i++) new WS('wss://down.example').close()
		expect(isRelayDead('wss://down.example/')).toBe(true)
		expect(dead).toEqual(['wss://down.example'])
		now += DEAD_FOR_MS + 1
		expect(isRelayDead('wss://down.example')).toBe(false)
	})

	test('an open in between resets the count', () => {
		const WS = guarded()
		for (let i = 0; i < DEAD_AFTER_FAILURES - 1; i++) new WS('wss://wobbly.example').close()
		new WS('wss://wobbly.example').open()
		for (let i = 0; i < DEAD_AFTER_FAILURES - 1; i++) new WS('wss://wobbly.example').close()
		expect(isRelayDead('wss://wobbly.example')).toBe(false)
	})

	test('never marks the app relay dead', () => {
		const WS = guarded({ protect: () => 'wss://relay.app.example' })
		for (let i = 0; i < DEAD_AFTER_FAILURES + 2; i++) new WS('wss://relay.app.example/').close()
		expect(isRelayDead('wss://relay.app.example')).toBe(false)
	})

	test('dead marks survive a reload', () => {
		const storage = new Map<string, string>()
		const WS = guarded({ storage })
		for (let i = 0; i < DEAD_AFTER_FAILURES; i++) new WS('wss://down.example').close()
		resetSocketGuardForTests()
		guarded({ storage })
		expect(isRelayDead('wss://down.example')).toBe(true)
	})
})
