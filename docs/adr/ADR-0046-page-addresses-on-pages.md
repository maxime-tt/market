# ADR-0046: Page Addresses Live on Pages, Routes Leaves the Menu

## Status

Accepted. Amended by ADR-0061 (one Pages list; the Routes table is retired).

## Date

2026-11-22

## Related

- ADR-0041 (dashboard menu and page settings) — amended by this ADR
- ADR-0040 (website builder quick wins), `runs/2026-11-13-admin-routes/ARCHITECTURE.md`
- `platform/web/routes-authoring/pageAddress.ts`, `platform/web/routes-authoring/pageAuthoringPage.tsx`
- `ui/settings/page-authoring-views.tsx` (`PageAddressControls`), `ui/nav/model.ts`

## Context

ADR-0041 put four items under WEBSITE: My page, Site homepage, Pages and
Routes. In use, Routes was confusing. To put a page on the site an admin had to
make it in Pages, publish it, then go to a second screen, learn what a
"binding" is, type the path again and pick the same page from a list. Nothing
on Pages said this step existed, and a working site (the homepage at `/`, the
built-in `/faqs`) never needed it, so an empty Routes table looked broken.

The routing table, kind-30025 route intents, the ingest ACL and the server's
validation are sound. The problem is only where the controls are.

## Decision

1. **Two switches on every page in Pages.** Each row gets "Show at /name" and
   "Top menu". When the page is in the menu, its menu label can be edited in
   place. This is the normal way to give a page an address.
2. **Same writes as before.** "Show at" on signs a `set` intent binding the
   page's own name to the page. Off signs a `remove` for that binding. "Top
   menu" re-signs the binding with or without `nav`; a new entry goes after the
   last one (order + 10) with the page title, or its name, as the label. No new
   event kind, field or endpoint.
3. **Honest states.** `describePageAddress` reads the live table and says one
   of: homepage (shown at `/`, no switch); storefront page (no switch); shown
   (at its own name, or at another path set in the Routes table); off;
   unpublished ("Publish the page first" — a bound unpublished page answers an
   error); taken (another page uses the address); reserved (an app-owned name
   like `api` or `about`). A built-in name such as `faqs` is allowed, with a
   note that it replaces the built-in page. Switches are hidden until the table
   has been read, so they never guess.
4. **Routes leaves the menu.** It keeps its route, title and back rule
   (`hiddenInSidebar`), Pages stays lit while it is open, and an "All
   addresses" link at the foot of Pages reaches it. It stays the place for
   unusual cases: a different path from the page name, another author's page,
   series targets, and removing stale bindings.

## Consequences

- WEBSITE shows My page, Site homepage and Pages. The admin menu loses a row.
- An admin never has to learn the word "route" to publish a page.
- `ui/nav/model.test.ts` pinned Routes as visible; it now pins it hidden, which
  changes ADR-0041 decision 5.
- Covered by `platform/web/routes-authoring/pageAddress.test.ts`,
  `ui/settings/page-authoring-views.test.tsx` and
  `e2e/tests/routes-pages-authoring.spec.ts`.
- The shared e2e sign-in fixture now opens the account menu to find
  Dashboard, because the Reckless header keeps it there. Before this, every
  `merchantPage`/`buyerPage` spec failed at sign-in. Two stale selectors in
  `routes-pages-authoring.spec.ts` are updated to the current form.
