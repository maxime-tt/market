# ADR-0049: Three Experiences Behind One Navigation

## Status

Proposed

## Date

2026-11-23

## Related

- `platform/web/routes/__root.tsx`: the one `AppBar` mount, on every route
- `platform/web/layout/appChrome.ts`: `usesArenaChrome`, today's pathname negation
- `platform/web/layout/AppBar.tsx`, `platform/web/layout/MobileMenu.tsx`, `platform/web/layout/navItems.ts`
- `platform/web/layout/AccountMenu.tsx`: the account menu, today buyer-only
- `ui/nav/model.ts`: `DASHBOARD_NAV`, `resolveNavView`, the `{ isAdmin }` gate
- `ui/nav/sidebar-nav.tsx`: `SidebarNav`, today the dashboard's own sidebar
- `platform/web/routes/_dashboard-layout.tsx`: the dashboard layout and its `isMobile` breakpoint
- ADR-0022 (admin console theme), ADR-0025 (every public page in the arena chrome), ADR-0041 (dashboard menu tidy and page settings), ADR-0046 (page addresses live on pages)

## Context

The app has three audiences and one navigation. Every visitor gets the same
`AppBar`, mounted unconditionally at `__root.tsx:97`. What changes on
`/dashboard*` is only the token set: `usesArenaChrome` is

```
return !(pathname === '/dashboard' || pathname.startsWith('/dashboard/'))
```

so the dashboard receives the browse bar with light tokens instead of arena
tokens. The bar is not reconfigured for the dashboard; it is re-skinned. A
search field that searches products, and a nav list of Products / Auctions /
Community, follow the seller into a workspace where none of them apply.

The result is three navigation arrangements that do not agree:

1. **The `AppBar`**, on every route, browse-oriented, with product search.
2. **The dashboard sidebar** (`SIDEBAR_NAV` over `DASHBOARD_NAV`), with its own
   sections, collapse toggle and footer link, drawn *under* the bar.
3. **The editor chrome**, on CMS routes: a breadcrumb plus a Show/Hide menu
   panel, a third pattern again.

On the dashboard homepage both the bar and the sidebar are visible at once, and
they describe different products.

`DASHBOARD_NAV` also mixes its audiences. It carries 24 items in five sections
plus a footer link, and the roles are interleaved rather than separated:

- **ACCOUNT** holds profile and setup controls over Nostr keys (a seller/admin
  concern) and `Your Purchases` (a buyer concern) as siblings. `Payments` and
  `Receive Payments` are already merged as tabs, as are `Your address` and
  `Nostr Address`, so the section is partly consolidated and partly not.
- **PRODUCTS** holds `Bids` — bids *placed*, a buyer concern — beside `Products`,
  `Collections` and `Shipping Options`, which are seller concerns.
- **WEBSITE** holds `My page`, the seller's own storefront builder (not gated),
  beside `Site homepage`, `Pages` and `Routes`, which are admin-gated. Two
  audiences under one heading.
- **APP SETTINGS** is admin-only and has no seller counterpart.

The account menu has the mirror problem: `Profile`, `Share your invite link`,
`Wallet`, `Dashboard`, `Cart`, `Currency`, `Sign out`. All of it is buyer-facing
except `Dashboard`, which is the single door to selling.

## Decision

### 1. Three experiences

- **Browse** — the default, for everyone. Products, auctions, community,
  profiles, a seller's public page, purchases, messages, preferences,
  notifications, wallet.
- **Seller** — reached by an explicit path prefix. Listing, selling, orders,
  bids received, shipping, the seller dashboard.
- **Admin** — reached by an explicit path prefix. Instance configuration,
  relays, blacklists, team, app settings, the site's own pages.

An experience is a claim about what the visitor is doing right now, not a trait
of the person. The same person is in the browse experience while shopping and
the seller experience while listing.

### 2. The switching rule: route decides, role gates

The path prefix decides the experience. The role gates entry.

- No prefix, or a browse prefix: **browse**.
- `/dashboard/*`: **seller**.
- `/admin/*`: **admin**.

Reaching a prefixed experience requires the matching capability: seller for the
dashboard prefix, admin for the admin prefix. A visitor without the capability
who hits a prefixed path is sent to the browse equivalent, not shown a wall.
Browse is the default and needs no gate, because it is where everyone starts.

Why route and not mode: it is stateless, it is already how `usesArenaChrome`
works, it survives a reload and a shared link with no extra state, and it is
testable as a pure function of `pathname` plus capability flags.

Why not "role decides": a seller who is shopping must be able to browse. Role as
the *chooser* would strand them in a workspace. Role belongs on the door, not on
the room.

**The preview exception.** A seller previewing their own page stays in the
browse experience, at `/preview` (there is one preview per seller, so no
identifier is needed in the path). Preview is a browse-experience view of the
seller's own draft, rendered with browse chrome, because that is what the
visitor will see. Same for an admin previewing the site homepage.

### 3. The navigation bar is one component, configured per experience

There is one navigation component. Each experience supplies its own
**configuration**: the links, the optional actions, and whether search is
present.

What is shared is the component and its behaviour — how it collapses, how it
renders on small screens, how it badges, how it keyboard-navigates. What differs
is configuration, which is data.

Consequences that are part of this decision:

- **No product search in the seller or admin experience.** The browse bar's
  search searches products, and that is meaningless in the dashboard. An
  experience may supply a different search with different semantics, or none.
  The seller experience ships with none.
- **No duplicate dashboard bar.** The dashboard does not draw a second
  navigation surface under the shared bar. The sidebar becomes a
  configuration of the same component, not a parallel one.

### 4. The sidebar is a shared view, not the dashboard's private one

The dashboard's sidebar is the better-organised of the two small-screen
treatments, and the browse experience's mobile menu is the weaker one: it opens
a full-page menu whose links say less than the dashboard's. This decision
adopts the dashboard's organisation for both.

- The sidebar becomes a view of the shared navigation component, available in
  every experience.
- The browse experience gains it **behind a toggle**, off by default, so the
  browse chrome is unchanged for visitors who do not want it. The toggle is the
  off switch for the panel, not a separate feature.
- The mobile menu is a view of the same panel, not a second list. Whatever the
  panel shows, the mobile menu shows.
- The browse experience keeps its existing trigger button and its position. The
  button is the good part of the current browse treatment; what changes is what
  it opens.

### 5. Components are reused across experiences; that is the rule

The page builder (Puck) is invoked by **both** the seller experience (the
seller's own shop page) and the admin experience (the site's homepage and its
other pages). It is one builder, mounted by whichever experience calls it, with
its internal chrome — the breadcrumb and Show/Hide menu — owned by the builder
itself.

This is not an exception carved out of the three-experience model. It is the
model: **experiences own navigation and routing; components are shared.** The
same applies to messages, the wallet, the product form, and the order views,
which appear in more than one experience because they belong to more than one
audience.

### 6. Buyer screens leave the dashboard

Screens that belong to the browse experience move out of the seller prefix and
are reached from the account menu, which becomes the buyer's control surface:

- **Stays in browse, reached from the account menu:** purchases, messages,
  preferences, notifications, wallet.
- **Merges into one preferences screen:** preferences and network.
- **Leaves the dashboard:** `Bids` (bids placed) is a browse concern; bids
  *received* stay with the seller's lots.
- **The account menu gains the seller door:** "Become a seller" when the
  capability is absent, "Seller dashboard" when it is present. `Dashboard` as a
  bare label goes away.

### 7. One mobile breakpoint

`AppBar` hides its nav list below `xl` and routes entries through `MobileMenu`;
`_dashboard-layout.tsx` computes its own `isMobile` as anything below `xl`. Two
systems decide one question and can disagree. There is one breakpoint, owned by
the shared navigation component.

## Consequences

### The seller predicate has to exist

`adminOnly` works because `amIAdmin` answers it. Nothing answers "is this person
a seller", and this decision requires that it does — the dashboard prefix gates
on it.

Three candidates, and the choice is deliberately left open here because it is a
product decision with real consequences:

1. **Has listed something.** Derived from the seller's own listings. Requires no
   new state, no new event, and reflects reality automatically — but a seller
   with no listings is invisible, and listing is the very thing the seller
   experience is for, so it cannot be the gate on first listing.
2. **Explicit opt-in.** A "become a seller" action writes a flag. Clean gate, one
   deliberate step, and the empty state is honest ("you have not listed yet") —
   but it is new persisted state and a new thing that can desync.
3. **Any signed-in visitor.** Everyone can sell. No new state at all, and the
   seller experience is simply the workspace you get when you want it — but it
   makes "seller" mean nothing and abandons the role gate this ADR is built on.

**Recommendation: (2), explicit opt-in, with the storefront builder entry
pointing at it.** It is the only one that both gates the prefix and lets someone
list their first product, which (1) cannot do. (3) is rejected because it makes
the gate fictional.

### What this changes

- The shared navigation component gains an experience parameter and a
  configuration per experience; `usesArenaChrome`'s pathname negation is
  replaced by a positive "which experience" resolution.
- `DASHBOARD_NAV`'s sections are re-cut by audience, and buyer items leave it.
- The account menu becomes the buyer's control surface and gains the seller door.
- Several buyer routes move out of `/dashboard/*`; redirects are needed for
  links already in the wild.
- The dashboard's own bar is deleted.

### What this does not change

- The underlying data, relays, and stores. All three experiences read the same
  products, orders, auctions and notification ledger.
- The notification ledger and its badge keys. A notifications screen surfaces
  the existing ledger rather than adding a counter to it.
- The page builder's internals, apart from where it is mounted from.

## Alternatives considered

- **One app with three navigation configurations, chosen by role.** Rejected:
  strands a seller in the workspace while shopping, and makes the experience a
  trait of the person rather than the task.
- **Three separate applications.** Rejected by the operator, and the infrastructure
  sharing here is real — auth, relays, stores, the notification ledger and the
  mixer of shared components are already common.
- **Keep the bar re-skinned per path and leave the dashboard sidebar.** Rejected:
  this is the status quo, and it is the two-bars problem.
- **Separate the page builder into the admin experience.** Rejected: the seller
  builds their own shop page with it, so it would either be duplicated or force
  sellers through admin chrome to edit their own shop.
