# ADR-0049 — Implementation Plan

Six work items. Each is independently shippable behind the last, and each ends
with a verification step, because "the nav looks right" is not evidence.

Order matters: items 1 and 2 are prerequisites for everything else, because
nothing can be gated or configured until the experience and the seller predicate
exist as concepts in code.

---

## Item 1 — The seller predicate

**Why first.** The dashboard prefix gates on "is this person a seller", and
nothing in the codebase answers it. `adminOnly` works only because `amIAdmin`
exists. Until this is defined and checkable, item 3 cannot be written.

**Decided: explicit opt-in, per instance, stored as a boolean in an
app-specific Nostr event** authored by the person. It answers "has this person
onboarded as a seller on this instance", which is **not** the same question as
"is this person a seller on NIP-99".

**Build.**
- One predicate alongside `amIAdmin`, in the same query/selector shape so
  callers already know the pattern. There is no seller concept in the code
  today; this is new.
- The persisted boolean, as an app-specific event authored by the person. Mirror
  the existing curation-list event shape rather than inventing one.
- The onboarding, which **branches on arrival but sets one flag**:
  - a NIP-99 seller with existing `30402` listings gets an onboarding that
    recognises and claims/imports those listings;
  - someone with nothing gets the ordinary onboarding ending in a first listing.
- The empty state for a seller who has the flag and no listings.

**Verify.** Unit-test the predicate's three states — flag absent, flag present
with no listings, flag present with listings — and confirm the admin predicate's
existing tests still pass unchanged. Confirm an instance-seller flag is
independent of whether that pubkey has NIP-99 listings on other relays.

---

## Item 2 — Resolve the experience from the path

**Why second.** Every other item consumes this. It replaces a pathname
negation with an explicit resolution.

**Build.**
- A pure function `resolveExperience(pathname, capabilities)` returning
  `'browse' | 'seller' | 'admin'`, unit-testable with no React and no router,
  matching how `ui/nav/model.ts` is already written.
- Prefixes: `/dashboard/*` → seller, `/admin/*` → admin, everything else →
  browse.
- Replace `usesArenaChrome`'s negation with a positive resolution, keeping the
  arena-token behaviour for browse unchanged.
- The gate: a visit to a prefixed path without the capability redirects to the
  browse equivalent.

**Verify.** Table-driven tests over the three prefixes, the boundary cases
(`/dashboard`, `/dashboard/`, `/admin`, `/admin/`, a path that merely starts
with the string `dashboard` such as `/dashboardx`), and the preview exception
(`/preview` resolves to browse). Confirm the browse experience's rendered tokens
are unchanged from before this item.

---

## Item 3 — One navigation component, three configurations

**Why third.** This is the core of the ADR and depends on items 1 and 2.

**Build.**
- Extract the shared navigation component: its behaviour (collapse, badges,
  keyboard navigation, small-screen handling) lives in one place, and each
  experience supplies a configuration as data.
- Browse configuration: the current bar — Products / Auctions / Community, the
  product search, the account menu, and the operator's pinned pages.
- Seller configuration: the seller's sections, **no product search**, the
  account menu.
- Admin configuration: the seller's sections plus the admin-only ones, no
  product search.
- Re-cut `DASHBOARD_NAV`'s sections by audience: buyer items leave, seller and
  admin items separate. `Bids` splits into bids placed (browse) and bids
  received (seller).

**Verify.** Render each configuration and assert the resulting link set against
an expected list, per role — seller, admin, and seller-who-is-also-admin. Assert
search is absent from the seller and admin configurations. Reuse the existing
`resolveNavView` tests as the regression baseline.

---

## Item 4 — Delete the duplicate bar; unify the sidebar and the breakpoint

**Why fourth.** It is the visible complaint, and it is only safe to do once the
shared component exists.

**Build.**
- Remove the dashboard's own bar so exactly one navigation surface exists per
  experience.
- The sidebar becomes a view of the shared component, not a parallel
  implementation.
- One breakpoint, owned by the shared component, replacing both `AppBar`'s
  `xl` threshold and `_dashboard-layout.tsx`'s independent `isMobile`.
- The mobile menu becomes a view of the same panel, so the panel and the mobile
  menu cannot disagree.
- The browse experience gains the sidebar behind a toggle, off by default. Keep
  the existing trigger button and its position, per the ADR.

**Verify.** Load the dashboard homepage and confirm only one navigation surface
is present. Walk every dashboard route and confirm the bar does not return.
Check the browse experience is unchanged with the toggle off. Test above and
below the breakpoint in both experiences, and confirm no route renders two
hamburger triggers.

---

## Item 5 — Relocate the buyer screens, and move admin to its own prefix

**Why fifth.** Independent of item 4, but it is what makes the seller experience
navigable: the buyer screens do not belong in it.

**Build.**
- Move purchases, messages and preferences out of `/dashboard/*` into the browse
  experience, reached from the account menu.
- Merge preferences and network into one preferences screen.
- **Move the admin surface to its own `/admin/*` prefix** as part of this item,
  while the redirects are already being written, rather than paying for a second
  batch later. The admin routes are under `/dashboard/app-settings/*` today.
- Redirect the old paths, since links to them exist in the wild and in the
  notification ledger.
- The account menu gains the seller door: "Become a seller" when the flag is
  absent, "Seller dashboard" when it is present. Drop the bare `Dashboard` label.
- Messages stays reachable from both experiences — it is genuinely shared, and
  the ADR's rule is that components are reused, not owned.

**Verify.** Every moved route answered at its new path, and its old path
redirecting. An admin lands in the admin experience, not the seller one. The
account menu shows the correct door for each of: signed out, signed in without
the seller flag, signed in with it. The e2e specs that reference the old paths
are updated and green.

---

## Item 6 — The notifications screen

**Why last.** Genuinely new, and the only item not already implied by existing
code.

**Decided: a screen, with a panel in the account menu that leads to it.**

**Build.**
- The account menu's panel gains a notifications panel: selecting notifications
  replaces the panel content in the same anchored position, and a "See all"
  opens the screen (ADR-0049 decision 8).
- The screen surfaces the existing notification ledger.
- It must surface the ledger, not add an eleventh counter. There are already ten
  badge keys feeding the sidebar; a screen that invents its own count is the
  failure mode to avoid.

**Verify.** Each of the ten ledger counters appears and can be cleared, and
clearing one updates the corresponding badge in the navigation. The panel and
the screen show the same items, because they are one view mounted at two depths.

---

## Cross-cutting

- **One mechanism per behaviour.** The repo's standing rule applies sharply here:
  there must not be two ways to decide the current experience, two breakpoints,
  or two sidebar implementations left behind.
- **Nothing here is backwards-compatibility work.** Per the operator's standing
  position, old paths get redirects because links exist in the wild, not because
  the old structure deserves to survive.
- **ADR status.** ADR-0049 stays `Proposed` until item 2 lands; the switching
  rule is the load-bearing decision and it will have been proven in code by
  then. Return to `docs/adr/README.md` and flip it to `Accepted` in the same PR
  that lands item 2.
- **The editor's internal chrome.** The CMS breadcrumb and Show/Hide menu are
  owned by the builder, not by an experience, per ADR-0049 decision 5. The
  non-clickable first breadcrumb item is a separate defect and gets its own
  ticket rather than being folded in here.
- **The visibility confusion is the bug, not the user.** The operator went
  looking for the admin routes and page builder on the reckless instance and
  could not find them, because they were not an admin. Admin-gated items simply
  vanish with no explanation. Whatever the nav lands as, an item the viewer
  cannot reach should say why it is absent, or say what to do to reach it.
  Worth handling in item 3, where the configuration per role is written.

## Open questions

None outstanding. All three questions from the first draft are ruled:

1. **The seller predicate** — explicit opt-in, per instance, boolean in an
   app-specific event, with onboarding that branches on arrival. Ruled.
2. **Notifications** — a screen, with a panel in the account menu leading to it.
   Ruled.
3. **`/admin/*`** — its own prefix now, moved in item 5. Ruled.
