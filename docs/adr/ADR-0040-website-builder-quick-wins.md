# ADR-0040: Website Builder Quick Wins

## Status

Accepted

## Date

2026-11-21

## Related

- ADR-0030 (page editor flow): the three-step wizard and the Public/Private switch
- ADR-019 (unified storefront identity and page builder)
- ADR-0028, ADR-0029: the Magazine and Zine home pages
- `platform/web/routes/_dashboard-layout.tsx`, `ui/storefront/StorefrontSignInPrompt.tsx`
- `platform/web/storefront/StorefrontBuilder.tsx`, `StorefrontSetupWizard.tsx`, `storefrontCms.tsx`
- `platform/web/storefront/fields/ThemePickerField.tsx`, `fields/ImageUrlField.tsx`
- `ui/storefront/blocks/ProductGridBlock.tsx`, `ui/storefront/StorefrontContext.tsx`
- `sdk/config/storefront/storefrontThemes.ts`

## Context

We walked through the builder as a new seller on reckless.plebeian.app. The
flow works, but a few things get in the way:

- A signed-out visitor at `/dashboard/account/profile-page` sees the generic
  "Please log in to view" prompt. It gives no reason to sign in.
- The desktop header says "Dashboard" over the website editor.
- In the wizard, the step list and the Continue button scroll out of view
  behind 32 colours.
- The picker has 32 colourways, many of them near-duplicates, in a list taller than the screen. Two have the same name ("Sats orange"), and long names get cut off.
- The slider tracks are almost invisible, and the current value looks like a
  third end label.
- Hero and Image blocks only take a pasted URL, while the rest of the app
  uploads to the instance's Blossom server.
- The block drawer opens with the Magazine and Zine groups. Those are home-page
  blocks, and they push Identity and Products down.
- A page from the wizard starts Private, so a seller's first Publish makes
  nothing visible.
- An empty product grid in the editor says "Nothing listed here yet." and
  doesn't say what to do next.

## Decision

1. **Sign-in screen.** On editor workspace routes (`isEditorWorkspaceRoute`),
   signed-out visitors see `StorefrontSignInPrompt`. It shows "Make your own
   page", the three wizard steps and one "Sign in to start" button. The button
   opens the existing login dialog, which already offers to create a new key.
   Other dashboard routes keep the generic prompt.
2. **Header.** On workspace routes the desktop header reads
   "Dashboard / Storefront" (the route's `useDashboardTitle`).
3. **Wizard.** The step list sticks to the top and Back/Continue stick to the
   bottom. The three steps from ADR-0030 don't change.
4. **Fewer colourways, shown as a grid.** The picker drops from 32 colourways
   to 21. The 11 we hide each sit very close to one we keep, going by an
   OKLab distance over background, primary and secondary colours:

   | Hidden                  | Use instead             |
   | ----------------------- | ----------------------- |
   | Plebeian / Plebeian     | Default                 |
   | Arena / Sats Orange     | Vault / Orange pill     |
   | Chambers / Inns navy    | Salon / Ink blue        |
   | Forest                  | Hedgerow / Sage & cream |
   | Chambers / Oxblood      | Hedgerow / Beetroot     |
   | Salon / Charcoal room   | Chambers / Robing room  |
   | Arena / Lime            | Plebeian / Neon         |
   | Plebeian / Night market | Arena / Arena           |
   | Live Wire / Live (red)  | Plebeian / Brutalist    |
   | Salon / Plaster pink    | Chambers / Parchment    |
   | Hedgerow / Night loam   | Chambers / Robing room  |

   The list is `HIDDEN_STOREFRONT_COLOURWAYS`. Hidden colourways stay
   defined and the schema still accepts their keys, so published pages render
   as before. If a page already uses a hidden colourway, the picker still
   shows it. Arena / Arena isn't hidden: the live home pages use it, and a
   test pins it. The picker is now a three-column grid of painted tiles with
   a Light / Dark filter, so all 21 fit above the fold. "Earth (green/yellow)"
   is now "Earth", and labels wrap instead of being truncated.

5. **Sliders.** The track uses `bg-foreground/20`, and the current band word
   sits in a chip. The studio's band words stay.
6. **Images.** Hero `imageUrl` and Image `url` use `ImageUploader` in compact
   mode. You can drop a file (it goes to Blossom) or paste a link. The block
   still stores a plain URL, so the schema doesn't change.
7. **Block drawer.** The groups are now ordered Identity, Products, Content,
   Auctions, Browse, Layout, then Magazine and Zine.
   > **Amended.** This item originally read: `storefrontCmsConfigFor({ isHomePage })`
   > hides Magazine and Zine on pages other than the home page, with their
   > components still registered so existing blocks render and edit. That
   > restriction is **withdrawn**. Nothing outside the drawer ever enforced it —
   > the schema accepts these blocks on any page and `StorefrontBlockView`
   > renders them on any page — so its only effect was to hide capability from
   > the author. Worse, it keyed off `dTag === 'home'`, so it also hid the home
   > page's own furniture from the home page's own editor, the one page that
   > needs it. `storefrontCmsConfigFor` now returns the full registry for every
   > page, and the drawer shows all eight groups everywhere. The original
   > complaint that motivated the rule — Magazine and Zine pushed Identity and
   > Products down the drawer — is real and remains open; the fix for it is
   > drawer information architecture, not hiding blocks.
8. **Public by default (changes ADR-0030 behaviour).** A page that has never
   been published starts Public, whether it's the home page or not. A page
   that was published keeps its saved `enabled` value. Private is still one
   switch away. Nothing is written until the author presses Publish, so this
   changes what that first Publish does, not when it happens.
9. **Empty product grid.** In the editor, an empty grid says "Your products
   will appear here" and points to the block's settings. The Product grid
   settings now include an "Add a product (opens a new tab)" link to
   `/dashboard/products/products/new`. The link is in the sidebar because
   Puck's overlay takes every click on the canvas to select the block. The
   host can also pass `addProductHref` on `StorefrontContextValue` for
   canvases that allow clicks. Published pages still show the author's empty
   message.

## Consequences

- Sellers who want a page to stay hidden while they work on it now have to
  switch it to Private before publishing. The switch sits next to Publish.
- The e2e specs that clicked the switch to opt a new page in no longer need to.
- `ui/` stays props-only. The sign-in prompt and the product link come in as
  props or context.

## Amendment: your own profile with no metadata (21 Nov 2026)

The account menu's Profile item opens `/profile/<your pubkey>`. A new key has
no kind-0 metadata yet, so that page used to show "Profile not found" with no
way forward. When the viewer is the profile's own key, it now says "Set up
your profile" and has a button to `/dashboard/account/profile`. Other people
still see "Profile not found" for a key with no metadata.
