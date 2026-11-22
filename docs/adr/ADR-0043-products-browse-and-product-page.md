# ADR-0043: Products Browse Page and Product Page Layout

## Status

Proposed

## Date

2026-11-22

## Related

- ADR-0023 (theme registry), ADR-0025 (Arena chrome on public pages)
- `platform/web/routes/products.index.tsx`, `platform/web/routes/products.$productId.tsx`
- `ui/products/category-tiles.tsx`, `ui/products/product-card-view.tsx`, `ui/shared/price-display.tsx`
- `styles/products-pages.css`

## Context

The public site now uses the Arena look, but `/products` and `/products/:id`
were still in the previous theme. `/products` opened with an auto-rotating
carousel of the admin's Featured Items on a stock photo, then a strip of
category pills. A product page put the details over a blurred copy of the
first image with round "pill" tabs.

Mockups A ("Category tiles" and "Gallery and buy box") were chosen.

## Decision

1. **Products page.** The carousel goes. The page opens with a serif headline,
   one line about paying in sats straight to the seller, and Start Selling.
   Below it is a grid of category tiles: the category with the most listings
   gets a large tile, the rest are small. A tile shows the first listing's
   image in that category and the number of listings. Clicking a tile sets
   `?tag=` as the pills did; clicking it again clears it. "All" is a tile too.
   The section header ("Newest listings" or the category name) holds the
   test-listings toggle and the filters, then the same infinite product list.
2. **Featured Items.** Admin Featured Items no longer show on `/products`.
   They still show on the home page and in the admin tools. A featured row can
   be added back on `/products` later if wanted.
3. **Product page.** A breadcrumb (Products / category / title) replaces
   "Back to results", and still goes back to the results. Left: the image
   gallery in a rounded frame with thumbnails. Right: a buy card with stock and
   type pills, the serif title, the price in large sats with the fiat
   amount, the existing purchase panel, the seller ("Sold by:"), the zap,
   reaction and share actions, and three facts (ships from the seller, pay with
   Lightning or Cashu ecash, listed as a signed Nostr event). Tabs become an
   underlined row. "More from this seller" stays, under a serif heading.
   The blurred background copy of the image is removed.
4. **Product card.** Cards get a rounded image, the title, sats in the Arena
   lime with the fiat amount, and rounded buttons. The add-to-cart states,
   test ids and links are unchanged. The card is shared, so profile,
   collection and home grids get the same look.
5. **Colours.** New styles live in `styles/products-pages.css` and read the
   Arena tokens (`--arena-lime`, `--fill-ink`, `--font-display`), so they
   follow the theme registry when ADR-0023 lands. No new fonts or hosts.

## Consequences

- No behaviour changes in cart, purchase, comments, NSFW gate or admin
  actions; the route code keeps the same hooks and handlers.
- Tests that looked for the carousel or "Browse Products" need updating.
- Product grids elsewhere change look with the card.
