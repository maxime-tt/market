# ADR-0041: Dashboard Menu Tidy and Page Settings

## Status

Proposed

## Date

2026-11-21

## Related

- ADR-0040 (website builder quick wins)
- ADR-0030 (page editor flow), ADR-019 (storefront identity and page builder)
- `ui/nav/model.ts`, `ui/nav/sidebar-nav.tsx`, `ui/settings/page-settings-menu.tsx`
- `platform/web/routes/_dashboard-layout.tsx`, `platform/web/app/collapsedNavSections.ts`
- `platform/web/storefront/StorefrontBuilder.tsx`, `dashboard/products/products.tsx`

## Context

Signed in as an admin at 1366×768, the dashboard menu was 1205px tall with 26
rows, but only 607px of it was on screen. Sellers had to scroll to find their
own page, and the current page could sit out of view.

Rows were about 37px: 7.2px padding top and bottom, a 21px line, and a 2px
border. There was no gap between rows.

Some rows are two halves of one job (Make/Receive Payments, Vanity URL/Nostr
Address). Some are rare (Migration Tool, About). In the page editor, "App
chrome" was an unclear name for "show the site header and footer", and it sat
in the toolbar next to Change template.

`ui/nav/model.test.ts` pinned the menu exactly, so this changes established
behaviour.

## Decision

1. **Tighter rows.** Padding goes to 6px and the line height to 18px, so a row
   is about 32px. Headings are unchanged.
2. **Foldable sections.** Each heading is a button that folds its section. The
   choice is stored in this browser only (`localStorage`
   `dashboard_nav_collapsed`) and is never published. The section holding the
   current page always stays open.
3. **Merged pages, with tabs.** "Payments" has tabs for Make payments and
   Receive payments. "Your address" has tabs for Web address and Nostr address.
   Both old routes stay, and the merged menu row stays lit on either tab.
4. **Rare items leave the menu.** Migration Tool becomes an "Update old
   listings" button on Products. About becomes a small link under the menu.
   Both routes are kept.
5. **A WEBSITE section.** It holds "My page" (the seller's own storefront,
   previously Storefront under ACCOUNT) for everyone, and for admins "Site
   homepage", Pages and Routes. App settings keeps the rest.
6. **Keep your place.** When the route changes, the menu scrolls so the active
   row is visible.
7. **Page settings menu.** In the page builder, a "Page settings" dropdown
   holds "Show site header and footer" (previously App chrome), Change
   template, Copy page link and a link to the address settings.
8. **Most specific match wins.** Only the deepest matching row is lit, so Site
   homepage and Pages are never lit together.

## Consequences

- The admin menu drops from 26 rows to 23 rows plus 5 headings, about 890px.
  That fits a 1080px screen. A 768px screen still needs folding or a short
  scroll.
- Hidden items keep their titles, back rules and full-bleed layout, so old
  links and bookmarks still work.
- Tests that pinned the menu, the widget-book headings, and the builder's
  Change template location are updated. `e2e/tests/dashboard-menu.spec.ts`
  covers folding, tabs, the footer link, the migration button and Page
  settings.
