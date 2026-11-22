# ADR-0048: Crawlable Product and Category Pages

## Status

Accepted

## Date

2026-11-22

## Related

- `sdk/commerce/products/seoHtml.ts`: pure renderers for the product page fallback, JSON-LD, the category list, the sitemap and robots.txt
- `platform/server/ogMeta.ts`, `platform/server/http/og.ts`: the product lookup the fallback reuses (ADR-0047 and its public relay amendment)
- `platform/server/seo/`: the category list, sitemap and robots.txt routes
- `platform/server/buildServer.ts`: the compiled-in shell answer that gets per-page titles
- ADR-0047 (clean product URLs): the canonical paths every page and sitemap entry uses
- ADR-0044 (products browse and product page): what the product page shows

## Context

Reckless is a single-page app. A crawler that runs no JavaScript gets a shell
with an empty `<div id="root"></div>` and the title "Plebeian Market" on every
path. Since #459 and ADR-0047, product pages carry og: tags and a canonical
link, which is enough for a link preview but not for search: there is no
title, no text, no price and no links to follow. Search engines and AI search
tools that do run JavaScript still need many relay round-trips before
anything appears, and often give up first. There is no sitemap and no
robots.txt, so nothing tells a crawler which listings exist.

## Decision

### 1. Product pages include their content in the HTML

On `/products/<category>/<title>-<code>` and the legacy hex and naddr paths,
the server puts a plain HTML version of the listing inside `#root`:

- a breadcrumb (Products, the category, the title) with links to
  `/products` and the category page;
- the title as `<h1>`;
- the price as listed: sats for SATS and BTC listings (BTC is shown in sats),
  otherwise the listed amount and currency code;
- availability, with the same wording as the buy card: "Pre-order",
  "N in stock" or "Out of stock";
- the first image, with the title as alt text;
- the description, split into paragraphs;
- "Sold by" with a link to the seller's profile.

It uses the same classes as the product page (`pp-page`, `pp-crumbs`,
`pp-title`) inside the Arena colour scope, with room left for the header, so
the page looks close to the real one before JavaScript runs. The client
mounts with `createRoot`, which replaces everything in `#root` on its first
commit, so the fallback never shows next to the real page. The `<title>` is
set to `<title> | <instance name>`, which is what the client sets.

There are no extra relay round-trips. The fallback is built from the same
event the og: lookup already fetched, under the same 2.5 s deadline, with
the same 5-minute cache and negative cache. If the lookup misses or runs out
of time, the plain shell is served as before.

### 2. JSON-LD on product pages

A `<script type="application/ld+json">` in `<head>` describes a schema.org
`Product` with an `Offer` and a `BreadcrumbList`. It only carries what the
page shows: name, description, the first image, the canonical URL, the
price, availability and the breadcrumb. SATS and BTC prices become
`priceCurrency: "BTC"` with the amount in bitcoin. A three-letter ISO code is
passed through. Anything else gets no price in the JSON-LD. Seller names are
not included, because the server does not fetch profiles. In the browser the
product route rebuilds the script from the loaded event with the same
builder (so crawlers that run JavaScript still find it) and removes it when
it unmounts, so it never describes another page.

### 3. Category pages list their products

`/products/<category>` gets a title ("Bitcoin | Plebeian Reckless"), a meta
description, a canonical link and, inside `#root`, the browse page's own
words (hero, category links, the "Category" heading) plus a list of up to 50
links to the clean product URLs, newest first. Like the browse page's
default, the list skips listings that are out of stock (pre-orders stay).
The list comes from one `#t` scan of the app relay and up to three public
relays, under the same kind of deadline and cache as the product lookup.
Only the known categories (`PRODUCT_CATEGORIES`) are scanned; any other slug
gets the plain shell with no relay read. If the scan fails or finds nothing,
the page still gets its title, description and canonical, with no list.

### 4. Sitemap and robots.txt

`/sitemap.xml` lists the home page, `/products`, `/faqs`, every category page and up
to 2,000 product pages, all as clean canonical URLs on `APP_PUBLIC_ORIGIN`.
It is built from the app relay plus the public relays, cached for 15 minutes,
and rebuilt by at most one request at a time. When no relay answers, the
short sitemap (fixed pages only) is kept for 60 seconds, not 15 minutes. `/robots.txt` allows everything
and points to the sitemap. There is no `llms.txt`.

### 5. Home, products and FAQ titles

The shell's compiled-in answers for `/`, `/products` and `/faqs` get a
title, a meta description and a canonical link. A page the owner bound to
`/` keeps its own meta from the page document. The client sets the same
titles (one shared `seoPageTitle` function) and drops the server's
description and canonical once it navigates to another page, so the title in
the tab always matches the page shown.

### Trust boundaries

- **Server-controlled relays only.** Every read goes to `APP_RELAY_URL` and
  the public relays the instance config gives browsers (`/api/config`).
  Nothing in the request chooses a relay or an origin. The public list goes
  through the browser's own read policy (`resolveExplicitRelays`), so on a
  `development` instance, where browsers read only the app relay, the server
  does too, and the HTML never lists a product the page would not show.
- **Deadlines.** Each lookup or scan runs under one deadline: 2.5 s for a
  product, 2.5 s for a category, 5 s for the sitemap build. A slow relay
  gives a smaller list or the plain shell, never a hung page.
- **Caches.** Product results, including misses, are cached for 5 minutes.
  Category lists are also cached for 5 minutes, and the sitemap for 15. At
  most one build of each runs at a time.
- **Untrusted text.** Titles, descriptions, image URLs and tags come from
  relays. Every value is HTML-escaped. JSON-LD is serialised with `<`, `>`,
  `&`, U+2028 and U+2029 escaped, so a title cannot close the script. Only
  `http(s)` image URLs are used. Every event's signature is checked.
- **What is left out.** NSFW listings (the `content-warning` tag) get no
  fallback, no JSON-LD and no sitemap entry. Also left out of lists and the
  sitemap: hidden listings (the `visibility` tag), pubkeys on the server's
  blacklist, and listings labeled as test listings by the app or an admin
  (ADR-0009). That matches what a visitor sees by default.

### No cloaking

The server never checks the user agent. Every visitor, person or crawler,
gets the same HTML. The fallback only shows data the real page also shows,
and the client replaces it as soon as it mounts. Leaving things out (seller
names, the fiat conversion, the gallery) is allowed. Adding text the page
does not show is not.

## Consequences

- Search and AI search tools see a title, text, price and links on every
  product and category page, and find listings through the sitemap.
- Before JavaScript runs, a visitor sees a simple version of the page
  instead of a blank one.
- One more `#t` scan per category page every 5 minutes. A sitemap build
  every 15 minutes asks the relays for up to 2,000 listings.
- When the relays are slow, pages degrade to what they serve today.
- The fallback and the JSON-LD must follow the product page. If the page
  stops showing something, the fallback has to drop it too. The renderer
  tests pin the wording.

## Tests

- `sdk/commerce/products/seoHtml.test.ts`: the fallback, JSON-LD, category
  list, sitemap and robots renderers, plus escaping of hostile titles,
  descriptions and image URLs.
- `platform/server/seo/*.test.ts`: the category scan and sitemap build,
  caching, filtering, and falling back when the relays time out.
- `platform/server/ogMeta.test.ts`, `sdk/commerce/products/ogTags.test.ts`:
  unchanged lookups.
