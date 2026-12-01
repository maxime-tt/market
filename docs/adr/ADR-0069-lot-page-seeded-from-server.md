# ADR-0069: A lot page's shell carries the lot's relay events

Status: Accepted (2026-12-01)

## Context

A cold `/auctions/:d` showed "Reading this auction from relays…" until three things had happened in turn:

1. The app booted, at about 1.3 s.
2. The browser opened its sockets to our relay one at a time (ADR-0068).
3. The lot REQ was answered.

The lot showed at 2.1–2.5 s. The server sits next to that relay.

## Decision

`GET /auctions/:auctionId` (with optional `?seller=`) serves the shell with a `<script type="application/json" id="__AR_LOT__">` element in its head.

- **Server read.** The element holds the signed events the server read for the same lot-scoped filters the page uses: `arenaLotFilters`, then `arenaLotFollowUpFilters` once the create is in.
- **Server limits.**
  - The relay read has a 450 ms deadline. Follow-ups get a 150 ms window after the create arrives, and only those that reached EOSE in it are kept: the coordinate-tagged 1443/1444 and 1449 queries take 0.5–0.7 s on the relay.
  - The seed holds at most 400 events.
  - `d` must match `[A-Za-z0-9._:-]{1,128}` and `seller` must be 64-hex.
  - The JSON is escaped for a script element.
- **Fallback.** Any failure serves the plain shell, exactly like the catch-all.
- **Browser use.** `takeArenaLotSeed` uses the seed once and only for the lot it names. It ignores a seed more than 60 s old (a page restored from cache) and checks every event's signature.
- **Accumulator.** `seedArenaSurfacesAccumulator` puts the events into the lot read's accumulator as if a read of our relay had reached its boundary. The live read then runs as before and merges into the same accumulator, so its events, health and refusals take over as soon as it answers.

## Consequences

- The lot shows when the app boots instead of after the relay round trips.
- The server keeps one socket to our relay open between page loads, so a lot page pays no handshake. HTML for a lot page waits up to 450 ms longer (measured about 0.3 s with a fresh socket per request) for the server's relay read. On the server the read takes milliseconds, and the shell fetch runs in parallel.
- For up to a second the page can show the server's moment of the lot rather than the browser's. That is the same order of staleness as any relay read, and the live read replaces it.
- The seed adds no trust. The events are the relay's own signed events, verified in the browser.
