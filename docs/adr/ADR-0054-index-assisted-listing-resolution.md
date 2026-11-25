# ADR-0054: Index-Assisted Listing Resolution (Cold Product URLs and SSR)

## Status

Proposed — branch `feat/index-assisted-resolve`. Becomes Accepted when the cold-path and SSR
resolution shipped and were verified against the measured failures below.

## Date

2026-11-25

## Related

- ADR-0047 (clean product URLs): the URL carries `base32(sha256("<pubkey>:<d>"))[0..8]` and
  resolution is by code; this ADR adds a retrieval path that ADR-0047 assumed would not exist.
- ADR-0002 (NDK to applesauce): reads stay on the `sdk/core/nostr-io` seam
  (`platform/web/sdkNostrIo.ts`), never a new NDK dependency.
- ADR-0005 (no external services in tests): the service and the app are tested against a local
  fake relay / a stubbed service, never a real Meilisearch in CI.
- ADR-0048 (crawlable product pages): the SSR preview path this amends.
- The search service (`rabbithole`): Meilisearch indexes `listings`, `observations` (one document
  per coordinate × relay), `collections`, `profiles`, `scopes`; its API today serves `/search`,
  `/click`, `/health`.
- `platform/server/ogMeta.ts`, `platform/web/products/productUrlResolve.ts`,
  `platform/web/browse/rabbitholeClient.ts`,
  `rabbithole/src/index/client.ts`, `rabbithole/src/api/handler.ts`,
  `rabbithole/config/rabbithole.config.json`.

## Context

ADR-0047 resolved a short code to a listing without a server: a server-written
`pm:product-address` hint, the React Query cache, a `#t` category scan, and a newest-N broad scan,
all over the instance's five relays (`webRelayPolicy('query')`). That design had one unstated
assumption: the listing is reachable through a content scan over that set.

Measured on the live instance on 2026-11-25:

- `POST /search {"q":"test","limit":100}` returned 100 hits; the first result,
  `/products/free-stuff/test-g9mej2he`, is `30402:b5d34eed…:84512bd4-…`. Its indexed relays are
  `[wss://nostr-01.yakihonne.com]`; `relay.primal.net` also holds it. Three of the app's five relays
  do not: `relay.playday.it` for the address filter returned 0, the `#t = "free stuff"` scan
  returned 0 on every relay, and the newest-1000 scan on primal returned 500 events without it.
- Cold loads of that URL: three runs ended in "Product Not Found" at 13.8–14.8 s, one after
  **73.9 s** of "Loading product…", and six were still loading at a 60 s cap. The 74 s is
  `RESOLVE_RETRIES=3` × two 8 s scans + 9 s backoff.
- SSR wrote no `pm:product-address` for that URL (present on a resolvable one), so the client never
  ran the only query that primal answers: the exact-address `{authors, #d}` lookup.
- **5,943 of 11,000 indexed listings (54%) have no app relay at all.** Two sampled foreign-only
  listings (`relay.nostr.net`) were still "Loading product…" after 90 s; a direct address query to
  their captured relay returned the event in **0.68 s**. A Meili document lookup by `coordinate`
  takes **3–5 ms**.
- The index attributes `relays_seen` that are already stale: two of those "foreign-only" listings
  are also on `relay.primal.net`, which the index did not record.

The index therefore knows the one thing a hashed URL cannot recover — the coordinate — and the
service already fans out to observation relays for `/search`. Resolution simply never asks it.

## Decision

### D1. The index is an address book, not a dependency

The search service resolves a code or coordinate to its listing address and, when asked, to the
event. The app keeps every existing path: cache, server meta hint, category scan, broad scan. The
new path is consulted when those fail, and the page still resolves exactly as today when the
service is absent, down, or has not observed the listing. No deployment is required to run the
relay-only floor.

### D2. Resolution happens server-side, in the service

The app must never derive a relay from index data and dial it in a visitor's browser. The service
is the only component that reads `observations`/`relays_seen` and the only component that opens a
socket to a relay named there. This keeps visitor egress on the instance's own relays, keeps the
wide read on the machine that already performs it, and lets SSR and crawlers use the same path.

### D3. `product_code` is derived at index time and filterable

`sanitiseForIndex` (`rabbithole/src/index/client.ts`) writes `product_code` =
`base32(sha256("<pubkey>:<d_tag>"))[0..8]`, the same algorithm as
`sdk/commerce/products/productUrls.ts` (`productCode`). It is added to `filterable_attributes` in
`config/rabbithole.config.json`, so code → coordinate is one filtered lookup (3–5 ms) instead of a
scan. Codes longer than 8 characters (ADR-0047 allows longer links) are matched by filtering on
their first 8 characters and verifying the full code in the service.

The algorithm is duplicated across two repositories. A pinned fixture — `(pubkey, d) → code` for
several pairs, including a `d` containing `:` and one containing `/` — is asserted on both sides,
so a divergence fails a test rather than producing a dead link.

### D4. Endpoint contract

`POST /resolve`, no request auth — `/search` has none either, and the endpoint cannot act as a
relay proxy because only indexed coordinates are dialled. Body `{ code }` or `{ coordinate }`
plus the URL's `category`/`title` hints when resolving a code. Response:

```json
{
  "status": "found" | "absent" | "unknown" | "not_indexed",
  "coordinate": "30402:<pubkey>:<d>",
  "event": { "kind": 30402, "...": "..." },
  "source": "wss://relay.nostr.net",
  "relaysQueried": ["..."], "relaysAnswered": ["..."],
  "relaysFailed": [{ "relay": "...", "reason": "..." }],
  "elapsedMs": 123,
  "candidates": ["30402:..."]
}
```

- `code` path: Meili filter `product_code = <first 8 chars>`; zero matches → `not_indexed`
  without touching a relay. More than one match → the ADR-0047 tie-break (category/title slug,
  then lowest address) picks the candidate; the response carries the other coordinates in
  `candidates`.
- `coordinate` path: the coordinate must be one the index knows. An unknown coordinate returns
  `not_indexed` without dialling anything, so the endpoint cannot be used as a generic relay proxy.
  **`not_indexed` is not `absent`**: the index is incomplete (54% of indexed listings are absent
  from the app's relays, and 2 of 2 sampled "foreign-only" listings were also on a relay the index
  had not recorded), so an index miss is a reason to fall back to the scans, never a "not found".
- Relay selection: the coordinate's observation relays, newest `observed_at` first, with relays the
  harvest health file reports failing treated as absent; the instance's seed relays are the final
  fallback. Relays are queried in parallel under a short per-relay deadline (~3 s) and an overall
  deadline (~6 s).
- Filter is author-bound: `{ kinds: [30402], authors: [pubkey], "#d": [d], limit: 1 }`. A `#d`-only
  query can return another seller's event for the same `d`.
- The newest revision by `created_at` wins when several relays answer.
- `found` requires `verifyEvent(event)` (nostr-tools), `kind === 30402`, and `pubkey`/`d` matching
  the resolved coordinate. An event that fails verification is not returned as `found`.
- Relay URLs taken from index data are validated (scheme `wss://`/`ws://`, no loopback, no private
  ranges, TLS on `wss`); a hostile listing cannot make the service dial an arbitrary host.
- Results are memoised briefly per coordinate (60 s) to absorb repeated cold loads.

### D5. Four verdicts, never two

`absent` means every relay that could be asked answered and none held the listing. `unknown` means
some relay failed or the deadline tripped and nothing was produced. `not_indexed` means the index
has never seen the address — a reason to run the scans, not a verdict about the relays at all.
`unknown` must never render as "Product Not Found": the UI distinguishes "not found" from "the
relays holding this listing did not answer". The same predicate names the relays it tried.

### D6. SSR asks the service; the client asks the service; the scans stay

- `platform/server/ogMeta.ts` calls `/resolve` for code/legacy URLs instead of (or before) its
  relay scans, writes `og:`/canonical tags from the resolved event, and writes
  `pm:product-address`. Server-side this is the same egress the preview path already performs when
  it asks the instance's public relays; the relay here comes from the index, so the validation in
  D4 applies.
- The resolved event is inlined where the SSR payload allows it, so the first paint does not depend
  on a second round trip; the meta hint remains the guaranteed minimum.
- `resolveProductByCode` (`platform/web/products/productUrlResolve.ts`) gains one step between the
  cache walk and the `#t` scan: `POST /resolve { code, category, title }`, seed
  `productKeys.details(event.id)`, return. The local scans remain as the offline path, and the
  retry budget of the scan path stays as-is because it is now the fallback, not the primary.

### D7. Scope: products first, then collections and sellers

Kind 30402 is the first slice because it is the reported failure. Collections (kind 30405) and
sellers (kind 0) are harvested and indexed **today** — the runner collects both kinds
(`src/harvest/runner.ts` scope-kinds branch, `deriveCollectionSet`, `deriveProfiles`; 136 collection
documents and 29,857 seller documents in the live index) — but the harvest drops which relay served
each one, so neither has a `relays_seen` field and `observations` holds only 30402 documents (0
collection observations verified). That is the whole gap.

### D8. Scope coverage is the same work, extended by kind

The harvest keeps the relay it already has in hand when it sees the event:

- `src/harvest/runner.ts`: the scope-kinds branch pushes `{ ev, relay }` instead of `ev`; derive an
  observation for each with the same shape as a listing (`observed_at`, `deleted_here`,
  `revision_count`). A kind-0 observation's coordinate is the replaceable address `0:<pubkey>:`;
  a collection's is `30405:<pubkey>:<d>`.
- `sanitiseCollectionForIndex` / the seller document path gain `relays_seen` (the union of relays
  that served the newest replacement), and both become filterable in
  `config/rabbithole.config.json` as `relays_seen` already is for listings.
- `POST /resolve` gains `{ collection }` (coordinate, or `d` + `pubkey`) and `{ profile }`
  (`pubkey`), resolved the same way: index lookup → observation relays → exact-address fetch
  (`{kinds:[30405], authors:[pubkey], "#d":[d]}` / `{kinds:[0], authors:[pubkey], limit:1}`) →
  verify → return. Same verdicts, same validation.
- The app reuses the same step on the collection page
  (`platform/web/routes/collection.$collectionId.tsx` → `fetchCollectionById`) and the seller page.

### D9. The collection URL has no author — decision for the collection phase

`/collection/<d>` carries only the seller-chosen `d`, and the ambiguity is real in the live index,
not theoretical: three collections share the `d` tag `Kids Menu`, two share `featured_products`,
`Tortas | Sandwiches`, `Tamales` and `Tacos`. The index cannot make a bare `d` unambiguous.

Decision for the collection phase: keep `/collection/<d>`. Resolve it through the index and return
`ambiguous: true` with the candidate coordinates when more than one seller holds that `d`; the app
then falls back to today's relay query rather than guessing, so the change is strictly
non-regressive. The durable fix stays available — ADR-0047's code pattern
(`base32(sha256("<pubkey>:<d>"))[0..8]`) applied to 30405, with `/collection/<slug>-<code>` and the
old link redirecting — but it is a URL change with every collection link to migrate, and it is not
required to ship relay-assisted collection resolution.

## Consequences

- A cold product URL that the index has seen resolves in roughly 5 ms + 0.7 s instead of 14–90 s
  or never. The 54% of indexed listings with no app relay become reachable for the first time.
- SSR previews exist for listings the instance's relays never see, which is what ADR-0048 promised
  but ADR-0047 could not deliver.
- Index staleness is handled as candidate data, not truth: hints narrow the search, the address
  query and signature verification decide. A listing whose every observed relay is gone stays
  `unknown`.
- The service becomes a boot-path accelerator, not a boot dependency; Meili downtime costs speed
  and reach, never correctness.
- New coupling: the code algorithm exists twice. Pinned by the shared fixture; a change to
  `productUrls.ts` must update the service test in the same PR.
- The service now makes outbound requests to relays named by untrusted relay data; D4's validation
  and the "coordinate must be indexed" rule bound it.

## Alternatives

- **Return hints and let the app dial them.** Smallest server change, but moves egress to every
  visitor, widens the app's relay posture, and fails when the hint relay is dead. Rejected.
- **Widen the app relay set or raise scan limits.** Moves the wrong layer: the search service exists
  so the app stays on five relays, and newest-N windows cannot find arbitrary old listings.
- **Put the coordinate in the URL.** Changes the public link contract and does not help typed,
  shared or crawled URLs.
- **Bigger SSR scans.** The measured 7.6 s primal address query already sits at the 8 s scan
  deadline; more scanning is the slow path with extra load.
- **A required central index.** Rejected in D1: the relay-only path remains.

## Tests

- Service: code → coordinate against the pinned fixture (including `:` and `/` in `d`), zero-match
  `absent`, multi-match tie-break, author binding, `unknown` when a relay times out, verification
  rejection, and refusal of a non-indexed coordinate.
- App: `resolveProductByCode` consults the service between cache and scans; a stubbed `found` seeds
  `productKeys`; `absent`/`unknown` map to different UI copy; the scan fallback still runs when the
  service fails; `search-relay-io-seam.test.ts` and the NDK direction guard stay green.
- SSR: the meta tag and OG tags are written from a stubbed service answer; a service failure still
  serves the plain shell.
- Verification on a local instance: the three URLs measured above
  (`…/free-stuff/test-g9mej2he`, the two `ropa-de-*` listings) render; the click path does not
  regress.
- Scope coverage (D8): the harvest emits observations for kind 0 and 30405 from a fake relay feed;
  both derived documents carry `relays_seen`; `/resolve` returns `found`/`absent`/`unknown` for a
  collection coordinate and a profile; a collection `d` that exists under two authors is reported as
  ambiguous, not guessed.
## Implementation status (2026-11-25)

Products (P1–P3) and scope coverage (P4) landed on `feat/index-assisted-resolve` (app) and
`feat/index-resolve` (service), local only, not pushed.

Deployed 2026-11-25 to the e2e instance (`market-e2e.service`, port 3460) serving
`https://market-e2e.playday.it`: the branch was fast-forwarded into the live tree and the service
restarted; the separate port-3462 instance was stopped. Measurements below were taken on the branch
instance against the live service; on the deployed instance the failing URL first-paints in 969 ms
and the other three targets in 0.56–3.0 s.

| surface | before | after |
|---|---|---|
| `/products/free-stuff/test-g9mej2he` | 13.8–14.8 s "Product Not Found", or never | **427 ms** first paint |
| `/collection/5cYdzEQvPU` (bare `d`, ambiguous-capable) | ~2.1 s relay scan | 2.2 s before the service step; the index answers `ambiguous` for duplicate `d` in 80 ms |
| collection coordinate (cold, no observations yet) | n/a | `found` in 3.7 s from the seed fallback |
| code `g9mej2he` | n/a | `found` in 8 ms (memoised after the coordinate call) |
| unknown coordinate / pubkey | n/a | `not_indexed` in 4–10 ms, zero relays dialled |

Service gates: 439 tests pass, 0 fail; `bunx tsc --noEmit` clean. App gates: 66 targeted tests pass;
repo tsc baseline 116 unchanged; NDK direction guard 3/1 unchanged.

### Incident during the product_code backfill (read this before touching writes)

The first version of the patch script wrote documents with `POST /indexes/{uid}/documents`, which
**replaces** a document. That replaced 233 listing documents with `{id, product_code}`. Meilisearch
1.56.1 semantics, verified against a scratch index: `POST` replaces, `PUT` merges. The client now
has exactly one document write (`upsertDocuments`, PUT = partial) plus `patchDocuments` (also PUT);
never add a POST document write.

The 233 wiped listings were unrecoverable: their events are absent from every observed relay (by id
and by address) and from the Nov-9 dataset, so the stripped rows were deleted rather than left as
invisible entries (11,001 → 10,769 documents). A separate recovery attempt rewrote 9,217 documents
from the Nov-9 snapshot before it was stopped; those documents carry stale titles/prices and no
label path until a harvest pass re-observes them. Harvest passes run every 15 minutes and rewrite
what they see from live relays, which is the self-healing path. No Meili dump existed before the
first write; a snapshot before bulk index surgery is now a precondition, not a nicety.
