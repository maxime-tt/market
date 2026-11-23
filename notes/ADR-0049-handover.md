# Handover — ADR-0049: Three Experiences Behind One Navigation

**For:** an OMP session working the tasks one by one.
**From:** Hermes, on behalf of Maxime.
**Date:** 2026-11-23.

Read this whole document before starting. Then read the two companion documents
in full — they are the authority, and this handover does not replace them.

## The documents

- **ADR-0049**, the decision record:
  `docs/adr/ADR-0049-three-experiences-behind-one-navigation.md`
- **The implementation plan**, six work items with verification steps:
  `notes/ADR-0049-implementation-plan.md`. It sits in `notes/` beside the other
  working notes rather than in `docs/adr/`, because `docs/adr/` is the registry
  of decision records and the registry is enforced.
- `docs/adr/README.md`, the ADR registry. ADR-0049 is numbered `0049` and is in
  the index. Do not renumber it. The registry is the single source of truth for
  ADR numbers and a CI check enforces it.

## What the work is, in one paragraph

The app has three audiences and one navigation. Every visitor gets the same
`AppBar`, mounted unconditionally at `platform/web/routes/__root.tsx:97`. What
changes on `/dashboard*` is only the token set, via `usesArenaChrome`
(`platform/web/layout/appChrome.ts:22`), which is a pathname negation:

```
return !(pathname === '/dashboard' || pathname.startsWith('/dashboard/'))
```

So a product search and a Products/Auctions/Community list follow the seller
into their workspace. The result is three navigation arrangements that disagree:
the browse bar, the dashboard's own sidebar drawn under it (both visible on the
dashboard homepage), and the editor's breadcrumb plus Show/Hide menu on CMS
routes. Meanwhile `DASHBOARD_NAV` in `ui/nav/model.ts` interleaves its audiences
— `Your Purchases` beside `Receive Payments`, `Bids` (placed) among seller
items, and the seller's own page builder under the same heading as admin-only
site pages.

The work separates the three experiences, gives them one shared navigation
component configured per experience, deletes the duplicate bar, and moves the
buyer screens out of the seller workspace.

## The rulings, so you do not have to ask again

All open questions are answered. Do not re-litigate these; if you believe one is
wrong, stop and report rather than deciding unilaterally.

1. **Experiences are browse, seller, admin.** Browse is the default for
   everyone. Seller and admin each get their own path prefix.
2. **Route decides, role gates.** The prefix decides which experience you are in;
   the capability gates whether you can enter it.
3. **The seller predicate is explicit opt-in, per instance, stored as a boolean
   in an app-specific Nostr event** authored by the person. It answers "has this
   person onboarded as a seller on this instance" — **not** "is this person a
   seller on NIP-99". Those are different questions and the ADR explains why.
   Onboarding branches on arrival (an existing NIP-99 seller with listings gets
   a claiming/importing flow; someone with nothing gets the ordinary one), but
   both set the **same single flag**.
4. **Notifications is a screen**, with a panel in the account menu that leads to
   it.
5. **`/admin/*` gets its own prefix**, moved in item 5 while the redirects are
   already being written.
6. **The page builder is shared** by the seller and admin experiences. It is not
   owned by either, and it is not a fourth experience.
7. **Panel and screen are two depths of one view**, not two features. A glance is
   a panel; an engagement is a screen. One view mounted twice, so they cannot
   drift.

## Order of work

Items 1 and 2 are prerequisites for everything else. Do not start 3 before they
land.

1. The seller predicate.
2. Resolve the experience from the path.
3. One navigation component, three configurations.
4. Delete the duplicate bar; unify the sidebar and the breakpoint.
5. Relocate the buyer screens, and move admin to its own prefix.
6. The notifications screen.

Each item in the plan ends with a **Verify** step. Do that step. "The nav looks
right" is not evidence, and an item is not done because the code compiles.

## Standing rules for this repository

These are the operator's, and they are not negotiable:

- **One mechanism per behaviour.** Once you have unified something, leave one
  implementation behind. Two ways to decide the current experience, two
  breakpoints, or two sidebar implementations is a failed item.
- **Backwards compatibility is never a reason on its own.** Old paths get
  redirects because links exist in the wild, not because the old structure
  deserves to survive. Do not add compatibility shims to avoid a change.
- **Nothing committed needs conserving.** Any chain, relay or mint state can be
  wiped at any time.
- **Verify before claiming.** Run the test you are citing. Do not report a step
  as done on the strength of having written the code.
- **Do not commit to `master`.** Upstream is `PlebeianApp/Reckless`, remote
  `upstream`, branch `main`.
- **Follow the ADR convention.** Any change to a decision updates its ADR in the
  same PR, and the registry in `docs/adr/README.md`.

## Things that will trip you up

- **The generated route tree is churn.** `platform/web/routeTree.gen.ts`
  regenerates on every server start with tabs-vs-spaces differences. If it shows
  as modified and you did not mean to change it, revert it with
  `git checkout -- platform/web/routeTree.gen.ts`. A 2,409-line diff of pure
  whitespace is not your change.

- **The type gate has a pre-existing baseline.** `bunx tsc -p tsconfig.json
  --noEmit` reports ~116 errors across files unrelated to this work
  (`platform/web/auctions/auctionPublishBid.ts`, `WalletSelector.tsx`,
  `Comments.tsx`, `MigrationForm.tsx`, `widget-book/libraries/auction.tsx`, and
  others). These are not yours. Check that *your* files are clean rather than
  expecting a zero-error run:
  `bunx tsc -p tsconfig.json --noEmit 2>&1 | grep -E "error TS" | grep <your-file>`

- **Three storefront tests are a port-contention flake.**
  `platform/web/storefront/storefrontIngest.e2e.test.ts` fails when run inside
  the whole storefront suite and passes in isolation. Not your change.

- **`bun test` on the whole repo is slow and noisy.** Run the file you changed.

- **`usesArenaChrome` is a negation.** Item 2 replaces it with a positive
  resolution. Do that deliberately rather than adding a second predicate beside
  it.

- **Mobile is the real constraint.** `AppBar` hides its nav below `xl` and uses
  `MobileMenu`; `_dashboard-layout.tsx` computes its own `isMobile` below `xl`.
  Two systems, one breakpoint, one question. Unifying the bar must answer
  small screens or you will ship two hamburgers.

- **Admin items currently vanish silently.** Maxime went looking for the admin
  routes and page builder on the reckless instance and could not find them,
  because they were not an admin. An unobtainable item should say why it is
  absent, or what to do to get it. Handle it in item 3.

## Environment

- Repository: `/home/admin_maxime/work/market` is the main worktree. The e2e
  instance runs from `/home/admin_maxime/work/wt-e2e`, a git worktree, pinned by
  `market-e2e.service` (systemd user unit) on port 3460, behind Kami on 8797,
  publicly at `https://market-e2e.playday.it`.
- Deploying the e2e instance: move the worktree to the commit, `systemctl --user
  restart market-e2e.service`, and wait — the server runs its own web build on
  boot (watch `journalctl --user -u market-e2e.service` for `build:web` and
  `Serving the prebuilt bundle`). `data/pages/` and `data/routes.json` in that
  worktree are untracked local site data. Do not delete them.
- Full paths, human-readable commands. The operator is not a programmer: no
  `sed`, no `awk`, no clever shell.

## Reporting

Report at the end of an item, not during it. Per item: what changed, what you
ran to verify it, what that returned, and what is left. If something blocked you,
say so plainly rather than working around it silently.
