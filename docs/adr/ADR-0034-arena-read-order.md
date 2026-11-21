# ADR-0034: Arena Read Order for Slow Links

## Status

Accepted

## Date

2026-11-21

## Related

- `platform/web/auctions/relay/arenaAuctionRead.ts`: `arenaAuctionFilters`
- ADR-0033 (memory-first event cache): the browser side of the same load-time work

## Context

The home page's auction read asks our relay for seven filters in one REQ. The answer is about 600 KB: 45 creates (44 KB), 200 lot-state facts (210 KB), 200 verdicts (200 KB), 19 bids (95 KB), 60 commitments (40 KB) and a few refusals. The relay doesn't use WebSocket compression.

Khatru answers a REQ filter by filter. The acceptance facts (kind 1449) were sixth of seven, so on a phone-speed link (1.6 Mb/s, 150 ms) they hadn't arrived when the read's 8 s deadline closed it. "Closing soon" then showed "Nothing on the block", and every later read on that socket (featured products, for one) waited behind the rest of the answer.

## Decision

Same filters, same limits, new order: what a list needs to show a lot comes first.

1. Creates (1440)
2. Lot state (1449) and refusals (1450)
3. Bids (1441), refunds and settlements (1443, 1444)
4. Clock commitments (1447)
5. Verdicts (1445)

## Consequences

- Creates and acceptances are the first ~260 KB of the answer, so on a slow link the lists fill before the deadline. Bids and verdicts may still be cut off there. Lots then show without their latest bid until the next read.
- Follow-up (not done here): turn on `permessage-deflate` in the relay. Khatru keeps its `websocket.Upgrader` private, so this needs a small patch to the relay or a fork. Nostr JSON should compress to roughly half or less.
