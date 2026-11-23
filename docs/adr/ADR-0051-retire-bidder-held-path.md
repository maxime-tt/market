# ADR-0051: Retire the Bidder-Held-Path Auctions Protocol

## Status

Accepted

## Date

2026-11-13

## Related

- `sdk/commerce/auctions/**`: the implementation being retired
- `sdk/commerce/auctions/constants.ts`: the single kind source, ~101 files reference its kinds
- `platform/web/auctions/auctionsQuery.ts`: the current relay read
- ADR-0050 (the 1440 kind series and the allow-list): the kinds and the edit rule the rewrite lands on
- ADR-0052 (home composition): the composition question this decision unblocks

## Context

The app's auctions are built on a **bidder-held-path** protocol:
`cashu_p2pk_bidder_path_v1`, with the seller publishing an HD xpub and the bidder
choosing a derivation path, keeping it, and publishing it at settlement (kind
`1025`). The kind family is `30408` (create, addressable) plus `1023` (bid
commitment), `1024` (settlement), `1025` (path release), `1026` (fallback offer),
and the verdict family `30440`/`30441`/`30442`.

The mechanism works, but it makes the bidder the custodian of the thing that
proves payment, and the settlement flows built on it are correspondingly complex.
A separate implementation (`plebeian-arena-auctions`) has since specified a
different model, chain-fed and verdict-based, on the 1440 series.

A related surface, the chain-fed **Catalogue**, was built as the intended UI for
the new protocol and became a halfway state that serves neither the old protocol
nor the new one.

## Decision

**Retire the bidder-held-path flow entirely and rewrite on the 1440 series.**
Four parts:

1. **Retire the bidder-held-path flow**, and the specifics that belong only to it.
2. **Port what is genuinely reusable** — named explicitly: the **root auction
   event pinning** and the **field set**.
3. **Rewrite and wire in the new implementation on the 1440 series**, not a
   renumber of the old one.
4. **The chain-fed Catalogue is deferred.** Left as-is, revisited later.

Point 3 is the sequencing constraint: this is a **rewrite**, so the old
implementation is not migrated in place. The new one is written against the frozen
contract, and the old one is removed once the new one covers its surfaces.

### The new model, in one paragraph

An auction is a **regular-kind 1440 event** signed by the seller; its **first**
event id is the pinned root and its mutable fields may be edited afterwards under
the allow-list (ADR-0050). Bids are 1441. The **chain decides** ordering, time and
validity; the **relay carries** the events. Validators publish a signed 1445
verdict with the mandatory height and hash anchor, and periodic 1447 state
commitments. The client reads **everything from the relay** and treats a verdict as
a **notification of committed state, never as a receipt** — the mint is the
authority on whether money moved. Unanchored verdicts are **ignored by name**.

### What survives, and what goes

The dividing line is **generic auction semantics** versus **bidder-held-path
mechanics**. Anything whose meaning depends on the HD-xpub or path-release scheme
dies with it; anything true of any auction survives.

**Survives — ported onto the new 1440 create event:**

- **Root pinning** (`auction_root_event_id`): already proven here and already
  ported backend-side.
- **The immutable/mutable allow-list discipline** as the governing idea — display
  mutable, money/time/crypto frozen. The field names must be restated against the
  new payload (ADR-0050 §2), not copied verbatim.
- **Identity and display:** auction id (`d`), `title`, `description`, images, and
  the product-shaped metadata the app already carries (`spec`, `shipping_option`,
  `weight`, `dim`, `location`, summary, content-warning) — these map onto ordinary
  listing semantics.
- **Money floors:** `starting_bid`, `bid_increment` / `min_increment`, `reserve`.
- **Timing:** `start_at`, `end_at`, `max_end_at`, `settlement_grace`, and the
  anti-snipe knobs (`late_bid_window_seconds`, `late_bid_extension_seconds`,
  `max_total_extension_seconds`, `locktime_seconds`).
- **Trust anchors:** the `mint` allow-list, `auditors` and `auditor_quorum`,
  `max_skew_sec`.
- **The validator-judgment *idea*.** A validator states an opinion about a bid.
  The idea survives; the shape does not.

**Retires — deleted, not ported:**

- Kind `30408` as the create event, replaced by regular-kind 1440.
- Kinds `1023`, `1024`, `1025`, `1026` and their parsers and re-exports.
- `key_scheme = hd_p2pk`, `p2pk_xpub`,
  `settlement_policy = cashu_p2pk_bidder_path_v1` — the seller xpub and the
  bidder-chosen derivation path are the mechanism being retired.
- `AUCTION_PATH_HD_DEPTH`, `AUCTION_PATH_HD_MAX_INDEX` and the whole
  derivation-path scheme: the bidder keeping the path and publishing it at
  settlement is exactly what goes.
- The `30440` replaceable verdict model and its `VALIDATOR_CLAIMS` taxonomy
  (`valid_bid_placed`, `won_pending_settlement`, `settled_promptly`, `griefed`,
  `fraudulent_bid`, …), plus `30441` policy and `30442` aggregate reputation.
  Superseded by the frozen 1445 verdict: `outcome` ∈
  `winner | reserve_not_met | cancelled | aborted`, on an append-only regular
  kind, with a mandatory `(height, block_hash)` anchor. The old taxonomy is
  richer; the new one is anchored and append-only. Do not keep both.
- The settlement, fallback and griefing flows built on the path release.

### One genuine loss, named out loud

The `30440` claim taxonomy is **more expressive** than the 1445 outcome.
`griefed`, `settled_late`, `fraudulent_bid` and similar have no direct equivalent
in `winner | reserve_not_met | cancelled | aborted`.

If those distinctions are wanted on the wire later, that is a **contract change to
1445**, negotiated with the other implementation — not something to smuggle in
client-side. Flagged, not decided.

## Consequences

### Staged plan — each stage independently verifiable

1. **The kind map and the parsers.** The 1440 series in the app's constants, and
   pure parsers for 1445 and 1447 that enforce the anchor and refuse an unanchored
   verdict by name.
2. **The relay read adapter.** One module subscribing to 1440/1441/1445/1447,
   yielding a typed auction view. Multi-relay from the start: the other
   implementation's stated mitigation for equivocation is two or more relays and a
   client-side diff, not client-side verification.
3. **The new auction surfaces rewritten on 1440** — card, detail, bid flow,
   verdict panel — reading the relay adapter, not the old `auctionsQuery`.
4. **Wire into the app experience.** Auctions as part of the app, not a separate
   route. This is where the home-composition question bites; it had to be settled
   here, because the intro storyboard and the auction surfaces both depend on it
   (ADR-0052).
5. **Delete the retired implementation** — kinds, parsers, the derivation-path
   module, settlement flows, and the `30408` family from `constants.ts`, with the
   e2e specs updated or removed.

### What must not happen

- **Do not renumber the old constants and call it done.** The ruling is a rewrite.
  A blind renumber would break the working feature against the protocol it
  currently speaks and leave the bidder-held-path mechanics in place.
- **Do not delete the old implementation before stage 3 covers its surfaces.**
- **Do not keep 30440-style replaceable verdict semantics alongside 1445.**
- **Do not treat a 1445 verdict as proof of payment.**

## Deferred, explicitly

- **The chain-fed Catalogue** (`d7s2/auctions-catalogue-extract`, verified, tested
  and pushed but unmerged) and the live `/auctions/catalogue` route. Deliberately
  not merged into this work: it is a halfway state that serves neither protocol,
  and merging it now would create a fourth surface to retire later.
- Whether 1445 gains the richer lifecycle claims (the flagged loss above).

## Alternatives considered

- **Migrate the old implementation in place.** Rejected: the ruling is a rewrite,
  and the mechanism being removed is the thing the implementation is built on.
- **Renumber the existing kinds onto 1440.** Rejected for the same reason — it
  changes the address and leaves the mechanism.
- **Merge the Catalogue as the new protocol's UI.** Rejected: it serves neither
  protocol, and it would add a surface to retire later. Auctions enter the app
  through the composition layer instead (ADR-0052).
