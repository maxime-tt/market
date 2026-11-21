# ADR-0036: Lighter First Screen on Slow Links

## Status

Accepted

## Date

2026-11-21

## Related

- `deploy-simple/relay/cmd/market-relay/compression.go`: `enableCompression`
- `platform/web/applesauceIo.ts`: `RelayLane`, `createRelayStream({ lane })`
- `platform/web/sdkNostrIo.ts`: `bulkLaneFor`
- `platform/web/storefront/MagazineBlockSlots.tsx`: `useShowcaseProducts`
- `platform/web/auctions/relay/arenaAuctionRead.ts`: `createWebArenaAuctionRead`
- `scripts/ops/seed-media-optimize.sh`, `docs/seed-media.md`
- ADR-0034 (arena read order): this is the compression follow-up it names
- ADR-0032 (relay health): its socket guard covers the new socket too

## Context

On a phone-speed link (1.6 Mbit/s, 150 ms RTT) the home page took ~10 s to show
the auction bento and featured products often never arrived inside 60 s. Three
things got in the way:

1. **Uncompressed relay frames.** The auction read pulls ~593 KB of JSON from our
   relay. Our relay (khatru) never offers `permessage-deflate`, so every byte
   goes over the wire as-is. Measured on the live REQ: per-frame deflate brings
   it to ~281 KB.
2. **One socket for everything.** Every read shares one pool, so one socket per
   relay. The featured-products REQ sits behind the auction answer on that
   socket and waits for all of it.
3. **Big seed photos.** The 38 test photos in `/seed-media/` are 1200–1450 px,
   97–393 KB each (7.4 MB total) with no cache header, so every visit downloads
   them again.

## Decision

1. **Our relay negotiates `permessage-deflate`.** `enableCompression` flips
   `EnableCompression` on khatru's WebSocket upgrader. khatru keeps that
   upgrader unexported, so we reach it by field name and type; if a khatru
   update changes it, the relay logs a warning and serves plain frames. Clients
   that don't ask for compression get plain frames, as before. No context
   takeover (the library doesn't support it), so each frame is compressed alone.
2. **The auction read uses a second pool, for our relay only.** `RelayLane` is
   `shared` (the app pool, unchanged) or `bulk` (a second `RelayPool`). The
   arena read asks `bulkLaneFor(url)`: our own relay gets `bulk`, every public
   relay stays `shared`. So each visitor opens exactly one extra socket, to our
   own relay, and small reads (featured products, profiles) no longer queue
   behind the big one. The connection truth the read checks at its deadline
   (`webRelayConnected`) reads the same lane.
3. **Seed photos are re-encoded in place and cached.** At most 960 px on the
   long side, JPEG quality 70, progressive, metadata stripped. Same file names,
   so no events change. Originals stay in `.orig/`. Caddy sends
   `Cache-Control: public, max-age=86400` on `/seed-media/*`. Blossom blobs
   already send `immutable` for a year and are left alone.

4. **Featured products get a socket of their own too** (added 2026-11-21).
   `RelayLane` gains `featured`, a third pool. The home page's featured-products
   read (`useShowcaseProducts`) asks our relay over it; public relays in the
   same read stay on the shared pool (`laneRequest` splits the two and merges
   the answers). So the featured cards don't wait behind profile and product
   reads on the shared socket either. One more socket per visitor, again to our
   own relay only. The featured list itself (kind 30405) already goes through
   NDK's own socket.

## Consequences

- Fewer bytes from our relay for every client that supports deflate (all
  current browsers). Costs a little CPU on the relay per frame.
- Two more WebSockets per visitor (bulk and featured), to our own relay only. The socket guard
  (ADR-0032) still applies to it.
- The upgrader hook depends on a khatru internal. The relay test
  (`compression_test.go`) fails if it stops working, so a dependency bump
  shows it in CI.
- Seed photos lose resolution above 960 px. Lot pages on a large screen show
  them a little softer; cards and the home page look the same.

## Not done

- Context takeover compression (would bring the auction read to ~109 KB). Needs
  a WebSocket library that supports it.
- Responsive `srcset` variants for uploaded Blossom images. Uploads are already
  WebP and small; revisit if that changes.
