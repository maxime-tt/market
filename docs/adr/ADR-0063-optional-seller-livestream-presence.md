# ADR-0063 — Optional seller livestream: presence on the protocol, media in the app

- **Status:** Accepted (branch `d7s2/auction-live`; the reference implementation is deployed on
  `market-e2e.playday.it`). Wire contract: `notes/CONTRACT-live-presence-2026-11-29.md`.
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
   `a` = the auction coordinate and a `d` tag derived deterministically from that coordinate — in its
   **own prefix namespace** (`presence:<sha12>`), so it can never collide with the CVM room activity,
   which keeps `auction:<sha12>`. The announcement ("this lot will be streamed"), the live state and
   the end are the *same* event at successive states, carried by `streaming` rather than by `status`
   (whose meaning is already taken by the lot's window — see the interaction section below).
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

## How this interacts with the live-activity worker already in place

There is an existing live-event architecture for auctions and it must not be disturbed. It was read
before this ADR was written (worker `contextvm/tools/live-activity-worker.ts`, decision
`notes/DECISION-arena-live-activity-and-chat-2026-11-20.md`).

**What exists today.** A ContextVM worker polls `1440` creates on an interval (default 60 s) and
publishes **one `30311` live activity per open lot**, authored by the **CVM server pubkey** —
`30311:<cvmPubkey>:auction:<sha256("1440:<seller>:<d>")[:12]>`. Its `starts` is the root create's
`created_at`, its `ends` the committed end (kind `1449`) or the create-derived end, and its `status`
is derived from that window — so today `status` means *"the lot is inside its window"*, **not** "the
seller is streaming". It also carries `current_participants` / `total_participants` counted from
`1311` chat traffic in a 300 s window, and it is the anchor every `1311` chat message carries in its
`a` tag. Every consumer of `30311` — `sdk/commerce/messaging/liveChatRead.ts`,
`platform/web/messaging/liveChatQuery.ts`, `platform/web/notifications/monitor.ts` — filters to that
one author, and the decision records that **every open lot gets an activity, with no opt-in tag**.

**They compose, as two author-separated series of the same kind.** The seller's presence is a second
`30311` at the *same* lot with the *seller* as author. Addressability is per `(kind, pubkey, d)`, so
the two series never replace each other, and the author is what separates them.

- **Reused as-is:** the kind (`30311`, no new kind number), the derivation helper
  (`buildLiveActivityDTag` / `buildLiveActivityCoord`), `a` = the lot coordinate, `relays`, and the
  NIP-53 vocabulary — including **`streaming`** (the URL of the live stream) and **`recording`**
  (which is the natural home for "the stream was kept"). No code reads either tag today, so adding a
  reader is additive.
- **Presence is one predicate:** a seller-authored activity that is **fresh** and **carries
  `streaming`**. No new tag names are invented.
- **The window is not re-derived.** Whether a lot is open comes from the existing CVM series; the
  front end **and**s window × presence rather than recomputing ends from the create.
- **The chat anchor does not move.** `1311` messages stay anchored to the CVM's activity coordinate;
  the seller's series carries no chat anchor.
- **The CVM series is untouched.** Its author lock, its `status` meaning and its participant counts
  stay exactly as decided.

**Three findings that changed this ADR.**

1. **The CVM event is not a heartbeat, and must not be read as one.** The worker dedups on
   `(status, currentParticipants, totalParticipants)` and *skips* the publish when nothing changed, so
   a lot that is live and quiet for an hour has an hour-old `created_at`. Freshness can therefore be
   computed **only on the seller's series**; reading the existing event's recency would make every
   live lot look stale.
2. **Almost nothing needs changing for safety, because the read paths are already author-locked.**
   All three `30311` consumers filter to the CVM pubkey, so a seller-authored activity is invisible to
   them — live chat, notifications and the lot surfaces keep working untouched.
3. **But one guard fails open, which is why presence takes its own `d` namespace.** `liveChatRead` and
   `liveChatQuery` fail closed when `cvmServerPubkey` is unset (the query skips with a warning);
   `monitor.ts`'s `getTrustedAuthorsForKind` returns `undefined`, which *drops* the author clause. On
   an instance with no `cvmServerPubkey` configured, a seller-authored activity at the same `d` would
   be consumed as the lot's activity and the chat anchor would resolve to a coordinate no `1311`
   message uses — chat would silently vanish for that lot. So presence uses a distinct prefix:
   `presence:<sha12>` via a new `buildLivePresenceDTag`, still derived from the auction coordinate and
   still inside the relay's 29-character `d` budget (`presence:` + 12 = 21). With that, the two layers
   are provably non-interfering on every instance, whatever its config.

**What "optional" means here.** Because every open lot already gets an activity, optionality cannot be
expressed by the activity's absence. It is expressed by the *seller's* series: published with
`streaming` absent means announced/offline, `streaming` present and fresh means live, and no seller
series at all means this lot has never had a stream. No change to the `1440` event and no change to
the CVM worker is required for that.

**One thing the existing architecture does not cover.** The worker only polls — it will not stop a
stream when a lot closes. Closing a live stream at the lot's end stays the app's job (stop Egress),
and the front end must never show a player once the CVM series says the window has ended.

## Wire contract

The exact tags, the deterministic `d`, the cadence and the tolerance must be written into one contract
document (`notes/` in the market repo, alongside the verdict contract) **before** code, and pointed at
rather than restated. Shape being proposed:

- kind `30311`; `d` = `presence:<sha12>` derived from the auction coordinate; `a` =
  `1440:<seller>:<d>`; `status` = `planned | live | ended` (the lot's window, derived exactly as the
  CVM series derives it, so the two series never disagree); `starts`; `ends`; `title`; `summary`;
  `image`; `p` seller with `Host`; `relays`; and the presence carrier itself, **`streaming`** = the
  HLS URL while the seller is publishing and **absent** otherwise, with `recording` for a stream that
  was kept. Content empty.
- **Author check is mandatory:** the event's `pubkey` must equal the seller segment of the `a` tag's
  coordinate, or the client ignores it. Without this, anyone can announce a stranger's lot live.
- Client constants: heartbeat ~30 s, freshness ~90 s (three missed beats), clock tolerance ~30 s.

## Front-end states

| Window (CVM series) | Seller series | Media | Surface |
| --- | --- | --- | --- |
| ended | any | any | no live slot; a stream is never shown on a closed lot |
| open | none | — | no live slot (this lot has no stream) |
| open | fresh, no `streaming` | — | "Live stream announced", optional starts-at; no player |
| open | fresh, `streaming` | not ready, inside ~15 s grace | "Connecting to the seller's stream" |
| open | fresh, `streaming` | ready | the player |
| open | fresh, `streaming` | missing after grace | "The seller's stream dropped"; no dead player |
| open | **stale** (heartbeat missed) | any | "The seller is offline"; no dead player |
| open | `recording` set, no `streaming` | — | "Stream ended" (+ watch the recording) |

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

## Decisions taken (owner, 2026-11-29)

- **Heartbeat 30 s / freshness 90 s.** Three missed beats before a viewer drops the live state.
- **Freeze on drop.** A viewer already watching keeps the last frame behind a "seller is offline"
  banner; the player is not unmounted. This is implemented in `LiveStreamSlot` as a sticky `armed`
  state, so a drop never blanks the picture.
- **Announcement is an explicit action.** The seller's control has "Announce stream" beside "Go live";
  an announcement is a presence event with no `streaming`, and stays valid for the lot's window.
- **Recording vocabulary.** `recording` is published when the stream stops and the HLS output is kept;
  `streaming` is dropped. Whether the media is kept is the app's call, not the protocol's.

## Open questions

- **Q1** — should an announced lot carry a live badge in the browse grid and the home rows, and is the
  extra read fan-out acceptable?
- **Q2** — a viewer count already exists in part: the CVM series publishes `current_participants` /
  `total_participants` counted from `1311` chat traffic in a 300 s window. A *stream* viewer count is a
  different number and would belong on the seller's series, since the app is the party that knows.
