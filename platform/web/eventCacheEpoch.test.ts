import { describe, expect, test } from 'bun:test'
import {
	EVENT_CACHE_CODE_EPOCH,
	EVENT_CACHE_EPOCH_KEY,
	eventCacheStamp,
	reconcileEventCacheEpoch,
	type EventCacheDeps,
} from './eventCacheEpoch'

type Outcome = 'success' | 'error' | 'hang' | 'throw'

function fakes(stored: string | null, outcome: Outcome = 'success') {
	const values = new Map<string, string>()
	if (stored !== null) values.set(EVENT_CACHE_EPOCH_KEY, stored)
	const deleted: string[] = []
	const deps: EventCacheDeps = {
		storage: { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => void values.set(k, v) },
		indexedDB: {
			deleteDatabase: (name: string) => {
				if (outcome === 'throw') throw new Error('nope')
				deleted.push(name)
				const request = {} as IDBOpenDBRequest
				if (outcome !== 'hang')
					queueMicrotask(() => (outcome === 'success' ? request.onsuccess : request.onerror)?.call(request, new Event(outcome)))
				return request
			},
		},
		databaseName: 'events',
		timeoutMs: 20,
	}
	return { deps, deleted, stamp: () => values.get(EVENT_CACHE_EPOCH_KEY) ?? null }
}

describe('saved relay events follow the epoch (ADR-0031)', () => {
	test('the stamp is the code epoch, joined with the server epoch when set', () => {
		expect(eventCacheStamp(undefined)).toBe(EVENT_CACHE_CODE_EPOCH)
		expect(eventCacheStamp('  ')).toBe(EVENT_CACHE_CODE_EPOCH)
		expect(eventCacheStamp('chain-2')).toBe(`${EVENT_CACHE_CODE_EPOCH}|chain-2`)
	})

	test('a matching stamp keeps the cache and deletes nothing', async () => {
		const f = fakes(eventCacheStamp('chain-2'))
		expect(await reconcileEventCacheEpoch('chain-2', f.deps)).toBe('kept')
		expect(f.deleted).toEqual([])
	})

	test('a first visit or a moved epoch deletes once, then stamps', async () => {
		const first = fakes(null)
		expect(await reconcileEventCacheEpoch(undefined, first.deps)).toBe('cleared')
		expect(first.deleted).toEqual(['events'])
		expect(first.stamp()).toBe(EVENT_CACHE_CODE_EPOCH)
		expect(await reconcileEventCacheEpoch(undefined, first.deps)).toBe('kept')

		const moved = fakes(eventCacheStamp('chain-1'))
		expect(await reconcileEventCacheEpoch('chain-2', moved.deps)).toBe('cleared')
		expect(moved.stamp()).toBe(eventCacheStamp('chain-2'))
	})

	test('a delete that fails, hangs or throws leaves the stamp so the next load retries', async () => {
		for (const outcome of ['error', 'hang', 'throw'] as const) {
			const f = fakes('old', outcome)
			expect(await reconcileEventCacheEpoch(undefined, f.deps)).toBe('blocked')
			expect(f.stamp()).toBe('old')
		}
	})

	test('no storage or no IndexedDB is a no-op', async () => {
		expect(await reconcileEventCacheEpoch(undefined, { storage: undefined, indexedDB: undefined })).toBe('unavailable')
	})
})
