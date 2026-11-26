# ADR-0056: Page Editor, Playful Touches (Go-Live Celebration, Empty Shelves, Surprise Me, Sliders You Can See)

## Status

Proposed — branch `feat/editor-playful`. Becomes Accepted when merged and checked on the live
instance.

## Date

2026-11-26

## Related

- ADR-0055 (page editor in plain words): the status pill and the toasts this builds on.
- ADR-0040 (curated colourways): Surprise me only picks offered colourways.
- ADR-0030 (storefront setup wizard): unchanged.

## Context

The editor now says clearly what each thing does (ADR-0055), but nothing in it rewards the author.
Going live for the first time ends with the same toast as any other save. A product grid with no
products shows nothing useful in the editor. Choosing colours means reading 21 tiles, and the six
"Make it yours" sliders show a word but not what the word does.

## Decision

1. **First go-live celebration.** When a seller's storefront goes from not live to live and this
   browser has not celebrated that seller before, a dialog replaces the toast: short confetti
   (skipped under `prefers-reduced-motion`), "Your shop is live", the shop's link, and three
   actions: **Share on Nostr**, **Copy link**, **Keep editing**. Share opens an editable note and
   posts nothing until the seller presses **Post**. The note is the existing kind-1 share note
   (`publishShareProductNote`) with an `a` tag for the page (`30024:<pubkey>:storefront-page`), an
   `r` tag for the link and `t=plebeian`, signed by the seller and sent through the existing share
   path. "Celebrated" is a `localStorage` flag per pubkey, so it shows once per browser and never on
   later updates. Other pages (home, custom pages) keep the toast.
2. **Friendly empty shelves.** In the editor only, a product grid with nothing to show draws three
   sketched cards, "Your shelves are ready", one line, and the existing "Add your first product"
   link. Visitors still see the block's own empty message.
3. **Surprise me for colours.** A button above the colour tiles picks a different offered colourway
   at random and nudges the layout's tune with the existing `surpriseTune`. A toast names the
   result ("Trying Sunset. Not feeling it? Press again."). It writes the same `theme`, `palette`
   and `tune` values the tiles and sliders write.
4. **Sliders you can see.** Each "Make it yours" slider gets a small square that shows its effect
   live (corners round, shadow lifts, glass fades, spacing shrinks, texture appears, hand-made
   tilts). The value word stays.

No schema change, no new event kind, no new relay or network destination. The share note is
opt-in and goes through the same signer and publish path as sharing a product.

## Consequences

- A seller who clears site data, or uses another browser, may see the celebration again. That is
  acceptable; nothing is posted without pressing Post.
- The celebration depends on the publish succeeding. On instances where page ingest rejects
  ordinary sellers (the existing `no-acl` check in `platform/server/http/appEvents.ts`), it only
  shows for app, admin and editor keys until that is decided separately.
