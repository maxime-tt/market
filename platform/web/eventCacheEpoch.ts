import { EVENT_DATABASE_NAME } from '@platform/web/indexedDbEventDatabase'

/**
 * Saved relay events, versioned (ADR-0031).
 *
 * The browser keeps every relay event it reads in IndexedDB and nothing ever
 * clears it. When the facts behind those events change underneath it (a
 * validator upgrade, a chain reset, a relay purge, a new cache format), the
 * saved copy can keep a page on old data that the relays no longer agree with.
 *
 * So the cache carries an epoch: the code's own {@link EVENT_CACHE_CODE_EPOCH},
 * joined with the server's optional `eventCacheEpoch` (`EVENT_CACHE_EPOCH`).
 * When the stamp a browser stored differs from the current one, it deletes the
 * database once, before any read opens it, and the next reads refill it from
 * the relays. Saved events are only a speed-up, so dropping them loses nothing.
 */

/** Bump when the saved-event format or the facts a surface reads from it change. */
export const EVENT_CACHE_CODE_EPOCH = '2026-11-20'

export const EVENT_CACHE_EPOCH_KEY = 'plebeian_event_cache_epoch'

/** How long a delete may wait on another open tab before it gives up for this load. */
export const EVENT_CACHE_DELETE_TIMEOUT_MS = 3_000

export type EventCacheReconcile = 'kept' | 'cleared' | 'blocked' | 'unavailable'

export interface EventCacheDeps {
	storage: Pick<Storage, 'getItem' | 'setItem'> | undefined
	indexedDB: Pick<IDBFactory, 'deleteDatabase'> | undefined
	databaseName?: string
	timeoutMs?: number
}

export function eventCacheStamp(serverEpoch: string | undefined): string {
	const server = serverEpoch?.trim()
	return server ? `${EVENT_CACHE_CODE_EPOCH}|${server}` : EVENT_CACHE_CODE_EPOCH
}

function browserDeps(): EventCacheDeps {
	let storage: Storage | undefined
	try {
		storage = typeof localStorage === 'undefined' ? undefined : localStorage
	} catch {
		storage = undefined
	}
	return { storage, indexedDB: typeof indexedDB === 'undefined' ? undefined : indexedDB }
}

function deleteDatabase(factory: Pick<IDBFactory, 'deleteDatabase'>, name: string, timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		let settled = false
		const done = (ok: boolean) => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			resolve(ok)
		}
		const timer = setTimeout(() => done(false), timeoutMs)
		try {
			const request = factory.deleteDatabase(name)
			request.onsuccess = () => done(true)
			request.onerror = () => done(false)
			// Another tab holds it open: `onsuccess` follows once that tab lets go,
			// or the timeout leaves the stamp unwritten so the next load tries again.
			request.onblocked = () => {}
		} catch {
			done(false)
		}
	})
}

/**
 * Drops the saved relay events when the epoch moved. The stamp is written only
 * after the delete succeeded, so a blocked delete is retried on the next load.
 */
export async function reconcileEventCacheEpoch(
	serverEpoch: string | undefined,
	deps: EventCacheDeps = browserDeps(),
): Promise<EventCacheReconcile> {
	const { storage, indexedDB: factory } = deps
	if (!storage || !factory) return 'unavailable'

	const stamp = eventCacheStamp(serverEpoch)
	let stored: string | null = null
	try {
		stored = storage.getItem(EVENT_CACHE_EPOCH_KEY)
	} catch {
		return 'unavailable'
	}
	if (stored === stamp) return 'kept'

	const deleted = await deleteDatabase(factory, deps.databaseName ?? EVENT_DATABASE_NAME, deps.timeoutMs ?? EVENT_CACHE_DELETE_TIMEOUT_MS)
	if (!deleted) return 'blocked'
	try {
		storage.setItem(EVENT_CACHE_EPOCH_KEY, stamp)
	} catch {
		// Private modes can refuse writes; the delete still happened.
	}
	return 'cleared'
}
