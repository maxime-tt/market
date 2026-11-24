# ADR-0048: Crawlable Product and Category Pages (Server Rendering and Hydration)

## Status

Accepted. This revision supersedes the first version of ADR-0048 (#75 and
#76, reverted in #77), which put a separately written HTML fallback inside
`#root` and replaced it with `createRoot`. That fallback was a second,
differently built copy of the page. Now the server renders the app itself.

## Date

2026-11-22

## Related

- `platform/web/ssr/renderAppPage.tsx`: renders `<App />` to a string for one path, from a payload
- `platform/web/ssr/ssrPayload.ts`: the payload type, its serialisation and reading, and seeding a `QueryClient` from it
- `platform/web/app/AppTree.tsx`, `platform/web/app/appRouter.tsx`: the provider tree and the router factory, shared by client and server
- `platform/web/frontend.tsx`: `hydrateServerRender` (`hydrateRoot` on a server render, `createRoot` otherwise)
- `platform/server/seo/ssr.ts`: the render deadline and the hook the server calls (`renderPageBody`)
- `platform/server/seo/`, `platform/server/http/og.ts`, `platform/server/ogMeta.ts`: the relay reads the render uses (ADR-0047 and its public relay amendment)
- `sdk/commerce/products/seoHtml.ts`: JSON-LD, the sitemap, robots.txt, and putting a rendered body into the shell
- ADR-0038 (home data first) and issue #54 (server-sent home data)
- ADR-0047 (clean product URLs), ADR-0044 (products browse and product page)

## Context

Reckless is a single-page app. A crawler that runs no JavaScript gets a shell
with an empty `<div id="root"></div>`. Product pages have og: tags and a
canonical link (ADR-0047), which is enough for a link preview, but not for
search: there is no text, no price and no links to follow. Crawlers that run
JavaScript still wait for many relay round-trips and often give up first.

The first version of this ADR answered that with a hand-written HTML version
of the page. The owner saw that as a second site: it looked different and
swapped to the real page when the client mounted. The requirement now is:

- the first HTML is the page itself, the same components and the same CSS;
- the client takes it over with `hydrateRoot`, with no swap and no layout
  shift; on a slow connection the page loads progressively;
- the crawler HTML's text matters, and so do its links (header, footer,
  breadcrumb, category tiles, product cards).

Fiat and sats price freshness does not matter for this. The server does not
convert prices.

## Decision

### 1. The server renders the app for product and category pages

For `/products/<category>/<title>-<code>` and `/products/<category>`, the
server reads what it already reads (the product lookup of ADR-0047, the
browse scan below) and calls `renderAppPage(payload)`. That function:

- builds a new `QueryClient` and a memory-history router for the request
  (`createAppRouter`), so nothing is shared between requests;
- seeds the client from the payload (`seedQueryClient`): the instance config,
  the product event, the seller's kind 0, the category tiles and the first
  listings of the category stream;
- runs `router.load()` and renders `<AppTree>` (the same providers and routes
  as the browser) with `renderToString`;
- returns the HTML for `#root` and a `<script type="application/json"
id="__AR_SSR__">` with the payload.

The server puts both into the same shell the browser gets (with the same CSS
and module preloads) and adds the title, description, canonical link and
JSON-LD to `<head>`.

The renderer is imported lazily by `platform/web/app/entry.tsx` and passed to
`buildServer` as an option. `platform/server` never imports `@platform/web`.

### 2. The client hydrates

`frontend.tsx` reads the payload only if its `path` matches
`location.pathname` (trailing slash ignored) and its version is 1. Then it:

1. seeds the browser's `QueryClient` with the same payload;
2. awaits `bootApp` (which waits only for `/api/config`, which the page
   preloads) and `router.load()`;
3. marks the router as hydrating (`router.ssr`), so TanStack's `Matches`
   renders the same tree as on the server;
4. calls `hydrateRoot`. Recoverable errors are kept in
   `window.__AR_HYDRATION_ERRORS__` and logged.

Until step 4 the server's HTML is the page. If there is no payload, the path
does not match, or boot fails, the app mounts with `createRoot` as before.

### 3. Browser-only APIs stay out of the render

What runs during a render must give the same result on the server and on the
client's first render:

- `window`, `document`, storage and media queries are read only in effects
  or event handlers. `useRootRedirects` uses the router's location, not
  `window.location`.
- The product page's tabs and columns are laid out with CSS (all tab panels
  mounted, shown by breakpoint), not with a `useBreakpoint` hook.
- The carousel's start position is a class, not a measured inline transform.
- Auth, the cart, NIP-07 and other signers, wallets and relay connections
  start in client effects only. On the server the NDK store is never
  connected. The pages render their logged-out, not-yet-connected state,
  which is what the client's first render shows too.

### 4. The payload is safe to inline

The payload is JSON with `<`, U+2028 and U+2029 escaped, so a relay string
cannot close the script or break the parse. Every event in it has had its
signature checked on the server. The browser seeds its cache from it; it
does not trust it more than a relay read.

To keep it small, the tiles are computed on the server and sent as counts,
and the category stream seed is capped at 40 events
(`SSR_STREAM_SEED_MAX`).

### 5. Deadlines and the plain shell

- Product lookup: 2.5 s in total, with 1.5 s for the app relay before the
  public relays are tried. The seller's kind 0 is asked for on the same app
  relay connection with a 400 ms budget. Without it the card shows
  "Loading…" and the client fills it in.
- Category browse scan: 2.5 s, up to 500 listings, cached for 5 minutes.
- Render: 1.5 s (`SSR_RENDER_DEADLINE_MS`).

If any step misses its deadline or throws, the response is the plain shell
with the page's title, meta and JSON-LD and an empty `#root`, and the client
mounts as before. A slow relay never hangs the page.

### 6. Links in the first HTML

Because the server renders the real components, these are `<a href>`s in
the first response:

- header: home, `/products`, `/auctions`, `/community`;
- footer: `/faqs`, `https://plebeian.app` and the social links;
- product breadcrumb: Products, the category and the product itself
  (`aria-current="page"`), all clean URLs;
- category breadcrumb, the tiles for all nine categories, "Show all", and
  every product card;
- the seller's profile link.

The JSON-LD `BreadcrumbList` has the same items as the visible breadcrumb.
Clicks still go through the router.

### 6a. The first paint matches the hydrated page

The first live run (#78) showed four places where the server's first paint
differed from the hydrated page. Each one now has a rule:

- **Fonts in `<head>`.** The shell adds `/fonts.css` from an inline script
  (so Bun does not inline the faces as base64), which a page painted from
  server HTML cannot wait for. A server-rendered response carries
  `<link rel="stylesheet" href="/fonts.css">` and preloads for Instrument
  Serif 400, Plus Jakarta Sans and JetBrains Mono 500/700 in its head
  (`platform/web/ssr/fontHead.ts`, put in by `applyServerRenderedBody`
  before the head's first `<link>` or `<script>`). The inline script skips
  the link when it is already there.
- **The header's nav fit.** `use-nav-fit.ts` decides after mount whether the
  brand and the whole nav list fit the left lane, so the server cannot
  measure it. The server computes the same rule from text metrics of the
  bundled fonts (`ui/appbar/nav-fit-estimate.ts`; the advances are generated
  in Chromium by `scripts/gen-appbar-text-metrics.ts`): the smallest bar
  width at which the instance name, logo and labels fit. "Plebeian Reckless"
  needs a 1425px header, so at 1320px the hydrated page shows the menu
  button. `AppBarView` turns the width into a container query, which hides
  the list and shows the menu button below it until the bar has measured.
  The links stay in the markup either way (and the menu has the same
  list), so crawlers still get `<a href>`s. The payload carries the estimate.
  The browser uses it only while the name, logo and labels are still the
  same, and it measures only after `document.fonts.ready`.
- **A seller without a kind 0** resolves to "no profile" in the seed, so the
  card shows the shortened npub on the server, as the browser would, instead
  of "Loading…". The seed is stale, so the browser still looks for one.
- **Reserved heights.** The hero's ≈ fiat skeleton sits inside the fiat
  line's own element, so the line has the same height before and after the
  rates arrive. The server has no exchange rate of its own: rates come from
  ContextVM. The product page keeps one row, one chip tall, for the zaps and
  reactions lists.
- **Category tiles.** The server counts one full scan. The page's own read
  is whatever the relays send first, and its counts, and so the tiles'
  order, vary from run to run. A server-rendered page keeps the server's
  tiles for up to 10 minutes and does not swap them in after hydration.

The e2e instance is called "Test Market", which fits at 1320px, so the
earlier pixel diffs could not show the header mismatch. The tests now
include a render with the live instance name.

### 6b. Amendment (2026-11-24): the server counts what the browser counts

§6a keeps the server's tiles on a server-rendered page for up to 10 minutes.
After that, and on every page the browser reaches by navigation, the tiles
come from the browser's own read. Before this amendment the two reads
disagreed, so the same tile could show different counts depending on how a
visitor arrived:

|                   | Server scan (before)                                   | Browser read                                                                                  |
| ----------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Relays            | app relay + the first 3 of the browser's public relays | app relay + all of them                                                                       |
| NIP-09 deletions  | not checked; a deleted listing stayed listed           | dropped by the event store (author only; a coordinate delete reaches older-or-equal versions) |
| Same `created_at` | first seen wins                                        | lowest id wins (NIP-01)                                                                       |
| The 500 cut       | after the visitor filters                              | the newest 500, then the filters                                                              |
| NSFW              | never counted                                          | counted, though the list below hides it                                                       |

The browse scan now follows the browser's read, rule for rule:

1. It asks the app relay and **every** public relay `/api/config` gives
   browsers (`browserPublicRelays`), not the first three. The sitemap and
   the og: lookups keep their cap of three.
2. It looks up kind 5 deletions for what it found, on the same relays, with
   the SDK's own filters and rule (`buildDeletionLookupFilters`,
   `readDeletionTargets`, `isDeletedBy` in `sdk/core/event-store`). Only
   signed deletions by the listing's author count. The lookup shares the
   scan's deadline: the listings get the first 60% of it, so a slow relay
   cannot leave no time for deletions. A deletion that misses the deadline
   is not applied. The browser behaves the same way when a relay is slow.
3. Versions merge with `isNewerVersion` (newer `created_at`, then the lower
   id), the store's rule.
4. It takes the newest 500 listings first, then drops hidden, blacklisted
   and test-labeled ones and keeps the purchasable ones, as
   `productsQueryOptions(500)` does.
5. NSFW listings are still left out on the server, which renders for a
   visitor with no preferences. The browser's tiles now count only what its
   list shows: NSFW listings count only when the visitor has turned on
   "show NSFW" (`filterNSFWProducts` with `showNSFWContent`). For a new
   visitor the two counts agree.

What can still differ: a relay that answers one read and not the other, and
listings published after the server's 5-minute cache was built. Both are
timing, not rules. The tiles still do not swap after hydration (§6a).

This changes what the server lists. Deleted listings leave the browse page,
the category pages and the sitemap at the next cache build, and a site with
more than three public relays has its browse scan ask all of them (one REQ
per relay every 5 minutes, plus the deletion lookups).

### 7. JSON-LD, sitemap, robots.txt and titles (kept from #75 and #76)

- Product pages get a schema.org `Product` with an `Offer` and a
  `BreadcrumbList`. Category pages get a `BreadcrumbList`. JSON-LD is
  serialised with `<`, `>`, `&`, U+2028 and U+2029 escaped. The product route
  rebuilds it in the browser from the loaded event and removes it on
  unmount.
- `/sitemap.xml` lists the home page, `/products`, `/faqs`, every category
  and up to 2,000 product pages as clean URLs on `APP_PUBLIC_ORIGIN`. It is
  cached for 15 minutes, or 60 seconds when no relay answered. `/robots.txt`
  allows everything and points to the sitemap.
- `/`, `/products` and `/faqs` get a title, description and canonical in the
  shell. The client sets the same titles (`seoPageTitle`).
- Public relays are chosen through the browser's own read policy
  (`resolveExplicitRelays`), so a `development` instance reads only its app
  relay on the server too.

### No cloaking

The server never reads the user agent. Every visitor, person or crawler,
gets the same HTML, and that HTML is the app's own render of the page.
Listings a visitor would not see by default are left out of the render, the
lists and the sitemap: NSFW (`content-warning`), hidden (`visibility`),
blacklisted pubkeys and listings labeled as test listings (ADR-0009).

### Alignment with ADR-0038 and issue #54

ADR-0038 and @maxime-tt's issue #54 move the home page toward data the server
sends with the page. This ADR uses the same idea: the server reads, the
payload seeds the query cache, and the client does not ask again. `/` and
`/products` can reuse `renderPageBody` and `seedQueryClient` later. That is
not part of this change.

## Consequences

- Crawlers get the page's text, price, JSON-LD and navigation links in the
  first response. People see the real page before JavaScript runs, and it
  does not change when it hydrates.
- The server process loads the web app's module tree, which costs memory and
  CPU per render. Module-level stores (for example the config store) must be
  set the same way on every render.
- On desktop all product tabs are mounted, including comments.
- One browse scan of up to 500 listings every 5 minutes.
- Legacy product URLs and `/products` get meta only, not a rendered body.
- A path that the browser encodes differently from the server makes the
  payload not match, and the client mounts with `createRoot`.
- Any new code that reads a browser API during render breaks hydration.
  The tests below catch mismatches on these pages.

## Tests

- `platform/web/ssr/renderAppPage.test.tsx`: the server HTML of a product
  page and a category page: content, header and footer links, breadcrumbs
  against the JSON-LD, the nine tiles, product cards and payload escaping. It
  renders in its own `bun` process, because other test files replace app
  stores with `mock.module`.
- `platform/web/ssr/ssrPayload.test.ts`: serialisation, reading and seeding.
- `ui/appbar/nav-fit-estimate.test.ts`: the estimate against Chromium
  measurements of the live bar (1425px for "Plebeian Reckless", 1287px for
  "Test Market"). `ui/appbar/app-bar-view.test.tsx`: the container rule.
  `renderAppPage.test.tsx` also checks the font head, the estimate for
  the live name, the npub fallback and the reserved fiat line.
- `platform/server/seo/*.test.ts`: the browse scan, sitemap, routes and the
  render deadline.
  `catalog.test.ts` also covers §6b: NIP-09 deletions, the relay set, the
  tie-break and the 500 cut. `ProductsBrowsePage.test.tsx`: the tiles
  follow the NSFW preference.
- `platform/server/ogMeta.test.ts`, `sdk/commerce/products/*.test.ts`: the
  lookups, the seller profile and the JSON-LD.
- `e2e/tests/products-pages.spec.ts`: the browse and product pages.
