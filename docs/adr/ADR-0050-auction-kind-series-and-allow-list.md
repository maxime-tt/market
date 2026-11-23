# ADR-0050: The 1440 Auction Kind Series and the Editable-Field Allow-List

## Status

Accepted

## Date

2026-11-12

## Related

- `sdk/commerce/auctions/constants.ts`: today's kind source, and where the new map replaces it
- `platform/web/auctions/protocol/client.ts`: the app's kind map
- `AUCTIONS.md` on `upstream/auctions`: the Plebeian/market auctions fork, the source of the allow-list mechanism
- ADR-0051 (retiring the bidder-held path): the rewrite that lands on these kinds
- ADR-0052 (home composition): where auctions enter the app's composition layer

## Context

The app's auctions use kind `30408` for the create event, with bids on `1023`,
settlement on `1024`, a path release on `1025`, a fallback offer on `1026`, and
the validator verdict family on `30440`/`30441`/`30442`. Those kinds came from an
implementation whose mechanism is being retired (ADR-0051).

Two questions had to be settled before a rewrite could start: which kinds the new
implementation speaks, and whether an auction stays editable after publication.

NIP-15 was examined and set aside. Its `stall_id` is mandatory and there is no
stall concept here, and its `duration_extended` soft close contradicts a frozen
`max_end_at`.

## Decision

### 1. The 1440 series, not NIP-15

| role | kind | note |
|---|---|---|
| auction create / root | **1440** | already used by `plebeian-arena-auctions` |
| bid | **1441** | already used there |
| chat | **1442** | already used there — **leave it, do not reuse** |
| refund | **1443** | new |
| settle | **1444** | new |
| outcome / validator verdict | **1445** | new |
| funding abort | **1446** | new |
| — | 1447+ | spare |

The series is **regular** (`1000 <= n < 10000` per NIP-01), so relays are
expected to store these events. This is the point of the choice: the ephemeral
range is not expected to be stored, and a relay may actively refuse such an event
when no subscriber matches it rather than buffering it.

Verified free at the time of the ruling: not referenced in the NIPs registry
(highest claimed 1xxx kind is 1987), not referenced by any of the 1,898 PR
branches in the NIPs repo, and zero events returned for any of 1440–1447 across
relay.damus.io, nos.lol, relay.nostr.band and nostr.wine, with control queries
returning events for kind `1` so the zeros were real absence.

**One place.** The numbers live in a single exported map per implementation,
never as literals scattered through the tree.

### 2. The auction event stays editable, across an allow-list

The split is: **display is mutable; money, time and cryptography are not.**

**Immutable after the root is published** — a later event changing any of these
is rejected:

`auction_id` (the `d` value), `starting_bid`, `min_increment`, `reserve`,
`duration_seconds`, `late_bid_window_seconds`, `late_bid_extension_seconds`,
`max_total_extension_seconds`, `locktime_seconds`, `funding_mode`,
`seller_coco_payment_public_key`.

**Mutable**, including after the first bid: `title`, `description`, `image_url`.

The rationale is the whole point of the mechanism: a typo in a title, a better
photo, or a clarified description must be fixable without detaching the bids
already placed. Freezing only the fields that decide what is being sold, for how
much, until when, and to whom it settles makes that safe.

### 3. The mechanism: root pinning, bids bound to the root, updates gated

1. **Root pinning.** The **first** 1440 event for a given `(seller, d)` is the
   auction root. Its event id is `auction_root_event_id`, and clients and
   indexers MUST store it.
2. **Bids bind to the root, not to the latest version.** Every 1441 bid MUST
   carry `e = <auction_root_event_id>`. This is what makes edits
   non-destructive: a new auction event does not orphan the bids, because they
   never referenced the version that changed.
3. **Updates are supersessions, gated by the allow-list.** A later 1440 event
   with the same `(seller, d)` and `e = <auction_root_event_id>` is accepted only
   if every immutable field is unchanged. A change to any of them is rejected
   with `immutable_field_changed`, naming the field.

### 4. Regular kinds need explicit latest-version resolution

The retired implementation used an **addressable** kind, where the relay replaces
the older version at the same `(kind, pubkey, d)`. A regular kind gets no such
replacement: the relay stores every version side by side. So the series needs the
rule addressability used to provide for free:

> The canonical auction is the **latest** 1440 event for `(seller, d)` by
> `created_at` **that passes the immutable check**. An update failing the check is
> ignored, not applied.

**The allow-list was never enforced by the relay**, even under the addressable
kind — the relay replaced blindly and did not inspect which tags changed. The
upstream `AUCTIONS.md` says so itself: updates changing immutable fields must be
rejected by clients and indexers. Enforcement was always client- and
validator-side and stays there. The only new requirement is the explicit
latest-version resolution above.

**Coordinate convention.** Since the relay gives no addressability, define our
own: `a = 1440:<seller_pubkey>:<d>`, mirroring the retired
`30408:<seller_pubkey>:<d>` and keeping `#a` filtering meaningful. State it
rather than implying NIP-01 addressable semantics that do not apply.

### 5. Verdicts are regular and anchored

Kind 1445 is regular, not replaceable, and keeps the mandatory block-height and
hash anchor. The retired `30440` was parameterised-replaceable.

Whether a lifecycle opinion (placed → won → settled) needs replacement semantics
is **not settled by this decision**; the 1440 series does not provide it for free
any more than the create event does. If it is wanted, decide it before 1445
freezes.

## Consequences

### What this changes

- The kind map in the app moves to the 1440 series, in one exported place.
- Auctions become editable under the allow-list, with an explicit
  latest-accepted-version rule.
- Clients and indexers carry the enforcement responsibility, which is a real
  obligation rather than a formality.

### What this does not change

- The relay's behaviour. It stores and serves; it does not validate.
- The money path. The mint remains the authority on whether money moved.

### Superseded

- The ephemeral POC kinds (`2864x`, `28650`) — replaced. Their being in the drop
  range is the bug this decision closes.
- NIP-15 kind adoption (`30020`/`1021`/`1022`) — examined, set aside. Recorded so
  the analysis is not repeated.
- The earlier proposal to use `1022` for verdicts — withdrawn in favour of a
  regular 1445.

## Open items

1. Whether verdicts need replacement or lifecycle semantics — decide before 1445
   freezes.
2. Whether the app publishes `a = 1440:<seller>:<d>` or also keeps a `d`-only
   lookup path.
3. The `1447+` spares: reserve now, or leave unallocated.

## Alternatives considered

- **NIP-15's kind set.** Rejected: mandatory `stall_id` with no stall concept
  here, and `duration_extended` contradicts a frozen `max_end_at`.
- **The ephemeral range.** Rejected: relays are not expected to store it, and one
  refuses such events outright when no subscriber matches.
- **Keeping an addressable kind for the create event.** Rejected: the rewrite is
  onto the 1440 series, and addressability only ever saved the relay's blind
  replacement, not any validation.
