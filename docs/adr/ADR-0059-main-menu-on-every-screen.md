# ADR-0059: Main Menu on Every Screen, Theme in App Settings

## Status

Proposed — awaiting the owner's yes on the PR.

## Date

2026-11-26

## Related

- ADR-0049 (three experiences behind one navigation), §3: the console bar carried no browse nav
  list and no account menu. This ADR changes that part of §3; the rest stands.
- ADR-0022 (admin console appearance): the style, colour and mode choices themselves are unchanged.

## Context

Opening **Dashboard** from the account menu (top right) took the person to the dashboard, and the
top bar dropped the main menu: Products / Auctions / Community on the left and the account menu on
the right. The owner reported that this feels like a dead end, where the only way out is the
browser's back button or the small "Go to browse" pill.

The top bar also carried an **Appearance** button on every console page. It is a per-person
setting that is rarely changed, and the owner asked for it to live with the other settings.

## Decision

1. **The main nav list is in the top bar on every screen.** `navConfigFor` gains `mainNav`, true
   for every experience. The seller and admin bars show the same Products / Auctions / Community
   list (and the operator's pinned pages) as browse. Only the product search stays browse-only.
2. **The account menu is in the top bar on every screen.** The console's sidebar keeps its own
   sign-out row; the account menu is the same one browse uses.
3. **The Appearance button leaves the top bar and the compact panel.** Its choices move to a new
   **Admin Theme Settings** section at the bottom of App Settings (`/admin/app-miscelleneous`).
   The section shows the same style, colour and mode rows, applies each choice at once and saves it
   in this browser, as before. It is not an instance setting: Save Settings does not publish it.
4. The console brand link, the crumb, the "Go to browse" exit and the page-builder fold control are
   unchanged.

## Consequences

- The dashboard and admin console no longer read as a separate app with no way back.
- The console theme can only be changed from App Settings, which only the instance owner can open. Anyone who is not the owner
  keeps whatever theme was last chosen in that browser, or the default. If sellers need
  the control, a seller settings page can mount the same `AppearanceSettings` component.
- Tests: `platform/web/layout/AppBar.test.tsx` now asserts the nav list and account menu on console
  paths and no appearance control in the bar; `ui/admin-theme/appearance-settings.test.tsx` covers
  the inline section.
