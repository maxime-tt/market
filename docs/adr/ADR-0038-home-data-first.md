# ADR-0038: Home Data First

## Status

Accepted

## Date

2026-11-21

## Related

- `platform/web/storefront/useNearViewport.ts`: `useNearViewport`
- `platform/web/storefront/MagazineBlockSlots.tsx`: `CategorySectionSlot` reads when near the screen
- `platform/web/auctions/relay/arenaAuctionRead.ts`: `ownRelayFirst`, `PUBLIC_RELAY_HOLD_MS`
- `platform/web/payments/exchangeRatesQuery.ts`: price client starts when the browser is idle
- `scripts/build-web.ts`: home route and API preload links
- ADR-0036 (lighter first screen) and ADR-0037 (smaller first download): this follows on

## Context

After ADR-0037 the JavaScript was smaller, but the home page still took about
10 s to show featured products on a phone-speed link (1.6 Mbit/s, 150 ms RTT).
We measured every relay message on the home page instead of guessing:

- **About 1.37 MB of relay data, 1.15 MB of it from public relays.** nos.lol
  sent 426 KB, offchain.pub 357 KB, Primal 256 KB, Snort 109 KB. Our own relay
  sent about 203 KB.
- **714 KB was the category sections.** Each magazine category section asks
  every relay for 24 listings by tag, even when the section is far below the
  fold.
- **400 KB was public copies of the arena auctions.** These read alongside our
  relay and shared the same bandwidth. Primal, Snort and nos.lol never sent
  EOSE.
- **`/api/config` only started at about 3.8 s**, once the JavaScript had run.
- **The ContextVM price client** builds and signs a gift wrap on its first call,
  about 300 ms of throttled CPU during first paint.

At 200 KB/s the bottleneck is bytes on the wire, not server rendering.

## Decision

1. **Category sections read when they get close.** `CategorySectionSlot` only
   enables its query once a sentinel is within 800 px of the viewport. It stays
   on after that. Without IntersectionObserver it reads at once.
2. **Our relay goes first for arena reads.** Public relays wait until our relay
   reports `caught-up`, or 3 s, whichever comes first. Same relays, same
   filters, same deadline; only the start order changes. Lot pages get the
   same behaviour.
3. **Preload what the home page needs.** The build adds `preload` links for
   `/api/config` and `/api/routes`, and `modulepreload` links for the home
   route chunks (5 chunks, about 17 KB Brotli). These get Brotli quality 11
   like the rest of the first load.
4. **The price client waits for idle.** The first ContextVM call waits for
   `requestIdleCallback` (2 s cap). Its 5 s call timeout starts after that.

## Results

Local build, same live API and relays, Playwright at phone speed. Times are
milliseconds after first HTML.

| Measure                         | Before (main) | After         |
| ------------------------------- | ------------- | ------------- |
| Relay data on first load        | 1,373 KB      | 184 KB        |
| Auctions grid                   | 5.7–5.9 s     | 5.8–6.2 s     |
| Closing soon                    | 8.4–8.5 s     | 7.4–8.6 s     |
| Featured products               | 14.1–14.2 s   | 6.4–6.9 s     |
| `/api/config` and `/api/routes` | after JS      | with the HTML |

Category sections still load as you scroll, and the page ends at the same
height. Smoke test (home, login, product, cart, auctions, dashboard) passes
with no console errors.

### Is the 3 s hold worth it?

Live, Closing soon looked about 0.5 s slower after this change, so we tested
the hold on its own: the same build with the hold at 3 s and at 0, five
alternating runs each, local build against the live API and relays.

| Measure           | Hold 3 s  | No hold     |
| ----------------- | --------- | ----------- |
| Closing soon      | 8.1–9.4 s | 9.2–10.3 s  |
| Featured products | 6.8–7.3 s | 13.8–14.4 s |
| Auctions grid     | 6.1–6.3 s | 5.9–6.2 s   |

The hold makes Closing soon about 1 s faster and halves the featured wait, so
it stays. The live difference was run-to-run noise from the public relays.

## Consequences

- Category sections far down the page show their skeleton for a moment while
  you scroll to them.
- Public relays' arena copies arrive up to 3 s later. Our relay already holds
  every lot on this instance, so the screen doesn't change.
- USD/EUR amounts may appear up to 2 s later on a busy phone. Sats show first.
- Non-home routes also get the home chunk preloads (about 17 KB). Small, and
  they are cached for when you go home.

## Not done

- **Server sends home data with the page.** Bytes, not round trips, were the
  wait, so this is less urgent now. It needs a server render path and is
  @maxime-tt's call.
- **Split the CSS.** One Tailwind v4 file, 552 KB raw, 68 KB Brotli. Splitting
  needs per-chunk Tailwind builds; `bun-plugin-tailwind` doesn't do that yet.
  A first step would be a separate build for the dashboard and page editor.
- **One Nostr stack and one `@noble/curves`.** NDK, applesauce and
  `nostr-tools` are all still here, and NDK pins `@noble/curves` 1.8.1 while
  Bun only applies top-level overrides. Suggested order: move the ContextVM
  client off `nostr-tools` `SimplePool` onto the app pool, then move the
  remaining NDK-only reads, then drop NDK and its noble copy.
