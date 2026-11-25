# ADR-0047: Clean Product URLs (Name + Short Code)

## Status

Accepted

## Date

2026-11-22

## Related

- `sdk/commerce/products/productUrls.ts`: slugs, the short code, `productPath`, `categoryPath`, URL parsing
- `platform/web/products/productUrlResolve.ts`: client-side resolution of a code to a listing
- `platform/web/routes/products.index.tsx`, `products.$category.index.tsx`, `products.$category.$slug.tsx`
- `platform/server/ogMeta.ts`, `platform/server/http/og.ts`, `sdk/commerce/products/ogTags.ts`: server preview tags and canonical URL
- ADR-0044 (products browse and product page): the category tiles and breadcrumb this changes

## Context

Product pages lived at `/products/<64-hex event id>` and category pages at
`/products?tag=Bitcoin`. Both are hard to read and share, and the event id is
not even stable: a kind 30402 listing is an addressable event, so every edit
publishes a new event with a new id. A link shared before an edit stops
working once relays drop the old version.

A listing's stable identity is its address: `30402:<pubkey>:<d>`. That is too
long for a URL (a 64-hex pubkey plus a free-form `d`), and an `naddr` is no
shorter. There is no central index that could hand out short numbers.

## Decision

### URL shapes

| Page     | New URL                                              | Example                                         |
| -------- | ---------------------------------------------------- | ----------------------------------------------- |
| Category | `/products/<category-slug>`                          | `/products/bitcoin`, `/products/food-and-drink` |
| Product  | `/products/<main-category-slug>/<title-slug>-<code>` | `/products/bitcoin/bitcoin-miner-k7f3q2ab`      |

- **Slug rule** (`slugify`): Unicode-normalise and drop accents, lowercase,
  `&` becomes `and`, every run of other non-alphanumerics becomes one `-`,
  no leading or trailing `-`. Title slugs are cut to 60 characters at a `-`
  boundary. An empty title slug becomes `product`.
- **Main category**: the listing's first `t` tag. If it names one of
  `PRODUCT_CATEGORIES` (compared by slug, so `bitcoin` and `Bitcoin` agree) the
  path uses that category's slug. Any other tag is slugified as is
  (`3D Printing` becomes `3d-printing`). A listing with no `t` tag, or one
  that slugifies to nothing, goes under `other`, the slug of the existing
  `Other` category.
- **Code**: `sha256("<pubkey>:<d>")` written in lowercase Crockford base32
  (`0-9a-z` without `i l o u`), first **8 characters** (40 bits). It is
  derived from the address, so it survives edits, and anyone can compute it
  without asking a server.
- **Matching is by prefix**: a URL code matches a listing when the listing's
  full 52-character code starts with it, and codes shorter than 8 characters
  are rejected. If 8 characters ever proves too short, new links can use more
  characters and every 8-character link already shared keeps working.

### Lookup and redirects

- A product URL is looked up **by code only**. Once the listing is found, its
  canonical path is computed again; if the category or title slug in the
  address bar differs (the seller renamed it, changed its category, or the
  link was typed by hand) the router replaces the URL with the canonical one.
- `/products?tag=<name>` replaces itself with `categoryPath(name)`.
- Legacy product links keep working: `/products/<64-hex event id>` and
  `/products/<naddr1…>` (kind 30402 only) load the listing and replace the URL
  with its canonical path. The old route only ever accepted event ids; `naddr`
  is added because it costs one decode. A bare `d` tag cannot be resolved
  without the seller, as before.
- A one-segment path that is not a legacy id is a category page. Known
  category slugs show that category; any other slug filters listings by the
  `t` tag equal to the slug (works for single-word lowercase tags such as
  `art`). The tile row and breadcrumb only ever link to known categories or
  to a listing's own main category.

### Resolution without a central index

Relays cannot filter on a hash of the address, so a code has to be matched
against candidate listings. The order, cheapest first:

1. **Server hint.** On a full page load the server already looks the listing
   up for the preview tags. When it resolves a code (or a legacy id) it writes
   `<meta name="pm:product-address" content="30402:<pubkey>:<d>">` into the
   page. The client checks that the address really hashes to the code in the
   URL and then fetches just that one listing by address. A cold load
   therefore costs the browser one single-listing request, the same as before.
2. **Events already in memory.** For in-app navigation (a product card, a
   seller's shop) the listing is already in the React Query cache. The client
   hashes the cached kind 30402 events and uses the match with no relay
   request.
3. **Category scan.** Otherwise the client asks the app relays for
   `{ kinds: [30402], "#t": [<category>], limit: 500 }` and hashes the
   results. The category comes from the URL, so this narrows the scan.
4. **Broad scan.** If that finds nothing (stale category, unknown tag) it asks
   for `{ kinds: [30402], limit: 1000 }`.

On the server, `ogMeta.ts` runs steps 3 and 4 against its app relay under the
existing 2.5 s budget, caches the answer for 5 minutes, and keeps a bounded
in-memory `code → address` index (2,000 entries) filled from every listing it
sees during a scan, so most later lookups skip the scan.

**Amendment (2026-11-22): public relay fallback.** Sellers often publish only
to public relays, so the app relay alone left those listings with no preview,
both before and after this ADR. Live showed it: MeshMate One is on nos.lol and
relay.primal.net, not on relay.reckless.plebeian.app. When the app relay
misses, the server now asks up to three of the instance's public relays in
parallel. These are the same server-configured relays `/api/config` gives
browsers, never anything taken from the request. The app relay gets at most
1.5 s of the 2.5 s budget. The public relays get the category scan and the
legacy id or address lookups, but no broad scan, because they hold far more
than this shop. A miss everywhere still serves the plain shell.

**Amendment (2026-11-25): index-assisted resolution.** The cost paragraph above assumed no central
index would exist. It does now, in deployments that run the search service, and ADR-0054 adds it as
an address book: the service resolves a code to `30402:<pubkey>:<d>` from its own index and fetches
the event from the relay where it observed that listing. The app never dials a relay named by index
data; it asks the service. The relay-only order above is unchanged and remains the floor when the
service is absent or has not seen the listing. This amendment does not make the index a dependency
of resolution, and the 8-character code, prefix matching and tie-break stay as decided here.

**Cost.** Steps 1 and 2 cover the common cases with no extra relay load. A
cold step 3 downloads up to 500 listings (about 1 MB at 2 KB each) instead of
one, and step 4 up to 1,000, only when the server hint is missing (server
lookup timed out, or the app relay does not hold the listing). Hashing 1,000
addresses takes under 5 ms. A central index would make lookups cheaper but
would be a new service that every instance has to run and keep in sync,
which goes against the app's relay-only design.

### Server preview tags

`/products/<a>` and `/products/<a>/<b>` both go through the preview route. For
legacy ids, codes and `naddr`s alike, `og:url` and a new
`<link rel="canonical">` carry the canonical path. A category path such as
`/products/bitcoin` has no listing behind it and gets the plain shell.

### One helper for every link

Every internal product and category link uses `productPath(event)` or
`categoryPath(name)` from `sdk/commerce/products/productUrls.ts`. Callers that
only hold a listing's parts (pubkey, `d`, title, categories) use
`productPathFromParts`. A caller that only knows an event id may still link to
`/products/<id>` through `legacyProductPath(id)`; the redirect then fixes it.

## Consequences

- Links read like the product (`/products/bitcoin/bitcoin-miner-k7f3q2ab`) and
  survive edits. Renaming a listing or changing its main category changes the
  URL, but old links still work through the code and redirect.
- Cart entries, orders and the dashboard still use event ids and `d` tags
  internally; only URLs change.
- **Collisions.** 40 bits gives about a 1 in 22,000 chance that any two of
  10,000 listings share a code. When several listings match, the one whose
  category and title slugs match the URL wins, then the lexically smallest
  address, so every client picks the same one.
- **Deliberate collisions.** A seller could grind a key or `d` tag until a
  listing's code matches someone else's (about 2^40 hashes). The tie-break
  prefers the URL's title and category, which an attacker can copy. The
  impact is a wrong page for a shared link, not a wrong payment: checkout,
  cart and orders use the full address. If this becomes a problem, links can
  move to longer codes without breaking old ones (prefix matching).
- Cold loads without the server hint fetch more data than the old id lookup.
- `/products?tag=` and `/products/<id>` stay as redirects, so e2e specs and old
  bookmarks keep working.

## Tests

- `sdk/commerce/products/productUrls.test.ts`: slugs (including `&`, accents,
  emoji and long titles), main-category choice, code stability across edits,
  prefix matching, URL parsing, canonical-path comparison.
- `platform/web/products/productUrlResolve.test.ts`: cache hit, category scan,
  broad-scan fallback, tie-break, server hint check.
- `platform/server/ogMeta.test.ts` and `sdk/commerce/products/ogTags.test.ts`:
  code and legacy lookups, canonical `og:url` and `<link rel="canonical">`,
  and the public relay fallback.
- e2e: `product-page.spec.ts`, `og-meta-tags.spec.ts`, `products-pages.spec.ts`
  and the test-label specs cover the new URLs, a stale category slug, and both
  redirects.
