# ADR-0061: One Pages List, Built-in and Custom, and Routes Retires

## Status

Accepted

## Date

2026-11-29

## Related

- ADR-0046 (page addresses live on Pages, Routes leaves the menu) — amended by this ADR
- ADR-0041 (dashboard menu and page settings), ADR-0049 (admin console)
- `platform/web/routes-authoring/sitePages.ts`, `platform/web/routes-authoring/pageAuthoringPage.tsx`, `platform/web/routes-authoring/useSiteMenu.ts`
- `sdk/config/siteMenu.ts`, `sdk/config/schemas/app.ts` (`menuBuiltIns`), `platform/web/layout/navItems.ts`
- `ui/settings/site-pages-views.tsx`

## Context

ADR-0046 moved page addresses onto Pages and hid Routes from the menu, but
kept the Routes table one link away ("All addresses"). Two problems remained:

1. Pages only listed the custom pages signed by the admin who was signed in.
   The built-in pages (Products, Auctions, Community, Nostr, FAQs, Posts,
   Lists, Workshop) are compiled-in routes and appeared nowhere. A page
   another admin, or the app key, made was invisible too. On
   reckless.plebeian.app this meant a site with a dozen working pages showed
   one row: Home.
2. The top menu was hard-coded (Products, Auctions, Community, plus Nostr
   behind `showNostrLink`). There was no way to add FAQs or Workshop to it, or
   take Auctions out, without a code change.

The Routes table itself (bindings, renderers, series) was confusing and is not
needed for anything Pages can now do.

## Decision

1. **Pages is one list of every page on the site.** One table: Home, every
   built-in page, and every custom page anyone on the team signed (app key,
   owner, admins). Each row shows its address, whether it is live, and whether
   it is in the top menu. Search, and filter chips: All, Built in, Custom, In
   menu. A read-only strip above the table shows the top menu as visitors see
   it.
2. **Home is one row.** Older copies of `home` by other team keys collapse
   into it; the newest live copy is what `/` serves (same rule as
   `chooseHomePage`). Its menu cell is "Logo link", not a switch.
3. **Built-in pages get a top-menu switch.** A new optional app-settings field,
   `menuBuiltIns: string[]` (kind-31990, beside `plugins` and
   `relaySelection`), lists the built-ins in the menu, in order. Absent means
   the menu before this ADR: Products, Auctions, Community. Unknown names are
   skipped, so an older or newer build never renders a broken link. Switching
   one on appends it; switching off removes it.
4. **Nostr keeps `showNostrLink`.** Its row's switch writes that field, so the
   App Miscellaneous checkbox and Pages agree. It is not in `menuBuiltIns`.
5. **Custom pages keep ADR-0046's switches** (Show / Hide, Top menu, menu
   label), now on every team page. Only the signer's own pages get Edit; a
   page signed by someone else is labelled "by app key" or "by <short key>".
6. **Routes retires.** `/admin/routes`, `/admin/routes/new`,
   `/admin/routes/$path` and the old dashboard `app-settings/routes*` paths
   redirect to `/admin/pages`. The "All addresses" link, the Routes tile on
   the admin index and `routeAuthoringPage.tsx` are removed. Bindings made in
   the old table still show as rows (another author's page, or a series or
   renderer address) so nothing on the site is invisible, and they can be
   hidden from Pages.
7. **No drag-to-reorder in this change.** The menu order is the order pages
   were switched on (built-ins), then pinned pages by `nav.order`. The
   preview strip is read-only.
8. **Pages opens on a site map; the list is the other view.** The map is
   found, not authored — there is no "connect pages" step. Links come from:
   the top menu (Home, via the logo, to each menu entry, in order); the
   footer's own site links (`/faqs`, and the terms page when it is on this
   site); every link inside a team page's blocks (`href`, `ctaHref`,
   `linkHref`, link lists and links written in text), keeping only paths on
   this site; product and auction blocks (to "Product pages" / "Auction
   lots"); and the built-in item pages under Products, Auctions and Posts.
   Levels are a walk out from Home, so a page sits at the fewest clicks it
   takes to reach. Only downward links are drawn; upward and sideways links
   are listed in the side panel ("Linked from" / "Links to"), so the map
   never tangles. A page no walk reaches sits in a "Not linked from anywhere"
   tray with Edit and an "Add to menu" button (a custom page not shown yet is
   shown at its own name first). Drag-to-menu is later. Pure, tested
   (`siteMap.ts`, `pageLinks.ts`).
9. **Every page has Edit.**
   - Your page opens as it is.
   - A teammate's page opens the editor seeded from theirs
     (`/admin/pages/<d>?from=<hex>`); publishing signs your own copy and
     never touches theirs. When their copy holds the address, your row
     offers "Use my copy", which points the address at yours.
   - A built-in page opens your own version at the same address
     (`/admin/pages/<name>`): compiled-in names are bindable (ADR-0046
     `replacesBuiltIn`), so "Use my version" shows it there in place of the
     built-in, and Hide gives the built-in back. Until then your unpublished
     or unshown version sits on the built-in row as a note, not a second row.
   - Built-in pages with their own settings link to them: Products to
     Featured items, Workshop to Plugins.

## Consequences

- A site's page count on Pages matches what visitors can reach.
- The top menu is now site data, signed and the same for the server render and
  the browser (`AppBar`, `NavPanelHost` and `renderAppPage` all pass
  `menuBuiltIns` to `navItems`).
- App Miscellaneous preserves `menuBuiltIns` when it saves, so the two
  screens cannot undo each other.
- A relay read that fails still lists Home and the built-in pages, with the
  error and a retry above the table.
- Series and renderer bindings can no longer be created from the UI. None
  exist on reckless.plebeian.app (`/api/routes` has no bindings). If they are
  needed again, they come back as a row type on Pages, not a second screen.
