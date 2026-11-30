# ADR-0062: Built-in Pages Become Editable Layouts, and One Layout Library

## Status

Accepted (2026-11-30)

## Date

2026-11-30

## Related

- ADR-0061 §9 (every page has Edit) — this ADR changes what Edit opens for a built-in page
- ADR-0046 (page addresses on Pages; `replacesBuiltIn` makes compiled-in names bindable)
- ADR-0028 (magazine home page: the main parts of a page are editor blocks, not hard-coded)
- ADR-019 (unified storefront identity and page builder), ADR-0023 (one theme for app chrome and storefront), ADR-0006 CMS and Nostr-native page building (theme tokens as CSS custom properties)
- `platform/web/routes/products.index.tsx`, `auctions.index.tsx`, `community.index.tsx`, `faqs.tsx`, `posts.index.tsx`, `lists.tsx`, `workshop.tsx`
- `platform/web/storefront/StorefrontBuilder.tsx`, `platform/web/storefront/StorefrontSetupWizard.tsx`
- `sdk/config/storefront/storefrontTemplates.ts`, `sdk/config/storefront/storefrontThemes.ts`

## Context

ADR-0061 gave every page an Edit button. For a built-in page (Products,
Auctions, Community, FAQs, Posts, Lists, Workshop) Edit opens
`/admin/pages/<name>`. No page exists there yet, so the editor shows the
setup wizard: pick one of the six home-page templates and a theme. The admin
expected to see the Auctions page they were looking at, and got a blank
starter instead.

The cause is that the built-in pages are not layouts. They are hand-coded
route screens. There is nothing for the editor to open.

Two more things came up:

1. The pages people see on a site are already made of components, and the
   components read the theme's tokens (ADR-0006). So a layout is not tied to
   the theme it shipped with. Someone using the artist theme may prefer the
   Auctions layout, or a teammate's Community page, over the one their theme
   suggests.
2. The six templates are only offered when a page is first made, and only
   as home-page starters. A good page someone on the team built cannot be
   reused as a starting point.

## Decision

1. **Each built-in page has a default layout.** Products, Auctions,
   Community, FAQs, Posts, Lists and Workshop each get a default layout made
   of editor blocks. It renders the same as the screen does today, with the
   same data, URLs, server render and speed. The route screen renders its
   default layout when no one on the team has bound their own version.
   Nostr stays a fixed screen for now (it is the signer and relay page, not
   content).
2. **The main part of each screen becomes a whole-screen block.** Product
   browser (search, filters, grid), auction list, community feed, FAQ list,
   posts feed, lists and Workshop catalogue each become a block. A block
   brings its own data loading and its own item links (`/products/…`,
   `/auctions/…`, `/posts/…`), so it works on any page, not only at its
   built-in address. The header text, banners and rows around it are
   ordinary blocks (Hero, Text, ProductRow, AuctionList and the rest) that
   can be moved, changed or removed. A whole-screen block is itself built
   from the same shared components as other blocks (cards, filters, grids,
   pagination), so it follows the theme and looks the same wherever it is
   used.
3. **Edit opens the real layout.** Edit on a built-in page opens the
   editor seeded with that page's default layout (the same seeding as a
   teammate's page, ADR-0061 §9). Visitors see no change while you edit or
   save a draft. Publishing signs your own version. "Use my version" binds the
   address to it (ADR-0046 `replacesBuiltIn`), and Hide gives the built-in
   back. The setup wizard is only shown for a new page with no layout.
4. **One layout library: "Start from".** New page, and "Start from…" in the
   editor, open one library. It only holds layouts that are on this
   instance; nothing is fetched from other sites. It has three sources:
   - Templates: the page templates that ship with Plebeian, starting with
     the six starters (blank, link-in-bio, shop, showcase, magazine, zine).
   - Site pages: the default layout of each built-in page.
   - Team pages: every page published by someone on the team (app key,
     owner, admins), newest first.
     Picking one copies its blocks into your draft to edit and make your own.
     It never changes the page it came from. Blank is always there for
     starting from scratch.
5. **Templates are sorted by page type.** Every template has a type: Home,
   About, Shop, Auctions, Community, FAQs, Posts, Links. The library filters by
   type, so it can grow into several About pages, several Community layouts,
   several Auction pages and so on. With "All types" selected, templates
   are shown in one section per type. New templates are added in code, with a
   preview, and ship with a release.
6. **Any layout works with any theme.** Blocks only read theme tokens,
   so a layout is shown in the site's current theme, not the theme it was
   made with. The library previews each layout in the current theme. The
   theme picker stays separate. A template's `defaultThemeId` is only used
   when the site has no theme yet.

## Consequences

- Edit always shows the page you clicked. The first edit of a built-in page
  starts from what visitors see, not from a blank template.
- The built-in route files become thin: they render a layout. Their logic
  moves into blocks under `ui/storefront/blocks/`, with data slots in
  `platform/web/storefront/`.
- Default layouts are compiled in, so every site gets the same defaults
  until someone publishes their own. An older build that does not know a
  whole-screen block skips it and shows a "not supported" placeholder,
  the same as any unknown block.
- Moving the screens into blocks is the large part of the work. It is done
  one page at a time, and each page is checked against a screenshot of today's
  screen before its default layout replaces the hand-coded one.
- A layout copied from a template or a teammate is a copy. Later changes to
  the original do not flow into it.
- Today's templates move from `storefrontTemplates.ts` into a typed template
  list. Link-in-bio is typed Links; the other five are typed Home.

## Settled questions (owner, 2026-11-30)

- A whole-screen block can be used once per page. Two product browsers on
  one page would fight over the same search box and page URL.
- Team pages in the library are live (published and shown) pages only.
  Drafts stay private to their author.
- Nothing is copied from outside the instance, so there is no cross-site
  credit to decide. A copied team page records which page it started from.
