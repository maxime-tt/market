import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { finalizeEvent, generateSecretKey } from 'nostr-tools'
import { ARENA_LOT_SEED_ID, takeArenaLotSeed } from './arenaLotSeed'

// The repo has no DOM in its test runner: a one-element document is all the
// seed reader touches (getElementById, textContent, remove).
let element: { id: string; textContent: string; remove(): void } | null = null
const g = globalThis as { document?: unknown }
const previous = g.document
beforeAll(() => {
	g.document = { getElementById: (id: string) => (element && element.id === id ? element : null) }
})
afterAll(() => {
	g.document = previous
})

const key = generateSecretKey()
const signed = finalizeEvent({ kind: 1440, created_at: 1000, tags: [['d', 'lot-1']], content: '{}' }, key)

function put(seed: unknown): void {
	element = {
		id: ARENA_LOT_SEED_ID,
		textContent: JSON.stringify(seed),
		remove() {
			element = null
		},
	}
}

afterEach(() => {
	element = null
})

describe('takeArenaLotSeed (ADR-0069)', () => {
	test('returns the verified events for the lot it names, once', () => {
		put({ v: 1, d: 'lot-1', seller: null, at: 5000, events: [signed] })
		expect(takeArenaLotSeed('lot-1', null, 5010)?.map((e) => e.id)).toEqual([signed.id])
		expect(takeArenaLotSeed('lot-1', null, 5010)).toBeNull()
	})

	test('ignores another lot, another seller, or a stale seed', () => {
		put({ v: 1, d: 'lot-1', seller: null, at: 5000, events: [signed] })
		expect(takeArenaLotSeed('lot-2', null, 5000)).toBeNull()
		put({ v: 1, d: 'lot-1', seller: null, at: 5000, events: [signed] })
		expect(takeArenaLotSeed('lot-1', 'f'.repeat(64), 5000)).toBeNull()
		put({ v: 1, d: 'lot-1', seller: null, at: 5000, events: [signed] })
		expect(takeArenaLotSeed('lot-1', null, 5100)).toBeNull()
	})

	test('drops an event whose signature does not verify', () => {
		put({ v: 1, d: 'lot-1', seller: null, at: 5000, events: [{ ...signed, content: '{"tampered":1}' }, signed] })
		expect(takeArenaLotSeed('lot-1', null, 5000)?.map((e) => e.id)).toEqual([signed.id])
	})
})
