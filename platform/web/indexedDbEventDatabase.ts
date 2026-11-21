import { openIndexedDBEventDatabase } from 'applesauce-indexeddb'
import { EventMemory, type IAsyncEventDatabase } from 'applesauce-core/event-store'
import type { NostrEvent } from 'nostr-tools'

/**
 * The browser host's persistent event database (contract rev 2.21 decision 3), memory first (ADR-0033).
 *
 * `applesauce-indexeddb` answers a filter by loading each matching event with its own IndexedDB `get`, and
 * the store runs several lookups per admitted event. On a cold home page that kept the main thread so busy
 * that the auction read could not drain its queue before its 8 s deadline. So:
 *
 * - **Reads** come from an in-memory `EventMemory`, filled once from IndexedDB with a single `getAll`.
 * - **Writes** land in memory at once and reach IndexedDB in the background, batched, never awaited by a read.
 * - **One cache per database name**, shared by every store that opens it, so the two read contexts keep
 *   seeing each other's events exactly as they did when both read IndexedDB directly.
 *
 * IndexedDB stays a speed-up for the next visit; if it is unavailable or fails, the cache runs in memory only.
 * `sdk/` never imports this module — the host injects the database.
 */
/** The IndexedDB database the browser keeps relay events in (ADR-0031 clears it on an epoch change). */
export const EVENT_DATABASE_NAME = 'plebeian-market-events'

/** How long queued writes wait before one background flush. */
export const EVENT_DATABASE_FLUSH_MS = 250

type Persisted = Awaited<ReturnType<typeof openIndexedDBEventDatabase>>

interface SharedCache {
	memory: EventMemory
	/** Opened on first use, never at import: ADR-0031 may delete the database before anything opens it. */
	ready: Promise<void> | null
	open: () => Promise<void>
	persisted: Persisted | null
	pending: Map<string, NostrEvent>
	timer: ReturnType<typeof setTimeout> | null
	chain: Promise<void>
}

const caches = new Map<string, SharedCache>()

/** Every stored event in one request. Falls back to a filter read if the raw handle is not exposed. */
async function loadAll(persisted: Persisted): Promise<NostrEvent[]> {
	const raw = (persisted as unknown as { db?: { getAll?: (store: string) => Promise<Array<{ event?: NostrEvent }>> } }).db
	if (raw?.getAll) return (await raw.getAll('events')).map((row) => row.event).filter((event): event is NostrEvent => !!event)
	return (await persisted.getByFilters({})) as NostrEvent[]
}

function openShared(name: string, open: typeof openIndexedDBEventDatabase): SharedCache {
	const cache: SharedCache = {
		memory: new EventMemory(),
		ready: null,
		open: () => (cache.ready ??= load()),
		persisted: null,
		pending: new Map(),
		timer: null,
		chain: Promise.resolve(),
	}
	const load = async () => {
		try {
			const persisted = await open({ name })
			cache.persisted = persisted
			for (const event of await loadAll(persisted)) cache.memory.add(event)
		} catch {
			// No IndexedDB (private mode, blocked upgrade, quota): memory only for this load.
			cache.persisted = null
		}
	}
	return cache
}

/** Run one background step after the ones already queued; a failed write never breaks a read. */
function enqueue(cache: SharedCache, step: (persisted: Persisted) => Promise<unknown>): void {
	cache.chain = cache.chain
		.then(async () => {
			await cache.open()
			if (cache.persisted) await step(cache.persisted)
		})
		.catch(() => {})
}

function flush(cache: SharedCache): void {
	cache.timer = null
	const batch = [...cache.pending.values()]
	cache.pending.clear()
	if (batch.length === 0) return
	enqueue(cache, (persisted) => Promise.all(batch.map((event) => persisted.add(event))))
}

function scheduleFlush(cache: SharedCache): void {
	if (cache.timer === null) cache.timer = setTimeout(() => flush(cache), EVENT_DATABASE_FLUSH_MS)
}

export function createIndexedDbEventDatabase(
	name = EVENT_DATABASE_NAME,
	deps: { open?: typeof openIndexedDBEventDatabase; hasIndexedDb?: boolean } = {},
): IAsyncEventDatabase | undefined {
	if (!(deps.hasIndexedDb ?? typeof indexedDB !== 'undefined')) return undefined

	let cache = caches.get(name)
	if (!cache) {
		cache = openShared(name, deps.open ?? openIndexedDBEventDatabase)
		caches.set(name, cache)
	}
	const shared = cache
	const { memory } = shared
	const read = async <T>(fn: () => T): Promise<T> => {
		await shared.open()
		return fn()
	}

	return {
		add: async (event) => {
			await shared.open()
			const stored = memory.add(event)
			shared.pending.set(event.id, event)
			scheduleFlush(shared)
			return stored
		},
		remove: async (event) => {
			await shared.open()
			const id = typeof event === 'string' ? event : event.id
			shared.pending.delete(id)
			const removed = memory.remove(event)
			enqueue(shared, (persisted) => persisted.remove(id))
			return removed
		},
		removeByFilters: async (filters) => {
			await shared.open()
			for (const event of memory.getByFilters(filters)) shared.pending.delete(event.id)
			const count = memory.removeByFilters(filters)
			enqueue(shared, (persisted) => persisted.removeByFilters(filters))
			return count
		},
		hasEvent: (id) => read(() => memory.hasEvent(id)),
		getEvent: (id) => read(() => memory.getEvent(id)),
		hasReplaceable: (kind, pubkey, identifier) => read(() => memory.hasReplaceable(kind, pubkey, identifier)),
		getReplaceable: (kind, pubkey, identifier) => read(() => memory.getReplaceable(kind, pubkey, identifier)),
		getReplaceableHistory: (kind, pubkey, identifier) => read(() => memory.getReplaceableHistory(kind, pubkey, identifier)),
		getByFilters: (filters) => read(() => memory.getByFilters(filters)),
		getTimeline: (filters) => read(() => memory.getTimeline(filters)),
		update: (event) => memory.update(event),
	}
}

/** Write anything still queued now (tests, and before a deliberate reload). */
export async function flushIndexedDbEventDatabase(name = EVENT_DATABASE_NAME): Promise<void> {
	const cache = caches.get(name)
	if (!cache) return
	if (cache.timer) clearTimeout(cache.timer)
	flush(cache)
	await cache.chain
}

/** Forget the shared caches (tests only). */
export function resetIndexedDbEventDatabasesForTest(): void {
	for (const cache of caches.values()) if (cache.timer) clearTimeout(cache.timer)
	caches.clear()
}
