# ADR-0055: Page Editor in Plain Words (Picture Cards, One Status, Plain Settings, Hints)

## Status

Proposed — branch `feat/editor-clear`. Becomes Accepted when merged and checked on the live
instance.

## Date

2026-11-26

## Related

- ADR-0019 (unified storefront identity and page builder): the Puck editor this changes.
- ADR-0030 (storefront setup wizard): unchanged; the wizard still runs first for a new page.
- ADR-0040 (new pages start shown to visitors): unchanged; the default now reads "Draft — not
  live yet" until the first publish.
- ADR-0028 (magazine home page): the `*word*` accent syntax the "Colour one word" control writes.

## Context

The page editor spoke the builder's language rather than the seller's. Blocks were a list of bare
names in groups named after how they were built. The header had a Public/Private switch beside a
Publish button, so the author had to combine two controls to work out whether visitors could see
the page and whether the latest edits were part of it. The success toast listed relays. Settings
asked for a height in pixels, Markdown, a raw link, a Show/Hide radio pair and asterisks around a
word to colour it. Nothing said what a block was for.

## Decision

The editor's own chrome changes. The page document, its schema, its event kind and how it is
published do not.

1. **Picture cards and purpose-named groups.** Each block in the sidebar is a card with a small
   drawing of its layout, its name and one line on what it is for. Groups are named after what
   the seller wants to do: Say hello, Show products, Tell your story, Help people browse, Run an
   auction, Space things out. Every block sits in exactly one group (unit-tested against the
   schema).
2. **One status, one button.** The Public/Private switch moves into Page settings as "Show to
   visitors". The header shows one status pill and one button named after what it will do:

   | Visibility | Published copy             | Edits | Status                      | Button                |
   | ---------- | -------------------------- | ----- | --------------------------- | --------------------- |
   | shown      | none, or hidden            | any   | Draft — not live yet        | Go live               |
   | shown      | live                       | yes   | Live · changes not live yet | Update shop / page    |
   | shown      | live                       | no    | Live                        | Up to date (disabled) |
   | hidden     | live                       | any   | Live · hiding on next save  | Hide shop / page      |
   | hidden     | hidden                     | no    | Hidden from visitors        | Saved (disabled)      |
   | hidden     | none, or hidden with edits | yes   | Hidden from visitors        | Save hidden           |

   The button never changes visibility by itself; it publishes what the switch says. Toasts say
   what visitors now see ("Your shop is live", "Your shop is hidden from visitors") and no longer
   name relays. Errors still give full detail.

3. **Plain words in settings.** The fields write the same values the schema already accepts:
   - Hero height: Small / Medium / Tall / Very tall chips (240 / 360 / 560 / 800 px); an existing
     custom value shows as "Custom" and is kept until a chip is chosen.
   - Text: a formatting bar (heading, bold, italic, list, link) over the same Markdown text.
   - Links: "Takes people to…" — All products, A category, One of your pages, Somewhere else,
     Nowhere — producing `/products`, `/?q=word`, an in-app path or an `https://` address.
   - Show/Hide radio pairs become switches.
   - Accent titles: "Colour one word" picks a word and writes `*word*`.
4. **"What's this?" hints.** Each card has a "?" with two sentences on what the block shows a
   buyer and where its content comes from. A selected block's toolbar has the same hint, and its
   settings open with the block's name and summary.

The copy lives in `ui/storefront/editor/` as pure data and props, so the cards, hints and tests
read one source.

## Consequences

- Authors see a single answer to "can people see this, and is it up to date?".
- Documents published before and after this change are identical in shape; nothing migrates.
- Two controls an author knew have moved: the visibility switch (now in Page settings) and the
  Publish button (now named per state). The e2e specs pin the new names.
- The sidebar is wider (300 px) to fit a card's name and one line.
- New blocks must add a guide entry and a group; the unit test fails otherwise.
