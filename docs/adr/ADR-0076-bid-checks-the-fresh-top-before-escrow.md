# ADR-0076: A bid checks the chain's current top before its escrow locks

Status: Accepted (2026-12-01)

## Context

Live test on lot `merch-orange-pill-pillow-tpd3bl`, 2026-12-01:

- 10:20:11: bidder `0e2f9ac8` bid 2045 sats (the starting bid). All four validators admitted it at height 25071 (kind 1449, `arena.bidadmit.v1`) by 10:20:19.
- 10:21:40: bidder `62961440` bid 2045 sats as well. Their page still offered the starting bid, 81 s after the first bid was admitted, so its read was stale.
- The chain requires a resulting position of at least `top + max(1, ceil(top × bps / 10000))` (`chain/app.go`, 200 bps by default). A tie fails that rule at `CheckTx`, and a bid refused at admission is never recorded and never answered with a kind 1450 (owner ruling `notes/DECISION-2026-11-18-refused-bids-are-not-committed.md`).
- The second bidder's escrow was locked and the bid was published, then the panel said "waiting for the chain to confirm it" until the lot closed.

Reproduced on `merch-satoshi-sock-tpd40p` with two test bidders: a bid that only ties the admitted top waits until the close, with its sats in escrow.

The pre-send check (`checkArenaBid`) already applies the chain's rule. It is only as fresh as the page's read, and a page whose live read has fallen behind lets a tie through.

## Decision

Just before the escrow locks, the bid controller reads the lot's kind-1449 events from the arena relays once (`#auction` = the lot coordinate, 2.5 s deadline), parses them with the existing `readArenaBidAdmits`, and merges the bid admissions into the model (`withFreshArenaAdmissions`):

- The admissions map gains every admission the page had not read.
- `topBidTotal` becomes the greater of the page's top and the position of the latest admission (greatest height, then greatest position). A fresh read can raise the floor and never lowers it.
- The same `checkArenaBid` runs on the merged model. If it now refuses, nothing is locked and nothing is published. The panel says the top moved, names the new minimum, and asks the host for a fresh read so the ladder updates.
- The merged model is also what `publishArenaBid` checks, so the publish agrees with the pre-check.
- The read runs alongside the wallet's spend-key check, so it adds no extra round trip in the common case.
- If the read fails or times out, the bid proceeds on the page's own check, as before. A relay problem never blocks a bid outright.

No validator roster is applied, the same as the page's own read of these facts (`arenaRead.ts`). A forged admission can at most raise the floor a bidder sees; it cannot move money.

## Consequences

- A tie with, or a bid below, an admitted top is stopped before any sats are locked, however stale the page is.
- Two bidders who press at the same instant can still tie: neither bid has been admitted when the other checks. Closing that needs the chain to answer a refused bid, or the panel to conclude a tie from the admission of the other bid. That is separate work.
- Bids that are still waiting for admission are not counted. They may never be admitted, and counting them would ask for more sats than the chain does.
