# ADR-0052: The Home Is a CMS Page, and the Block Set Covers the Live Surfaces

## Status

Accepted

## Date

2026-11-13

## Related

- `platform/web/routes/index.tsx`: what `/` renders
- `platform/web/storefront/storefrontCms.tsx`: the block registry
- `ui/storefront/blocks/**`: the block set
- `ui/browse/browse-idle.tsx`, `ui/browse/category-rows.tsx`, `ui/browse/product-strip.tsx`: the browse surfaces the block set has to be able to express
- `platform/web/storefront/instanceHomePage.ts`: which page `/` chooses
- ADR-0051 (retiring the bidder-held path): the decision whose stage 4 this unblocks
- ADR-0049 (three experiences behind one navigation): the composition layer as a shared capability

## Context

Two competing home compositions existed, and the swap between them silently
removed working surfaces.

A change to `platform/web/routes/index.tsx` made `/`, with no `?q=` or `?p=` on
the URL, render an intro overlay, the browse nav, and the CMS storefront renderer
for a page that is either the app key's published `home` page or an inline
fallback of exactly three blocks: a `Search` block, **one** `ProductRow` holding a
**single hardcoded d-tag**, and a `Categories` block with three links.

`BrowseIndexHost` — the browse home with the hero, the wall strips, the measured
stats line, the live category rows and the split view — was **no longer the
home**. It was reached only when `?q=` or `?p=` was present. Nothing was deleted;
it was displaced from the route.

So the front page lost, in one move: the scrolling wall strips, the measured
"N items loaded from N sellers" line, the live category rows, and the hero
composition the intro storyboard was written to hand off to.

**Why the CMS block set could not express it.** The registry offered twelve
blocks in four categories, and not one was live-browse-shaped:

- `identity`: `ProfileHeader`, `Hero`
- `content`: `Text`, `Image`, `LinkList`, `Search`
- `commerce`: `ProductGrid`, `FeaturedProduct`, `ProductRow`
- `layout`: `Divider`, `Spacer` (plus `Categories`)

There was no block for the wall strips, none for the measured stats line, none for
a streamed browse feed, and none for auctions. `ProductGrid` and `FeaturedProduct`
are author-anchored. `ProductRow` is the deliberate exception: its slot fetches by
the explicit `#d` addresses in the document across any author, because an
author-scoped read on a CMS-authored page would always be empty.

**There was no category for live or derived content at all.** The taxonomy itself
had no place to put such a block, which is why one was never added.

The regression was therefore not a decision to remove features. It was a
composition layer narrower than the thing it replaced.

## Decision

**The home stays a CMS page, and the block set is extended to cover the live
surfaces.** Concretely, four blocks are added:

1. **A live product-strips block** — the wall strips. `ui/browse/product-strip.tsx`
   already exists; the block wraps it and supplies data through the existing slots
   mechanism.
2. **A measured-stats block** — the "N items loaded from N sellers" line, fed by
   `feed.stats`, with the existing test's string unchanged.
3. **A live browse-feed block** — the streamed grid, for a page that wants the
   full experience.
4. **An auction block** — the 1440 protocol's listings (ADR-0050), so auctions are
   composable rather than bolted on.

The block set therefore becomes **a real API that has to be designed rather than
accreted**. That is the honest cost of this decision, and it is accepted.

### Why this also answers "auctions are completely separate"

`/auctions/catalogue` had **zero inbound links** — not the header, not the nav, not
the home. It was reachable only by typing the URL. That is not a styling problem;
it is that auctions were never part of the composition layer.

An auction block makes auctions composable: an author can place an auction block
beside a product row, the generic blocks work on it the same way, and the browse
and search surfaces can include it. That is what an interconnected UI experience
means concretely — one composition layer, not a bolted-on route.

This **supersedes the chain-fed Catalogue's ambition** rather than reviving it: per
ADR-0051 the Catalogue is deferred as a halfway state. The auction block is how
auctions enter the app experience; the Catalogue is not.

### The auction block's ordering constraint

The auction block **follows** the relay read adapter and cannot be built before it.
A block that cannot resolve its data is exactly the placeholder problem this
decision exists to fix.

## Consequences

### What this unblocks

- **Stage 4** of ADR-0051 — auctions wired into the app experience.
- **The intro storyboard**, whose hardest requirement — the animation's last frame
  must match the hero's first frame — was **unmeetable** while the overlay sat on a
  CMS storefront rather than a hero. Under this decision there is a defined target
  again.
- **The `ProductRow` fallback carrying one hardcoded d-tag**, which is a
  placeholder masquerading as content.

### What this does not change

- The CMS remains the composition layer. The ruling that the home is CMS-produced
  is honoured, not reversed.
- The published-page schema and its validation. The new blocks are additions to the
  block set, not a change to how a page document is validated.

### The prerequisite this decision surfaced, and did not settle

The home is **not authorable**, verified on master:

- The **home** reads the **app key's** document with `d = 'home'`
  (`platform/web/routes/index.tsx`).
- The **editor** publishes with `d = 'storefront-page'` as the **logged-in user**.

**The addresses do not meet and the signer is not the app key.** So publishing a
page in the editor can never change the home, which is why the home rendered only
its inline fallback.

The new live blocks are useless for the home until the home can actually be
authored. The options are:

- let the editor target the app key's `home` address (an admin-scoped editor, or an
  explicit address selector), or
- change the home's addressing to `storefront-page` so the existing editor reaches
  it (simpler, but collides with per-user profile pages using the same address), or
- publish the home document at the event level as the app key (a stopgap for
  testing, not a fix — the app key is not exposed in the UI).

This is an **owner editorial call** and is flagged rather than chosen here. It is a
prerequisite for authoring a real home document.

Worth knowing: `/home` resolves through the `/$vanityName` route, so the app key's
`home` address can be *inspected* directly even while nothing can write it.

## Alternatives considered

- **Restore the browse hero as the home unconditionally**, keeping the CMS for
  authored pages elsewhere. Rejected: it contradicts the owner's ruling that the
  home page is CMS-produced, and it leaves auctions with nowhere to live, since the
  browse host has no auction surface either.
- **Keep the CMS home and hand-extend the inline fallback** until the home looks
  right. Rejected: it puts the composition back in code, duplicated from the CMS,
  and still cannot express live surfaces without new blocks. It treats the symptom.
