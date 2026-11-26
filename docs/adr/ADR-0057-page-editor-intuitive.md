# ADR-0057: Page Editor, Intuitive (Ready-Made Sections, See It as a Buyer, Getting-Started Checklist)

## Status

Proposed — branch `feat/editor-intuitive`. Becomes Accepted when merged and checked on the live
instance.

## Date

2026-11-26

## Related

- ADR-0055 (page editor in plain words): picture cards, the status pill and the toasts.
- ADR-0056 (playful touches): Surprise me, which the checklist's colours step points at.
- ADR-0030 (storefront setup wizard): unchanged. The checklist sits beside it, never instead of it.

## Context

The editor now explains itself (ADR-0055) and rewards the author (ADR-0056), but three things are
still harder than they need to be:

- Building a page means dragging one block at a time and knowing which blocks go well together.
- The canvas always shows editor hints and selection outlines, so the author never sees the page
  exactly as a buyer will without publishing and opening it in another tab.
- After the wizard, nothing says what is left before the shop is ready to sell.

## Decision

1. **Ready-made sections.** The block drawer opens with a collapsible "Ready-made sections" shelf:
   Welcome and products, Your story and three favourites, Shop by category, Headline auction, and
   About and links. Pressing one adds its blocks straight after the selected top-level block, or at
   the end, selects the first new block and says so in a toast. Each section carries full props
   for existing block types, tested against the page schema, so nothing it adds can fail
   validation on publish. Single blocks stay below, dragged as before.
2. **See it as a buyer.** A toolbar button hides both sidebars, clears the selection, switches Puck
   to its interactive preview and turns the storefront context's `isEditing` off, so editor-only
   hints (such as ADR-0056's empty shelves) give way to what visitors see. A bar says "You're seeing
   your shop the way buyers will." with the three editor screen sizes and **Back to editing**;
   Escape also exits. On exit the sidebars, selection, preview mode and screen size are put back as
   they were. Links and buttons inside the canvas do nothing in this view and say they work on the
   live page, so the editor's frame never navigates away.
3. **Getting-started checklist.** A pill with a progress ring in the toolbar shows four steps that
   tick themselves off from the page as it is: a banner picture (a hero or image with a picture, or
   the profile header showing a profile banner), a first product (a listed product and a product
   block on the page), colours (a theme other than the default, or a palette) and going live. Each
   open step has **Do it**: select or add the banner, list a product (new tab) or add a product
   grid, open the page settings at Surprise me, or show the page to visitors and point at Go live.
   Do it never publishes. "Hide this list" hides it per pubkey in this browser
   (`reckless:storefront-checklist-hidden:<pubkey>`; storage errors mean "not hidden").

## Consequences

- Authors can build a sensible page in a few clicks and check it as a buyer before going live.
- The checklist is derived, not stored: it cannot drift from the page.
- New presentational parts live in `ui/storefront/editor/` (pure props); the storage helper lives
  in `platform/web/storefront/checklistHidden.ts`.

## Non-goals

- No schema, event kind, relay or publish-flow change.
- No change to the ADR-0030 wizard or its templates.
- No server-side record of checklist progress.
