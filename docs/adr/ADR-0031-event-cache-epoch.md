# ADR-0031: Versioned Saved Relay Events

## Status

Accepted

## Date

2026-11-20

## Related

- `platform/web/eventCacheEpoch.ts`: the stamp and the one-time delete
- `platform/web/indexedDbEventDatabase.ts`: the `plebeian-market-events` database
- `platform/web/boot.ts`: runs the check right after `/api/config`
- `platform/server/http/config.ts`: `eventCacheEpoch` from `EVENT_CACHE_EPOCH`

## Context

The browser saves every relay event it reads in IndexedDB, and nothing ever clears it. When the facts behind those events change, for example after a validator upgrade, a chain reset, a relay purge or a new cache format, the saved copy can keep a page on old data. Until now, the only fix was for each person to clear their site data by hand.

## Decision

- Saved events carry an **epoch**. It's the code's `EVENT_CACHE_CODE_EPOCH`, joined with the server's optional `eventCacheEpoch` (set with `EVENT_CACHE_EPOCH`).
- On boot, after `/api/config` and before any read opens the database, the browser compares the epoch with the stamp it stored (`plebeian_event_cache_epoch` in localStorage). If they differ, it deletes `plebeian-market-events` once and writes the new stamp.
- The stamp is only written after the delete succeeds. If another tab holds the database open, or the delete fails or takes longer than 3 seconds, the stamp stays as it was, so the next load tries again.
- Saved events are only a speed-up, so dropping them loses nothing. The next reads refill the database from the relays.

## Consequences

- Operators can bump `EVENT_CACHE_EPOCH` after a validator upgrade or a chain reset, and every visitor starts fresh on their next load. No deploy is needed.
- Developers bump `EVENT_CACHE_CODE_EPOCH` when the saved-event format, or the facts a surface reads from it, change.
- The first load after a change is a little slower while the database refills.
- Shipping this clears every browser's saved events once, because no browser has a stamp yet.
