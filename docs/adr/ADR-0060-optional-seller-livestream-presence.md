# ADR-0060 — Optional seller livestream: presence on the protocol, media in the app

- **Status:** Proposed (branch `d7s2/auction-live`; the reference implementation is deployed on
  `market-e2e.playday.it`)
- **Date:** 2026-11-29

## Context

An auction lot may be streamed live by its seller. The stream is **optional**: most lots will never
have one. A seller may start and stop it at any time, and may stop it by *disappearing* — a closed
laptop, a lost connection, a crashed tab publish no "stop".

Three facts constrain the design:

1. **The auction event is `1440`** — a *regular* kind, so it is not replaceable: every version is
   stored side by side and the canonical auction is the latest version for `(seller, d)` that leaves
   every immutable field unchanged. Edits are limited to an explicit allow-list of display fields
   (`title`, `description`, `image_url`); price, timing and settlement terms are immutable, and bids
   are pinned to the **root** create event, not the latest version.
2. **Coordinate identity is `1440:<seller_pubkey>:<d>`.** The seller is the middle segment, which is
   what makes "who may speak for this auction" answerable without a lookup.
3. **Nostr carries no media.** NIP-01 moves events, not audio or video. The reference implementation
   uses LiveKit for the media plane and LiveKit Egress to produce HLS, both owned by the app.

There is also an existing hook to build on: `sdk/core/nostr/nip53.ts` already defines the live-activity
kind `30311`, its `planned | live | ended` status derivation, and a `d` tag derived from the auction
coordinate — but nothing publishes or reads a liveness state yet, and the lot page currently decides
"live" purely from the app's own Egress status route.

## Decision

**Keep the auction event frozen. Put liveness in a companion presence event, and make liveness a
heartbeat rather than a start/stop pair.**

1. **The `1440` auction event is not extended.** No `live` field, no `status` tag, no new immutable or
   mutable term. Liveness is not a term of sale and must not be able to perturb one.
2. **Presence is a NIP-53 live activity, kind `30311`**, authored by the **seller**, with
   `a` = the auction coordinate and a `d` tag derived deterministically from that coordinate. The
   announcement ("this lot will be streamed"), the live state, and the end are the *same* event at
   successive values of `status`.
3. **`30311` is addressable** (NIP-01 reserves `30000`–`39999` and replaces by
   `(kind, pubkey, d)`), so a status change is an ordinary publish — the relay keeps the newest. This
   is why presence gets its own kind: a regular kind would accumulate one version per toggle, and an
   addressable *auction* kind is not on the table.
4. **Liveness is a freshness window, not an event.** While the stream is up, the seller republishes
   the activity on a fixed cadence. A client trusts `status = live` only while the newest activity is
   inside that window. This is the only mechanism that survives a seller who never publishes "ended",
   and it is a requirement of "start and stop at any time", not an optimisation.
5. **The front end derives two independent facts and renders a state machine.** *Presence* comes from
   the protocol (`30311`, verifiable by anyone). *Media readiness* comes from the app (does the room
   have the seller's track, is Egress producing HLS). Presence decides whether a player surface is
   shown at all; media readiness decides which state it shows. Presence never implies a stream.
6. **The app's status route stays, demoted.** It remains the fast path and the ops/e2e probe, but the
   protocol event is the authority for "should a viewer see a live surface at all".

## Wire contract

The exact tags, the deterministic `d`, the cadence and the tolerance must be written into one contract
document (`notes/` in the market repo, alongside the verdict contract) **before** code, and pointed at
rather than restated. Shape being proposed:

- kind `30311`; `d` = derived from the auction coordinate; `a` = `1440:<seller>:<d>`; `status` =
  `planned | live | ended`; `starts`; `ends`; `title`; `summary`; `image`; `p` seller with `Host`;
  `relays`. Content empty.
- **Author check is mandatory:** the event's `pubkey` must equal the seller segment of the `a` tag's
  coordinate, or the client ignores it. Without this, anyone can announce a stranger's lot live.
- Client constants: heartbeat ~30 s, freshness ~90 s (three missed beats), clock tolerance ~30 s.

## Front-end states

| Presence | Media | Surface |
| --- | --- | --- |
| none / foreign author | — | no live slot at all |
| `planned` | — | "Live stream announced", optional starts-at; no player |
| `live` (fresh) | not ready, inside ~15 s grace | "Connecting to the seller's stream" |
| `live` (fresh) | ready | the player |
| `live` but **stale**, or media missing after grace | — | "The seller's stream dropped"; **no dead player** |
| `ended` | — | "Stream ended"; no player |

## Failure modes the design must answer

- **Seller vanishes.** No `ended` is ever published → the freshness window expires → viewers drop out
  of the live state. *This is why presence is a heartbeat.*
- **Media fails while presence says live.** Egress never starts, or the seller's track never arrives →
  `connecting`, then `dropped`.
- **Stop published but the relay missed it.** Freshness covers it.
- **Auction closes while the seller is live.** The client forces `ended` at the auction's end moment,
  and the app stops Egress on close — the protocol must not show a live lot that is no longer biddable.
- **Clock skew between publisher and viewer.** Bounded tolerance in the window comparison.
- **A relay that ignores addressability** leaves several activities at one `d`. Clients dedupe to the
  newest per `(pubkey, d)` regardless.

## Options considered

- **A — companion `30311` presence with a heartbeat. (recommended)** Zero change to the auction
  contract; start/stop at will; survivable crash; readable by any client; the "announced but offline"
  case falls out of `planned` and of a stale `live`.
- **B — a `live` flag inside the `1440` allow-list.** Rejected. It puts a display concern inside the
  money event, makes every toggle a new auction version that every client and validator must re-check
  for immutable-field drift, and still needs a separate presence signal for the crash case.
- **C — app-only liveness (the status route is the truth).** Rejected as *the* protocol answer: other
  clients and the listing surfaces see nothing, and "announced with no stream" becomes invisible to
  the network. Acceptable only as the fast path, which is how it is kept.

## Sequencing

1. The contract document, and this ADR's row in `docs/adr/README.md` (CI checks the index).
2. `sdk/core/nostr/live-presence`: parse, author check, state derivation with the freshness window,
   unit tests including a stale-heartbeat case.
3. Seller surface: a Go live / Stop control that publishes the activity, runs the heartbeat, and calls
   the app's start/stop routes.
4. Buyer surface: the presence-aware live slot (the state table above).
5. An e2e run against the test relay: start → kill the heartbeat → confirm the drop → stop.
6. Deploy to `market-e2e`.

## Open questions

- **Q1** — heartbeat and freshness numbers (proposed 30 s / 90 s).
- **Q2** — should an `planned` lot carry a live badge in the browse grid and the home rows, and is the
  extra read fan-out acceptable?
- **Q3** — when a viewer is already watching and the stream drops: stop the player, or hold the last
  frame behind a banner?
- **Q4** — when the seller stops, is the HLS output kept as a recording, and does the protocol then say
  so (a `recording` pointer) rather than leaving viewers with a dead URL?
- **Q5** — is a viewer count or a chat in scope? Kind `1442` chat already exists for auctions.
