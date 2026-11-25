# ADR-0053: User Lists (Products and Auctions), Public and Private

## Status

Proposed — branch `d7s2/user-lists-sdk` (Lane A). Becomes Accepted when the lists feature set merges.

## Date

2026-11-25

## Related

- NIP-51 (lists; bookmark set, kind 30003): public items in `tags`, private items in `.content`
  as a NIP-44 ciphertext to the author's own pubkey.
- ADR-0050 (the 1440 auction kind series): why a lot's coordinate is `1440:<seller>:<d>` and why a
  **regular** kind needs explicit resolution. This ADR leans on it for the auction item kind.
- ADR-0049 (three experiences behind one navigation): the management view is one shared surface.
- `docs/adr/ADR-0050-auction-kind-series-and-allow-list.md`, `notes/PLAN-user-lists.md` §3.
- Precedent: `sdk/commerce/payments/nwcWalletList.ts` (NIP-78 list, content NIP-44 to self with an
  `l` label), `sdk/core/curation/curationLists.ts` (30003 with `d=featured_collections` is the app's
  own curation list; a user list is a _different_ 30003 under a different marker).

## Context

Users need to keep lists of products and auction lots — some public, some private. Collections
(kind 30405) already exist, but a collection is a **seller-owned storefront grouping** (mandatory
`title`, shipping and location semantics); it is not "items I saved". The requested surfaces are a
product/auction detail action ("Add to list"), a "My Lists" surface in the profile menu, the same
surface in the seller and admin dashboards, and a CMS product row that can be sourced from a list.

Relay data is untrusted, so every kind the app renders needs a parser that is the single definition
of a valid item; the parser here is the admission gate for list items and list events.

## Decision

### 1. Kind 30003, one kind for both classes (D1)

A list is a NIP-51 **bookmark set**, kind `30003` — addressable, so the `d` discriminates lists and
each write supersedes the previous version. No new app kind. The app already emits 30003 for
`d=featured_collections`, which is app curation, not a user list; the marker below separates them.

```jsonc
// PUBLIC list
{
	"kind": 30003,
	"tags": [
		["d", "<random id>"],
		["l", "market_list"],
		["title", "<name>"],
		["description", "…"],
		["image", "…"],
		["a", "30402:<seller>:<d>"],
		["a", "1440:<seller>:<d>"],
	],
	"content": "",
}
```

### 2. Random `d` for both classes (D2)

The `d` is a **randomly generated string** (v1: `crypto.randomUUID()`), never a title, slug or
prefix derived from the contents, for public and private lists alike. It reveals nothing. The cost,
stated: another NIP-51 client shows a private set untitled, and a client that edits the public tag
set of a private set could strand our encrypted payload.

### 3. The marker is both the read filter and the visibility discriminator (D9)

Because the `d` is random and uninformative, the app recognises its own lists by an `l` marker:

- public: `["l", "market_list"]`
- private: `["l", "market_list_private"]`

Reads filter on `#l`; the value also says whether the list is public or private, so a consumer that
must not decrypt anything (e.g. the CMS list picker, which offers the author's own **public** lists
only) can filter on the public marker alone. The leak is bounded: "a Plebeian Market list exists
here", plus "and it is private" for the private form — never the contents.

### 4. Private payload: NIP-44 to self (D2)

A private list publishes ONLY `d` and the private marker publicly:

```jsonc
{
	"kind": 30003,
	"tags": [
		["d", "<random id>"],
		["l", "market_list_private"],
	],
	"content": "<nip44-to-self(JSON([[\"title\",\"…\"],[\"description\",\"…\"],[\"a\",\"30402:…\"],[\"a\",\"1440:…\"]]))>",
}
```

The payload is a JSON array of tag arrays — exactly the shape a public list carries in `tags`
(`title`, `description`, `image`, `a`) — NIP-44-encrypted to the author's own pubkey. The `d` stays
public because addressability needs it. The codec (`encodePrivatePayload` / `decodePrivatePayload`)
holds no cryptography; the workflow takes an `encryptToSelf` capability and the host supplies it
from the active signer's NIP-44 pair.

### 5. Item kinds: 30402 and 1440 (D3)

A v1 list may contain:

- `30402:<seller>:<d>` — a NIP-99 product listing.
- `1440:<seller>:<d>` — an arena auction lot.

The auction item kind is read from the arena series (`ARENA_AUCTION_CREATE_KIND` in
`sdk/commerce/auctions/constants.ts`), never written as a literal, and matches
`CURATION_LISTS.featuredAuctions`. Collections (30405) are out of scope for v1; the tag shape is
identical, so they can be added without a payload change.

**R5 — the `1440` `a` value names a regular kind.** `1440` is a NIP-01 **regular** kind
(`1000 <= n < 10000`), so a `30003` `a` tag naming it is not an addressable reference under a strict
reading of NIP-01 — a relay does not replace same-coordinate versions, and `a` alone does not
resolve to one event. The app already does this deliberately for lots (ADR-0050, `featuredAuctions`):
the coordinate `1440:<seller>:<d>` is our own convention, and the lot is resolved by its **author
plus `#d`**, taking the **first** event for `(seller, d)` as the root. The admission gate therefore
validates a `1440:<hex>:<d>` _shape_ rather than an addressable-kind allow-list.

### 6. Admission rules (AGENTS "Event Validation Before Surfacing")

`sdk/commerce/lists/listAdmission.ts` is the single definition of a valid list; a surface applies it
before rendering a list or resolving one of its items, and each rejection names the failing
constraint:

- **List event**: `kind === 30003`; an `l` marker in {`market_list`, `market_list_private`};
  a `d` present and of plausible length (v1: 8–128 chars). Anything else is rejected as
  `not-a-list` / `unknown-marker` / `invalid-id`. This is what excludes a foreign 30003 bookmark set
  (**R4**): it carries neither marker.
- **Item**: `30402:<hex-pubkey>:<d>` or `1440:<hex-pubkey>:<d>` exactly — 3 parts, a known item kind,
  a 64-hex author, a non-empty `d`. Rejections name `unknown-item-kind` / `malformed-coordinate` /
  `invalid-author` / `missing-d`.
- **A zero-item list is valid.**
- A malformed item is **reported, not fatal** (**R9**): the list still surfaces, and the rejected
  coordinate is carried with its reason so a surface shows a notice instead of a broken card.

### 7. Read and publish (the shipped interface)

- Read: `buildListsFilter(pubkey, visibility?)` →
  `{kinds:[30003], authors:[pubkey], '#l':[marker(s)]}`; `buildListFilterByCoordinate(pubkey, d)` adds
  `'#d'`. `readListsWorkflow` / `readListWorkflow` merge through the event store (NIP-09 aware) and
  keep the newest version per `d`.
- Publish: `publishListWorkflow(context, input, listId?)` builds, signs and publishes;
  `deleteListWorkflow` emits a NIP-09 request naming `a = 30003:<author>:<d>`.
- **R2 (replaceable-list race)**: the host reads the freshest version before an update and refuses to
  clobber a newer one (`detectListConflict`), surfacing a reload-and-retry notice rather than a
  silent last-write-wins.
- **R3 (no NIP-44 signer)**: the host probes `supportsNip44('encrypt')` before a private publish.
  Public lists are unaffected; private creation fails with an explicit, user-facing message. The
  workflow itself refuses a private list with no `encryptToSelf`.

## Consequences

### What this changes

- A new SDK module `sdk/commerce/lists` defines the event shape, the private codec, the read/publish
  workflows, membership ops and the admission gate — plus `SPEC.md` §"User Lists".
- The app now emits and reads per-user 30003 events, distinguished from curation by the marker.
- `/lists` is a one-segment app path, so it is added to `sdk/config/routeNames.ts`
  (`COMPILED_IN_NAMES` and `RESERVED_NAMES`). Without the first entry the Bun server answers 404 for
  a hard load of `/lists` (only one-segment paths are gated there; the seller's
  `/dashboard/catalog/lists` and the admin's `/admin/lists` are prefix-served). Without the second,
  an operator could bind `/lists` as a page address.
- The detail-page "Add to list" control is a **dropdown menu**: it lists the user's own lists and one
  click adds the item and publishes (no confirm step), with a "New list…" item opening the editor.
  An earlier draft used a right-hand drawer with a radio and a confirm button; one click is fewer
  steps for a bookmark action and keeps the detail page's action row compact. A list that already
  holds the item, and a private list this signer cannot decrypt, are shown disabled with the reason.
- The publish half of lists runs on the protected relay seam, not NDK: `platform/web/lists/listPublish.ts`
  calls `createWebNostrIo().publish` (`sdk/core/nostr-io`, applesauce) and fails closed on a zero-ack
  outcome, naming each relay. This is the repo rule for new relay I/O (AGENTS, ADR-0002 R3), and it
  closes two failure modes: a create issued while the shared pool has not dialled yet is retried once
  after a connect, and the seam performs no local write-through, so a failed publish cannot leave a
  list that only the publishing browser sees.

### What this does not change

- Collections (30405) keep their meaning, their `title` requirement and their shipping semantics.
  "Collections" and "Lists" stay distinct labels.
- The app's own curation lists (`featured_*`) are untouched.
- No new event kind is introduced; the default relay behaviour is unchanged.

### Known gaps / out of scope for v1

- Public list browse/detail pages for other users (management + CMS sourcing only).
- List items of kind 30405; an auction-row CMS block; per-list collaborators; list image UI;
  migrating the `featured_*` curation lists onto this module.

## Open items

1. Whether the `d` length bounds (8–128) should loosen once other clients' list ids are observed.
2. Whether a private list that a NIP-51 client edited (stranding our payload) should surface a repair
   affordance or just stay `contentReadable: false`.

## Alternatives considered

- **A fresh app-assigned 30000-range kind.** Rejected: loses NIP-51 interop and buys nothing.
- **Reuse the 30405 collection event.** Rejected: 30405 is a seller grouping with a mandatory `title`
  and shipping/location semantics, not a saved-items set.
- **A namespaced `d` (`market-list-<id>`).** Rejected by the operator (D2): a random `d` leaks
  nothing; the marker, not the `d`, carries recognition.
- **Public `title` on private lists (NIP-51 canonical).** Rejected (D2): a list marked private must
  not leak its name.
- **Keep the auction item kind at 30408.** Rejected: that family is retired (ADR-0051); a lot is
  `1440:<seller>:<d>`.
