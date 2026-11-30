# ADR-0063: Snappy Bids, and Only Chain-Admitted Bids Hold the Top

## Status

Accepted

## Date

2026-11-30

## Related

- ADR-0061 (format), the arena auction ADRs for bid publishing and admission facts (kinds 1441, 1449, 1450)
- `platform/web/auctions/relay/AuctionBidHost.tsx` (terms cache)
- `sdk/commerce/auctions/arena/arenaBidPublish.ts` (`ARENA_BID_SETTLE_POLL_MS`)
- `sdk/commerce/payments/wallet/depositQuote.ts` (`OBSERVE_RAMP_MS`)
- `ui/auctions/arena-lot/arena-lot-view.tsx` (`arenaConfirmedRanking`)
- `ui/storefront/blocks/zine.css` (home hero top gap)

## Context

A live audit on 2026-11-30 timed a bid on a fresh 5 minute merch lot: click, invoice 1.7 s, paid 5.2 s, escrow lock 3.1 s, publish 8.6 s, chain admission 12.2 s. A first bid from a fresh wallet took 16.7 s to publish and was never admitted, yet the lot page crowned it as the top bid until the lot closed with `reserve_not_met`. A closed lot the viewer won still said "You hold the top position."

The time went to work repeated on every click: re-reading the arena bid terms (mint, validator keys, fee config), deriving the wallet auction key, a 15 s settle poll, and a fixed deposit poll interval against a fake mint that pays in well under a second. The crown came from ranking every read bid, admitted or not.

## Decision

1. Terms cache. The arena bid terms are cached per page for 60 s with one shared in-flight read, refreshed in the background every 30 s while signed in, and warmed together with the wallet auction key on sign-in. A failed bid forgets the cache so the retry reads fresh terms.
2. Honest crown. Once admission facts have settled, a bidder's total counts only legs the chain admitted (kind 1449) that are neither refunded nor refused. Everything else is shown as pending. Only a positive admitted total can lead, set the price or be crowned. While admissions are still loading, the read positions are used unchanged so the page does not flash empty. Closed lots say "You won this lot." to a winning viewer, and "The chain did not confirm your bid before the lot closed." when a viewer's bid was never admitted.
3. Settle poll drops from 15 s to 5 s.
4. Deposit observation ramps at 500 ms then 1 s before falling back to the normal interval, so a fast mint is seen paid almost at once and slow mints are polled as before.
5. Kept as is: `created_at` stays a single clock reading per bid. The chain does no `created_at` staleness check, and for fixed-end lots the locktime does not depend on now, so re-reading the clock gains nothing.
6. No silent auto-funding. A real mint cannot be told apart from the fake mint in the client, so bids never pay invoices without the bidder. The fake-mint top-up is made fast instead (item 4).
7. Kept as is: an encrypted key still needs its password after a reload. A signed-out "Sign in to bid" control opens sign-in rather than sitting disabled.

Separately, the home hero regains its 30 px top gap, lost when the magazine stylesheet's `.mz-wrap { padding: 0 32px }` began loading after the zine styles.

## Consequences

- Repeat bids skip the terms read and key derivation; admission is noticed up to 10 s sooner.
- The lot page never shows an unadmitted bid as winning. A bid shows "pending" for the seconds between publish and admission; that is the truth, not a regression.
- Terms changed mid-lot are picked up within 30 s, or at once after a failed bid.
- Slightly more relay and mint reads in the first seconds of a bid, bounded by the ramp length.
