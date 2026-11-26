# ADR-0058: Seller Pages at the Ingest

## Status

Accepted — approved by the owner on 2026-11-26 ("fix the seller publishing then merge it").

## Date

2026-11-26

## Related

- ADR-0006 (CMS and Nostr-native page building): the page is the author's and stays reachable by
  pubkey whether or not an instance stores it.
- ADR-019 (unified storefront identity and page builder).
- Commit 2fddcc93: publishing a page also posts it to `/api/app-events`, and an ingest refusal
  fails the publish.

## Context

Since 2fddcc93 the editor posts every published page to this instance's ingest after the relays
accept it, and treats any refusal as a failed publish. The ingest only accepts pages from the app
key, an admin or an editor (`no-acl` otherwise). So an ordinary seller who presses Go live sees
"This page was not published … this instance only stores pages written by its app key, an admin or
an editor", even though the relays took the page and their shop is live. The go-live celebration
(ADR-0056) never shows for them, and the setup-wizard end-to-end test fails.

The local page store is read only by bound paths: paths in the routing table, which only app, admin
and editor keys can write. A seller's own shop is served at `/profile/<pubkey>` and their custom
URL, and both read the page from relays. Nothing on this instance reads an unbound seller page
from the store.

## Decision

1. **The ingest also accepts a page that a path here serves.** An author with no level may store a
   kind 30024 page when the live routing table has a page binding to exactly `(author, d)`, or a
   series binding owned by `author` whose series the page declares with a `t` tag. Every other
   check (signature, kind, freshness, size, parse, render) is unchanged. Route intents (kind 30025)
   stay app, admin and editor only.
2. **`no-acl` on a page is not a failed publish.** The browser treats a `403 no-acl` from the
   ingest as "no path here serves this page" and reports the publish as done from the relay copy
   (`storedHere: false`). Any other refusal, or a dead ingest, still fails the publish as before.

## Consequences

- Ordinary sellers can go live, and see the celebration, without being made editors.
- No unbound author can write to this instance's disk: the store grows only for pages an admin has
  chosen to serve.
- If an admin binds a path to a seller's page, the seller's next publish stores it; until then the
  path answers `binding-target-missing`, as any bound page that was never stored does.

## Non-goals

- No change to who can write route intents or to the routing table.
- No new event kind, relay or egress.
