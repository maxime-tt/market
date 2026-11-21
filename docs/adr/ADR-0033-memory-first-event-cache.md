# ADR-0033: Memory-First Event Cache and a Calmer Home Page

## Status

Accepted

## Date

2026-11-21

## Related

- `platform/web/indexedDbEventDatabase.ts`: the memory-first database both read contexts open
- `platform/web/storefront/auctionListRead.ts`: `collectAuctionListRead` and `PROGRESS_INTERVAL_MS`
- `platform/web/featured/featuredQueries.ts`: the featured-list live subscription
- ADR-0031 (versioned saved relay events): still deletes the database before anything opens it
- ADR-0032 (relay health): the relay side of the same load-time work

## Context

We measured the home page on a cold browser. The cover lots showed after about 2.4 s, but the "Closing soon" list took 8–10 s on a desktop and never showed within 90 s on a throttled phone. The relays weren't the problem: our relay answers the whole auction request (468 events) in 0.8 s.

A CPU profile showed the browser itself was the bottleneck:

1. **The event cache.** Every event we read is admitted into an `AsyncEventStore` backed by `applesauce-indexeddb`. That database answers a filter by loading each match with its own IndexedDB `get`, and the store runs several lookups per admitted event. The auction read admits events one at a time, so it only got through 185 of 468 before its 8 s deadline. The missing acceptance facts (kind 1449) were then fetched afterwards, so the list waited for both.
2. **A subscription loop.** `useFeaturedSettingsSubscription` listed `queryKey` as an effect dependency. Callers build that array afresh on each render, so every render closed the live subscription and opened a new one: about 115 REQs to our relay in the first 10 s.
3. **Re-projecting per batch.** `collectAuctionListRead` re-projected every lot and re-rendered every block after each small relay batch.

## Decision

- **Reads come from memory.** The browser's event database keeps an in-memory `EventMemory` per database name, filled once from IndexedDB with a single `getAll`. Every read is answered from memory.
- **Writes are batched in the background.** A write lands in memory at once and is queued. Every 250 ms (`EVENT_DATABASE_FLUSH_MS`) the queue goes to IndexedDB, and nothing waits for it. Removals drop any queued write and then remove the saved copy, in order.
- **One cache per name.** Both read contexts open `plebeian-market-events` and share one cache, so they still see each other's events, as they did when both read IndexedDB directly.
- **Opened lazily.** The database opens on first use, never at import, so the ADR-0031 epoch check can still delete it first.
- **Memory only on failure.** If IndexedDB is missing, blocked or fails, the cache runs in memory for that load.
- **The featured subscription opens once.** The query key is kept in a ref. The effect depends only on the app key, the list, NDK and the query client.
- **Progress at most every 250 ms.** `collectAuctionListRead` reports the first batch at once (so the cover lot paints early), then re-projects at most every `PROGRESS_INTERVAL_MS`. The final result is always projected.

## Consequences

Measured on a cold browser against public relays (same build, same machine):

| | Before | After |
|---|---|---|
| Cover lots shown | 2.3 s | 1.4 s |
| Closing soon shown | 8.4 s | 2.4 s |
| Relay requests in the first 15 s | 200–294 | 90–116 |
| Repeat visit, everything shown | 3.5 s | 2.4 s |

- The whole saved cache now sits in memory for the life of the page. It's a few hundred to a few thousand events today. If it grows a lot, we'll add a cap or pruning (`EventMemory.prune`).
- A write made in the last 250 ms before a tab closes may not be saved. Saved events are only a speed-up (ADR-0031), so the next visit reads them from the relays again.
- Two tabs don't see each other's new events until reload. They didn't before either, because each store kept its own memory indexes.
