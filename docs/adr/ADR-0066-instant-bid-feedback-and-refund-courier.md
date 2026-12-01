# ADR-0066: Instant bid feedback, a stable lot read, and a refund courier that claims on the signature

Status: Accepted (2026-11-30)

## Context

Measured live on 2026-11-30 after ADR-0065:

- **The lot read started late.** On a lot page the lot's first REQ (kind 1440)
  went out at about 2.0 s and the lot showed at 2.2 s, although the arena relay
  was known at 0.5 s (`/api/config`). The relay list the read was keyed on was
  rebuilt when the app's relay-hosted config landed (about 1.6 s). Its value did
  not change, but its identity did, so the read was torn down and reopened. The
  teardown closed the socket the first read was still opening, and the second
  read paid a fresh handshake.
- **A swipe looked ignored.** Between the swipe and the read echoing the signed
  bid back (escrow lock, signing, relay round trip: about 2 s) the leaderboard
  did not move.
- **Hearing the verdict reopened the read.** The bid panel's direct watch on
  kinds 1449/1450 (ADR-0065) asked the host for a fresh read each time it heard
  the chain's word. The lot read is live and already asks for those facts, so
  this tore down a live subscription and paid a new REQ for an event the page
  was already receiving.
- **The refund courier walked every bid in sequence.** Each time a committee
  signature (kind 1451) arrived, the courier re-read up to 500 of the bidder's
  bids, then made two sequential 8 s-deadline reads per bid, and only then ran
  the claim. It also held two live subscriptions per bid, on every query relay.
- **A signed refund was invisible.** Between the committee signing a refund and
  the wallet swapping it back, the sats were in neither the balance nor any
  other line in the wallet.

## Decision

1. **The lot read is keyed on its relay set by value.** `useArenaLotRead` holds
   `relays` in a memo keyed on the joined URL list, so a replaced list with the
   same URLs does not restart the read.
2. **The viewer's bid shows as pending the moment they swipe.** While the
   submission is `locking`, `publishing` or `presumed` and the read does not
   hold that bid yet, its amount is added to the viewer's pending legs on the
   leaderboard (`withOptimisticViewerLeg`). Pending is never ranked
   (ADR-0063), so this claims nothing the chain has not said. When the read
   holds the bid, its own leg replaces the optimistic one.
3. **The verdict watch is a backstop, not a trigger.** Hearing a 1449/1450 for
   the bid starts a 1.5 s grace (`ARENA_BID_VERDICT_GRACE_MS`). If the bid is
   still unsettled when it ends, the host is asked for one fresh read. The
   10 s settle poll stays.
4. **The courier claims on the signature.** A live, verified 1451 goes straight
   to `walletOps.claimAuctionReceipts({ force: true, moves: [move] })`. The
   per-move attempt floor and the persisted claim record keep it at-most-once,
   as before. The sweep reads the 1451/1452 facts for bids it has not read
   before in batches of 100 bids, in parallel. Live watches are one pair per
   100 bids. All courier traffic uses the arena relays (ADR-0065).
5. **The wallet shows sats returning.** The courier records each signed,
   unclaimed refund with its escrow's own amount in `arenaReturningStore`. The
   wallet panel shows the total under the balance as "returning from auction
   escrow". The total is never added to the balance and nothing spends from it.
   It clears when the claim record holds the refund, and on sign-out.

## Consequences

- The lot's first REQ goes out on the socket opened for it, without the
  restart.
- A swipe changes the board in the same frame.
- A refund is claimed as soon as the committee signs it, instead of after a
  walk over every bid. ~~Refunds still happen at close: refunding an outbid
  bidder mid-auction needs the chain to let a bidder leave a lot, which is
  @maxime-tt's call.~~ **Corrected by ADR-0070:** the chain has always made an
  outbid leg refundable at once; refunds only landed at close because, after
  2026-11-24, no always-on executor carried out the signed refunds. ADR-0070
  puts that back in the validators' hands.
- The courier holds about 2 REQs per 100 bids instead of 2 per bid.
