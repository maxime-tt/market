# ADR-0037: Smaller First Download

## Status

Accepted

## Date

2026-11-21

## Related

- `scripts/routeSplitPlugin.ts`: `routeSplitPlugin`
- `scripts/build-web.ts`: route split hook, Brotli pass
- `platform/server/http/prebuilt.ts`: `servePrebuiltAsset`, `acceptsBrotli`
- `platform/web/app/SheetRegistry.tsx`, `platform/web/app/DialogRegistry.tsx`: lazy overlays, `usePreloadLoginDialog`
- `platform/web/auctions/AuctionWonGate.tsx`, `platform/web/payments/ZapButtonHost.tsx`, `platform/web/layout/AccountMenu.tsx`: lazy panels
- `sdk/commerce/payments/state/wallet.ts`, `sdk/commerce/payments/state/cashu.ts`, `platform/web/auth/authStore.ts`: wallet libraries loaded on demand
- `sdk/core/index.ts`: wallet namespace re-exports removed
- `package.json`: `overrides.nostr-tools`
- `platform/web/ndk/ndkStore.ts`: `trustIfOwnRelay`
- `sdk/core/nostr/eventSignature.ts`: verified-signature cache
- ADR-0027 (prebuilt bundle): this builds on it
- ADR-0036 (lighter first screen): the network half; this is the JavaScript half

## Context

After ADR-0036 the network was no longer the main wait. A phone-speed profile
(1.6 Mbit/s, 150 ms RTT, 4x CPU slowdown) showed where the rest went:

- **Too much JavaScript up front.** First load was 4.6 MB raw, 1,283 KB gzip.
  At 200 KB/s that alone takes about 7 s. All 55 routes, every dialog and sheet,
  and both wallet stacks (Cashu `coco` and Alby NWC) were in it.
- **Duplicate libraries.** Extra copies of `nostr-tools` nested under
  applesauce, and two versions of `@noble/curves`.
- **gzip only.** Brotli is about 18% smaller on our first-load files.
- **Signature maths on the main thread.** About 2.9 s of throttled CPU on the
  home page went to Schnorr checks: 1.2 s in NDK checking every event it
  receives, and 1.1 s in the auction admission code re-checking the same events
  each time lot state is rebuilt.

## Decision

1. **Split routes.** TanStack's code splitter only hooks into Vite, Rspack,
   Webpack and esbuild, so `routeSplitPlugin` wraps the same compiler for
   `Bun.build`. Each route's component moves to its own chunk; route config
   (`loader`, `beforeLoad`, `validateSearch`) stays in the main bundle, so
   matching and preloading work as before. 53 route files split. If the
   compiler throws for a file, that file ships unsplit. If the import itself
   fails, the build carries on without splitting.
2. **Load overlays on demand.** Sheets, dialogs, the auction-won dialog, the
   zap dialog and the wallet panel are `React.lazy`. The login dialog is
   preloaded when the browser goes idle (at most 8 s in), so the first press
   doesn't wait.
3. **Defer the wallets.** `@getalby/sdk/nwc`, `@cashu/coco-core`,
   `@cashu/coco-indexeddb` and the mint quote client are dynamic imports,
   loaded when a wallet is set up or used. `sdk/core/index.ts` no longer
   re-exports the `cashuWrapper` / `nwcWrapper` / `bolt11Wrapper` namespaces
   (nothing used them, and they pulled every wallet in).
4. **One nostr-tools.** `overrides: { "nostr-tools": "2.23.3" }` pins every
   copy to ours. The nested applesauce copies are gone.
5. **Brotli.** The build writes a `.br` next to every JS, CSS, SVG and JSON
   file: quality 11 for the files `index.html` loads up front, 9 for lazy
   chunks (close in size, around 20x faster). The server sends the `.br` with
   `Content-Encoding: br` when `Accept-Encoding` allows it (`br;q=0` is
   honoured), and the plain file otherwise. `Vary: Accept-Encoding` on both.
   Caddy passes it through untouched. Adds about 4 s to the boot build.
6. **Trust our own relay for signatures.** Our relay (khatru) checks the id and
   signature of every event on the way in; we confirmed it rejects both a bad
   signature and a tampered id. So NDK marks the app relay `trusted` and skips
   its own check for events from it. Every other relay is still checked in the
   browser.
7. **Check each signature once.** `verifyNostrEventSignature` recomputes the id
   hash every time (cheap) and runs the Schnorr check once per
   (id, pubkey, sig). A tampered event can't reuse a cached pass because its
   hash no longer matches. The auction admission checks stay exactly where
   they are, they just don't repeat work. Cache holds 5,000 entries.

## Results

Same phone profile, main against this change, both built from the same tree:

|                     | main                        | ADR-0037                    |
| ------------------- | --------------------------- | --------------------------- |
| First-load JS + CSS | 4,618 KB raw, 1,283 KB gzip | 2,323 KB raw, 527 KB Brotli |
| Entry chunk         | 2,085 KB raw                | 780 KB raw                  |
| Page loaded (DCL)   | 7.7–7.8 s                   | 3.5 s                       |
| Auction bento       | 10.2–10.5 s                 | 5.9–6.0 s                   |
| Featured products   | 11.4–13.6 s                 | 8.1–8.5 s                   |

## Consequences

- First visits download less than half as much. Later route visits fetch a
  small chunk each, cached for a year like everything under `/_app/`.
- The route splitter imports from inside `@tanstack/router-plugin`'s `dist`
  (not a public export). An upgrade that moves it turns splitting off with a
  warning; the site still works, just bigger.
- The nostr-tools override must move with our own `nostr-tools` version, and
  it forces applesauce onto it silently. Check applesauce's range when bumping
  either.
- The first open of a sheet, dialog or wallet fetches its chunk. On a slow link
  that's a short pause the first time only. Login is preloaded to hide it.
- Events from our relay are only as trustworthy as our relay's ingest check. If
  the app relay is ever swapped for one that doesn't verify, remove
  `trustIfOwnRelay`.

## Not done

- **One Nostr stack.** NDK, applesauce and nostr-tools all ship. Picking one is
  the big remaining win, and @maxime-tt's call.
- **`@noble/curves` v1 and v2.** NDK needs v1.8.1 and Bun only applies
  top-level overrides, so both copies stay for now.
- **CSS.** 552 KB raw (68 KB Brotli) in one file. Splitting it by route is next.
- **Signature checks in a worker.** Not needed after 6 and 7; revisit if
  public-relay reads grow.
