import { afterEach, describe, expect, test } from 'bun:test'
import type { NostrEvent } from 'nostr-tools'
import { createIndexedDbEventDatabase, flushIndexedDbEventDatabase, resetIndexedDbEventDatabasesForTest } from './indexedDbEventDatabase'

const event = (id: string, kind = 1, created_at = 1): NostrEvent => ({
	id: id.padStart(64, '0'),
	pubkey: 'a'.repeat(64),
	kind,
	created_at,
	content: '',
	sig: 'b'.repeat(128),
	tags: [],
})

/** A stand-in for applesauce-indexeddb that counts what reaches it. */
function fakeIdb(saved: NostrEvent[] = []) {
	const rows = new Map(saved.map((e) => [e.id, e]))
	const calls = { open: 0, add: 0, remove: 0, getAll: 0 }
	const open = (async () => {
		calls.open++
		return {
			db: {
				getAll: async () => {
					calls.getAll++
					return [...rows.values()].map((e) => ({ event: e }))
				},
			},
			add: async (e: NostrEvent) => {
				calls.add++
				rows.set(e.id, e)
				return e
			},
			remove: async (id: string) => {
				calls.remove++
				return rows.delete(id)
			},
			removeByFilters: async () => 0,
			getByFilters: async () => [...rows.values()],
		}
	}) as never
	return { open, rows, calls }
}

afterEach(() => resetIndexedDbEventDatabasesForTest())

describe('memory-first event database (ADR-0033)', () => {
	test('nothing opens IndexedDB until the first use (ADR-0031 may delete it first)', async () => {
		const idb = fakeIdb()
		const db = createIndexedDbEventDatabase('t1', { open: idb.open, hasIndexedDb: true })!
		expect(idb.calls.open).toBe(0)
		await db.hasEvent('x')
		expect(idb.calls.open).toBe(1)
	})

	test('saved events load once, in one request, and reads come from memory', async () => {
		const idb = fakeIdb([event('1'), event('2')])
		const db = createIndexedDbEventDatabase('t2', { open: idb.open, hasIndexedDb: true })!
		expect((await db.getByFilters({ kinds: [1] })).length).toBe(2)
		expect(await db.hasEvent(event('1').id)).toBe(true)
		expect(idb.calls.getAll).toBe(1)
	})

	test('a write is readable at once and reaches IndexedDB in one background batch', async () => {
		const idb = fakeIdb()
		const db = createIndexedDbEventDatabase('t3', { open: idb.open, hasIndexedDb: true })!
		await db.add(event('1'))
		await db.add(event('2'))
		expect(await db.hasEvent(event('2').id)).toBe(true)
		expect(idb.calls.add).toBe(0)
		await flushIndexedDbEventDatabase('t3')
		expect(idb.calls.add).toBe(2)
		expect(idb.rows.size).toBe(2)
	})

	test('a removal drops a queued write and removes the saved copy', async () => {
		const idb = fakeIdb([event('1')])
		const db = createIndexedDbEventDatabase('t4', { open: idb.open, hasIndexedDb: true })!
		await db.add(event('2'))
		await db.remove(event('2').id)
		await db.remove(event('1').id)
		await flushIndexedDbEventDatabase('t4')
		expect(idb.calls.add).toBe(0)
		expect(idb.rows.size).toBe(0)
		expect(await db.hasEvent(event('1').id)).toBe(false)
	})

	test('two stores on one name share the same cache', async () => {
		const idb = fakeIdb()
		const a = createIndexedDbEventDatabase('t5', { open: idb.open, hasIndexedDb: true })!
		const b = createIndexedDbEventDatabase('t5', { open: idb.open, hasIndexedDb: true })!
		await a.add(event('1'))
		expect(await b.hasEvent(event('1').id)).toBe(true)
		expect(idb.calls.open).toBe(1)
	})

	test('when IndexedDB fails to open, the cache still works in memory', async () => {
		const failing = (async () => {
			throw new Error('blocked')
		}) as never
		const db = createIndexedDbEventDatabase('t6', { open: failing, hasIndexedDb: true })!
		await db.add(event('1'))
		expect(await db.hasEvent(event('1').id)).toBe(true)
		await flushIndexedDbEventDatabase('t6')
	})

	test('no IndexedDB at all: the adapter falls back to its own memory default', () => {
		expect(createIndexedDbEventDatabase('t7', { hasIndexedDb: false })).toBeUndefined()
	})
})
