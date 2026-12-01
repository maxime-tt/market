# ADR-0079: V4V Is a Per-Recipient Basis-Point Split Committed at Create

## Status

Accepted

**Supersedes:**

- `AUCTIONS.md` — the `cashu_p2pk_bidder_path_v1` bidder-held-path codex.
- `docs/protocol/auction-multiparty-v1.md` — the `cashu_p2pk_bidder_path_multiparty_v1` schedule packet.
- `docs/protocol/fixtures/auction-multiparty-v1-valid.json` and `docs/protocol/fixtures/auction-multiparty-v1-invalid.json` — that packet's conformance vectors.
- `docs/adr/proposals/auction-multiparty-wire-profile.md` — the multiparty payout-schedule wire profile proposal (its FROST-divergence reasoning is carried into [Retired designs](#retired-designs)).

ADR-0051 already retired the bidder-held-path *implementation* and its kinds; this ADR retires the
prose and the wire profile that outlived it, and states the V4V design that actually shipped.

## Date

2026-12-01

## Related

- ADR-0050 (the 1440 kind series and the editable-field allow-list) — the create/edit rule this split rides on.
- ADR-0051 (retire the bidder-held-path protocol) — the kind-level retirement this ADR completes at the document level.
- `docs/adr/proposals/v4v-ui-agnostic-audit-and-plan.md` — executed; the UI half of this decision (status note added in place).
- Code: `sdk/commerce/auctions/arena/arenaCreate.ts`, `arenaAuctionCreate.ts`, `arenaBidFunding.ts`, `arenaBidFund.ts`, `arenaParams.ts`, `arenaCommitteeSignatureRead.ts`; `sdk/commerce/auctions/auctionPublishValidation.ts`.
- New network egress: `platform/web/wallet/publishNutzapInfo.ts` — the wallet's kind-10019 NIP-61 advertisement (see below).

## Context

Value-for-value (V4V) is the mechanism by which a sale pays people other than the seller. Two
retired designs tried to specify it as a wire profile of its own — a bidder-held-path scheme
(`AUCTIONS.md`) and a canonical `payout_schedule` with a domain-separated commitment
(`docs/adr/proposals/auction-multiparty-wire-profile.md`) — and neither shipped. What shipped is
much smaller: **a per-recipient basis-point split of the bid amount, committed in the auction's
create event and paid by the bidder's pre-signed settle template.**

The split has to be committed at create because it rides the bidder's pre-signed `settle`
template: a bidder can only pre-sign outputs whose destinations are already known when it bids.
A split-less auction pays the seller alone. This is the whole design; the retired documents
describe a different one and must not be read as a contract.

## Decision

### Definition

V4V is a **per-recipient basis-point (bps) split of a bid amount, committed at create time**.
Each row names a recipient and an integer number of basis points of the bid. The seller receives
the remainder. The split is fixed before any bid exists and cannot move afterwards.

### The committed wire shape, exactly as emitted

A **kind 1440** create (NIP-01 regular kind; the lot's identity is `(seller, d)` and its
coordinate is `1440:<seller>:<d>`) carries the split in its JSON **content** under the field
**`v4vSplit`**, an array of rows:

```json
"v4vSplit": [
  { "role": "validator", "recipientPubkey": "02<64-hex x-only>", "allocationBps": 200 },
  { "role": "v4v",       "recipientPubkey": "02<64-hex x-only>", "allocationBps": 300 }
]
```

- `role` is exactly `"validator"` or `"v4v"` (`create.unknown-split-role`).
- `recipientPubkey` is the **NIP-61 canonical lock form**: `"02" + <64-hex x-only>`, i.e. **66
  hex**, exactly what `toCashuP2pkPubkey` returns. The create **form** accepts the seller's 64-hex
  Nostr pubkey; the conversion to `02`+x happens at the **commit boundary, before validation**
  (`committedSplitRecipients`, `sdk/commerce/auctions/auctionPublishValidation.ts`, applied by both
  `buildArenaCreateDraft` and `auctionFormToCreateInput`). **Every split row is converted, of
  either role** (`validator` and `v4v`): the chain's gate requires every row compressed, so a
  role-conditional conversion would leave `validator` rows un-admittable. Every comparison stays
  x-only, and the lock boundary (`toLockRecipient`) needs no conversion because a compressed key
  passes straight through. The mint strips the parity prefix and verifies BIP-340 over x-only, so
  an odd-Y point locks under `"02"` exactly as an even-Y one would.
- The committed **validator** therefore checks the committed shape: every row, of either role, must
  be the `02`-prefixed 66-hex NIP-61 lock key. A bare 64-hex row and a `03`+x row are both refused
  `create.bad-split-recipient`, whose detail is "A committed split recipient must be the
  `02`-prefixed 66-hex NIP-61 lock key (the form's 64-hex pubkey normalised at the commit
  boundary)". That is what the **arena chain's create gate** also requires: `validateV4VSplit`
  (`chain/v4v.go:132-148`) checks each recipient with `isCompressedPub` (`chain/sigall.go:717-724`)
  — 66 hex, then `btcec.ParsePubKey` — and refuses anything else as `v4v_split_recipient_invalid`,
  at create admission (`chain/app.go:619`).
- `allocationBps` is a positive integer of basis points (`create.split-bps-not-positive`).

The read shape is `sdk/commerce/auctions/arena/arenaCreate.ts:45-53`
(`ARENA_CREATE_IMMUTABLE_FIELDS`) and `arenaCreate.ts:71-75` (`ArenaCreateV4vSplitRow`); the
content parse reads it in `createContentOf` (`arenaCreate.ts:224-237`; `v4vSplit: asV4vSplit(content.v4vSplit)`
at `:236`).
The emit shape is `sdk/commerce/auctions/arena/arenaAuctionCreate.ts` (`ArenaCreateWireContent.v4vSplit`
in `buildArenaCreateDraft`) — that module is where a 1440's content is actually built and signed.

There is **no profile literal** on the wire. A create does not name a V4V scheme; the presence of
`v4vSplit` rows is the whole signal.

### New network egress — wallet kind-10019 nutzap info

The wallet now advertises itself as a NIP-61 nutzap recipient by publishing its own kind-10019,
which is also the owner decision that qualifies it for V4V payout. On the first wallet-ready
transition of a session, and again when the mint set changes,
`platform/web/wallet/publishNutzapInfo.ts` reads the owner's latest kind-10019 over the app's
existing relay-seam read (`sdk/core/nostr-io` via `platform/web/sdkNostrIo.ts`, no second client)
and publishes a replacement through the same seam only when the facts differ: the Cashu P2PK lock
key, the sat-unit mint set (normalised, order-insensitive) and the relay set. The event is authored
by the signed-in identity, but its `pubkey` tag is always the wallet's Cashu lock key — never the
identity key (NIP-61 L40) — and a draft that would advertise the identity key is refused before any
relay call. Publish-if-changed is the rule because a 10019 is addressable: republishing identical
data on every wallet load would replace the same event on every write relay with no change for
anyone to see. A missing wallet key is a silent no-op; a failed read, refusal or zero-ACK publish is
a named outcome that is logged, not thrown and not retried automatically.

Two facts this rests on: the `pubkey` tag is a **lock-key advertisement**, not a payment
destination; and V4V delivery remains escrow-locked P2PK outputs, so this egress introduces no
payment path.

### Immutability — the frozen field list is eight fields

The fields frozen at first publish (`ARENA_CREATE_IMMUTABLE_FIELDS` on the read,
`ARENA_CREATE_IMMUTABLE_FIELD_LIST` on the publish path) are:

`mode`, `startPrice`, `minIncrement`, `windowSec`, `durationSec`, `sellerWallet`, `v4vSplit`,
**`mintUrl`**.

Display fields (`title`, `description`, `image`, `media`, `category`, `name`) are mutable; a
supersession copies every frozen field off the root and takes only the display fields from the
form, so it cannot move the money, the clock or the cryptography by construction.

**`mintUrl` is added to this list by this decision.** The escrow mint must not be changeable after
the first bid: a validator escrows a bidder's proofs only at a mint it trusts, so a create that
could re-point its mint between the root and a supersession would let a seller move an existing
bid's escrow out from under the validators. A root create names its mint; a supersession carries
the root's own value and may not change it.

### The bps invariants that are real

Only these are enforced, and they are the whole contract:

- **Total ≤ 10000.** `AUCTION_V4V_TOTAL_BPS = 10_000`; more is `create.split-exceeds-total`.
- **Every row > 0.** A zero or non-positive allocation is `create.split-bps-not-positive`. (The
  retired spec permitted zero-fee `validator` rows; the shipped rule does not.)
- **Recipients globally unique.** One payee, one row, across both roles: `create.duplicate-split-recipient`.
- **Seller gets `10000 - sum`.** The seller is never serialized as a row; its share is the derived
  remainder.

### What has NO code

This section exists to stop the next implementer treating the retired documents as a contract.
**None of the following exists in the shipped design, and none is required:**

- **No profile literal.** No `cashu_p2pk_bidder_path_multiparty_v1` (or any other scheme name)
  appears in code or on the wire.
- **No entry cap.** The retired 16-entry limit does not exist; `v4vSplit` has no length cap
  beyond the bps total.
- **No byte cap.** The retired 4,096-byte schedule ceiling does not exist.
- **No canonical text grammar.** There is no TAB-separated/LF-terminated schedule, no BOM/CR/
  non-ASCII rules, no complete-byte-consumption parser. The split is ordinary JSON.
- **No schedule commitment.** No SHA-256 domain-separated commitment over canonical bytes.
- **No capability/offer IDs.** No `payout_capability_event_id`, no `validator_offer_event_id`, no
  exact-root acceptance snapshot.
- **No ordering/index.** Rows are not sorted, no `schedule_index` is derived, and no positional
  identity binds a row.

### Settlement mechanics as built

- **Flooring.** Each row's share is `Math.floor(amount * allocationBps / 10000)`; the seller
  absorbs the remainder `amount - Σ shares` (`arenaSettleDestinations`,
  `sdk/commerce/auctions/arena/arenaBidFunding.ts:451-469`). A row that floors to zero at a given
  bid is a deterministically unpaid leg and is refused by name (`template.split-unrepresentable`,
  `arenaBidFunding.ts:462`) rather than silently dropped.
- **The dust rule.** A share below the floor is a deterministically unpaid leg. The floor is
  **2 sat**; the threshold is a function of the mint's observed **`input_fee_ppk`**, read from the
  mint's **`GET /v1/keysets`** (NUT-02), so a share that would be eaten by the mint's input fee is
  not treated as payable.
- **Keyset-driven denomination split.** A destination amount is decomposed into the pinned
  keyset's denominations, never a hardcoded power-of-two list (`arenaDenominationSplit`,
  `arenaBidFunding.ts:520-567`, over `cashu-ts` `splitAmount`).
- **One independently P2PK-locked output per denomination.** Each destination is split into
  denominations and each denomination becomes its own NUT-11 `P2PK` output, locked to that
  destination with its own random 32-byte blinding factor (`buildArenaOutcomeTemplate`,
  `arenaBidFunding.ts:612-653`). The mint honours only single-denomination outputs, so this is
  what makes a template spendable.

### Custody model as built

There is no bidder-held path and no per-recipient payout capability. Custody is a **FROST
threshold committee**:

- The committee's single FROST **`group_key`** is committed in the relay's **kind-1448** params
  (`ArenaParamsTerms.group_key`, `sdk/commerce/auctions/arena/arenaParams.ts:132`), alongside the
  committed **roster** (`validators`, `arenaParams.ts:156`) and **`threshold`**
  (`arenaParams.ts:155`).
- The elected coordinator publishes one **kind-1451** per `(bid, outcome)`: the FROST aggregate
  over the committed outcome's `SIG_ALL` digest, verified against the committed `group_key`
  (`sdk/commerce/auctions/arena/arenaCommitteeSignatureRead.ts`).
- The escrow is a NUT-11 **2-of-2 `{bidder, committee}` `SIG_ALL`** P2PK witness: `data` is the
  bidder's wallet key, `pubkeys` is the one committee key, `n_sigs` is 2, the refund branch is the
  bidder alone after `locktime`, and the signature flag is `SIG_ALL`
  (`buildArenaEscrowLockOptions`, `arenaBidFunding.ts:309-321`).

The committee can therefore move money only into one of the two outputs the bidder pre-signed; it
never chooses a destination itself.

## Consequences

### Known open defects

Recorded as open so the next implementer does not read the retired documents as the fix:

- **The recipient-key format break (closed).** The app's create rule demanded a **64-hex x-only**
  recipient, while the arena chain's create gate demands a **66-hex `02`+x** compressed key
  (`chain/v4v.go:132-148`). Nothing in this repo ever published a non-empty split, so the two rules
  never met and the conflict went unnoticed — but no split could ever have been admitted. Closed by
  converting the form's 64-hex pubkey to `02`+x at the commit boundary **before the committed rule
  runs** (`committedSplitRecipients`), for every row of either role; the committed check now refuses
  a bare 64-hex or a `03`+x row as `create.bad-split-recipient`.
- **The chain's duplicate-recipient check is compressed-string equality (open, chain-side).** The
  chain's duplicate check compares the compressed strings (`sameKey` and the `seen[pk]` map,
  `chain/v4v.go:319`), so `02`+x and `03`+x of the same point count as two different recipients and
  one payee can appear twice. A one-line fix comparing x-only is owed in the chain repo.
- **The dust refusal.** A share below the floor is refused (`template.split-unrepresentable`)
  rather than paid; a small-but-intended recipient share therefore makes the whole settle
  unrepresentable instead of paying the recipient something.
- **The missing NIP-61 qualification.** The lock encoding is NIP-61's, but a recipient's
  **kind-10019** info event is not consulted to qualify that the recipient accepts the mint or
  advertises a usable lock key. See the recipient-qualification decision below.
- **The missing recipient claim leg.** The recipient's share is a bare P2PK output to the
  committed key. The claim path (`arenaReceiptClaims.ts`) is walked by whoever holds the key and
  scans the receipts; no part of the V4V flow delivers the recipient their output.

### Create-shape change policy: a wipe, never a migration

A change to the create shape is a **wipe, never a migration**. Nothing committed is worth
preserving by the owner's rule; a running chain is wiped and re-initialised, and a client holding
cached state from an older run discards it (`notes/HANDOVER-consolidated-auction-client.md`,
"Wipe, not migrate", chain format `"6"`). A change to `v4vSplit` or to the frozen field list is a
new shape, not a transformation of the old one.

### Retired designs

**The bidder-held path (`cashu_p2pk_bidder_path_v1`).** Specified in `AUCTIONS.md` and retired at
the kind level by ADR-0051: the seller publishes an HD `p2pk_xpub`, the bidder chooses and keeps a
derivation path, and settlement reveals it (kind `1025`). It makes the bidder the custodian of the
thing that proves payment and gives the "validator" no cryptographic power — an auditor, not a
coordinator. The shipped design has neither an xpub nor a path: the escrow is a 2-of-2
`{bidder, committee}` lock and custody is the FROST committee above.

**The `payout_schedule` profile (`cashu_p2pk_bidder_path_multiparty_v1`).** Specified in
`docs/adr/proposals/auction-multiparty-wire-profile.md` and
`docs/protocol/auction-multiparty-v1.md`, with conformance fixtures under `docs/protocol/fixtures/`.
It kept the bidder-held path and added a canonical, committed schedule: exact payout-capability and
validator-offer event IDs, a TAB/LF canonical text grammar with complete-byte consumption, a fixed
16-entry/4,096-byte resource limit, deterministic sort order with derived indexes, and a
domain-separated SHA-256 `payout_schedule_commitment`. **The divergence is custody and encoding,
not arithmetic.** The shipped design drops the path entirely for a FROST committee, carries the
split as plain JSON in the create content instead of a committed canonical schedule, and keeps only
the arithmetic the two designs share (integer basis points, a seller remainder of
`10000 - sum`, and a total at or below 10,000). Everything else the profile specified —
capabilities, offers, grammar, limits, indexes, commitment — is retired with it.

### Conformance

The enforceable statement of this design is the **real tests**, not the retired spec's unbuilt
vectors:

- `sdk/commerce/auctions/auctionPublishValidation.test.ts` — the create-side rules: `the split`
  (role, recipient, duplicate recipient, positive bps, total ≤ 10000), plus the protocol limits and
  the refusal suite.
- `sdk/commerce/auctions/arena/arenaBidFunding.test.ts` — the settle-side mechanics: `the v4v split
  is paid in order, with the seller remainder last`, `a split that rounds a row to zero is refused
  by name`, `a settle template matches the committed split exactly`, `a refund template that pays a
  split recipient is refused`, `a v4v split keeps exactly one destination per recipient, and
  decomposes each`, and `the split follows the injected keyset, not a hardcoded power-of-two list`.

Do not cite `auction-multiparty-v1-{valid,invalid}.json`: those vectors describe the retired
schedule and are deleted with it.

### The three decisions of this change

1. **A kind-10019 publisher is a recipient qualification, and is not a change to the V4V
   transport.** A recipient's NIP-61 info event advertises a lock key (and the mints it accepts);
   reading it is how a recipient is *qualified* before it is committed in a `v4vSplit` row. It is
   a qualification input only — the transport stays the kind-1440 `v4vSplit` committed at create.
2. **Validators hold a trusted-mint set and refuse a create or bid outside it.** A validator
   escrows only at a mint it trusts; a create or bid naming a mint outside the trusted set is
   refused by name. This is the reason the escrow mint is frozen (above) and the reason a create
   must name the chain's mint.
3. **NIP-60 is retired as an authority and survives only as a read-only legacy importer behind a
   boundary test.** NIP-60 no longer defines the wallet; the retired relay-wallet store's on-disk
   key is drained exactly once through `sdk/commerce/payments/wallet/legacyStorage.ts` so an
   existing device keeps its tokens, and a boundary test pins that no live module reaches back
   into the retired store.
