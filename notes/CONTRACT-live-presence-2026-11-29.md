# Wire contract — seller live-stream presence (kind 30311)

Companion to `docs/adr/ADR-0060-optional-seller-livestream-presence.md`.
This document is the normative shape; the ADR carries the reasoning. Code:
`sdk/core/nostr/live-presence.ts` (parse, author check, derivation),
`platform/web/auctions/live/livePresence.ts` (publish/read),
`platform/web/auctions/live/LiveStreamHost.tsx` (seller control),
`ui/auctions/arena-lot/LiveStreamSlot.tsx` (viewer surface).

## Address

- **kind** `30311` (NIP-53 live activity). Addressable: the relay keeps the newest per
  `(kind, pubkey, d)`.
- **`d`** = `presence:` + first 12 hex of `sha256(auction coordinate)`. 21 characters,
  inside the relay's 29-character `d` budget (`LIVE_ACTIVITY_DTAG_MAX_LENGTH`).
- **`a`** = the auction coordinate, `1440:<seller_pubkey>:<d>`.
- **author** = the seller. The two series at one lot are separated by author:
  - CVM series — `auction:<sha12>`, authored by the CVM server pubkey, `status` = the
    lot's window, participant counts, chat anchor. **Unchanged.**
  - presence series — `presence:<sha12>`, authored by the seller. This document.

## Tags

| tag | value | when |
| --- | --- | --- |
| `d` | `presence:<sha12>` | always |
| `a` | `1440:<seller>:<d>` | always |
| `status` | `planned` \| `live` \| `ended` | always — the **lot's window**, derived exactly as the CVM series derives it |
| `p` | seller pubkey, `'', 'Host'` | always |
| `title` | lot title | when known |
| `summary` | lot description | when known |
| `image` | lot image URL | when known |
| `starts` | create `created_at` | when > 0 |
| `ends` | committed end (kind 1449) or create-derived end | when > 0 |
| `relays` | the relays the lot is read from | when non-empty |
| `streaming` | HLS URL | **only while the seller is publishing** |
| `recording` | kept recording URL | after a stream that was kept |
| `client` | `plebeian.market` | always |

`content` is empty. No other tags are defined; a reader ignores unknown tags.

`status` never means "streaming". Streaming is carried by `streaming` alone. This is
what lets the CVM series and the presence series keep different meanings at the same
kind without disagreeing.

## Author check (mandatory)

A client MUST ignore a presence event whose `pubkey` differs from the seller segment
of its `a` tag. Without this, anyone can announce a stranger's lot as live.

## Cadence and freshness

- heartbeat: **30 s** (`LIVE_PRESENCE_HEARTBEAT_SECONDS`)
- freshness: **90 s** (three missed beats, `LIVE_PRESENCE_FRESHNESS_SECONDS`)
- clock tolerance: **30 s** (`LIVE_PRESENCE_CLOCK_TOLERANCE_SECONDS`)

Freshness applies **only** to `streaming`. An announcement (no `streaming`) stays
valid for the lot's window; a stale `streaming` means the seller is offline.

## Derivation (client)

Inputs: the newest seller-authored presence for the lot (or none), and whether the
lot's window has ended (from the CVM series or the create).

1. no presence → `none`
2. window ended, or `status` = `ended` → `recording` if `recording` present, else `ended`
3. `streaming` present → `live` if `created_at` is within freshness + tolerance, else `offline`
4. otherwise → `announced`

## Display states

| view | surface |
| --- | --- |
| `none` | no live slot |
| `announced` | "Live stream announced"; no player |
| `live` + media not ready | "Connecting" (grace ~15 s) |
| `live` + media ready | the player |
| `live` + media missing after grace | "The seller's stream dropped"; no dead player |
| `offline` | frozen last frame + "The seller is offline"; no "ended" wording |
| `ended` | "Stream ended"; no player |
| `recording` | "Stream ended" + the kept recording |

## What the app still owns

- Starting/stopping Egress and producing HLS.
- The `/api/livekit/status` route — a fast path and ops probe, not the authority.
- Stopping Egress when the lot closes. The worker only polls; it will not stop a
  stream at lot end.
