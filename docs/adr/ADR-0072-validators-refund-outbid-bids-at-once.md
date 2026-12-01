# ADR-0072: Validators refund every outbid bid at once (LAUNCH BLOCKER)

Status: Accepted by the owner (2026-12-01); chain side awaiting @maxime-tt. Numbered 0072 because 0070 and 0071 were taken on main the same day.
Related: ADR-0071 (the app claims an outbid refund the moment it is signed). **Launch blocker** for Plebeian Market auctions.
Decision owner: @ChiefmonkeyArt. Chain change: @maxime-tt reviews it, because it lands in his repository.
Restores: arena ADR 0009 "Validators push every settlement" (accepted 2026-11-12, never superseded on this point).
Corrects: ADR-0066 ("Refunds still happen at close").

## Decision

**The validators carry out refunds themselves, as they did in v0.5.0.** There is no separate settlement service.

- When a bidder loses the lead, the validators sign the refund, swap the escrow at the mint and record it on chain.
- Every sat the bidder had locked on that lot is back in their Cashu wallet within seconds. This happens while the lot is still open, including during anti-snipe extensions, with no click and no browser needed.
- The current state, where refunds wait until the lot closes, is a mistake. It goes back to the way it was.

## What we mean by a bidding war

A bidding war is the end of an auction. Two or more bidders keep beating each
other, each bid extends the clock (anti-snipe), and the lot runs on, bid after
bid, for as long as they are willing to go. That is the spectacle the arena is
built for.

## Why it is a launch blocker

When a bidder is outbid, their position on the lot resets to 0
(`sdk/commerce/auctions/arena/bidRules.ts`), so their next bid locks the full
amount again. If the old escrow only comes back at close, the sats a bidder has
locked grow with every rebid:

| Your bid no. | Your bid | You have locked (refunds at close) | You have locked (instant refunds) |
|---|---|---|---|
| 1 | 10,000 sats | 10,000 | 10,000 |
| 2 | 12,000 sats | 22,000 | 12,000 |
| 3 | 14,000 sats | 36,000 | 14,000 |
| 5 | 18,000 sats | 70,000 | 18,000 |
| 10 | 28,000 sats | 190,000 | 28,000 |

Nobody locks 5x to 10x the price of a hat to win it. Refunds at close make a
bidding war impossible: the winner is whoever has the most idle sats, not
whoever wants the lot most. With instant refunds, a bidder only ever needs the
sats for their current bid.

## What changed, and why it was a mistake

1. **12 Nov, v0.5.0 (`b44247d` / `013149d`), arena ADR 0009, accepted by the owner.** The validators moved every escrow themselves "the moment a block makes a move due… refund: an outbid, lost or late bid goes back to the bidder's wallet key". Reckless's live test from 19 Nov (`live-lifecycle.test.ts:439`) asserts "a leader change refunds the old leader at once, not at close".
2. **24 Nov, `97433ad` "chain: autonomous settlement coordinator, kinds 1451/1452"**, in maxime-tt/plebeian-arena-auctions.
   - This commit deleted the validators' settler (`chain/settler.go`): "No mint call in this path".
   - The validators kept signing refunds (kind 1451), but carrying them out moved to a separate facilitator service.
   - ADR 0009 was never superseded on this point.
3. **24 to 27 Nov.** The facilitator was not running. Reckless's own code records that "nothing settled" in that window. As a stopgap, each bidder's app became its own courier (ADR-0066), but it only works while that bidder has a tab open.
4. **30 Nov, ADR-0066.** It described the result as "Refunds still happen at close… @maxime-tt's call". That was a wrong reading of the cause, not a decision.

The chain's rule never changed. `chain/settle.go outcomeDue` still makes a leg
refundable "once the bid is outbid, lost or void". What went missing was the
validators carrying out the refund.

## Evidence (live, wss://relay.reckless.plebeian.app, read 2026-12-01)

The sample was 500 refunds from the auction simulator's bot accounts, on 30 Nov between 17:36 and 00:01 UTC.

| Step | When |
|---|---|
| Bid is outbid | t = 0 |
| Validators sign the refund (1451) | **median 5 s** after outbid. 351 of 363 were signed before the lot ended. |
| Refund carried out (1452) | **median 18 s after the lot ended**. Only 2 of 359 happened before the end. |
| Refund receipt (1443) | median 25 s after the end. 0 of 500 arrived before the end. |
| Who carried it out | Every one was done by a bidder's own app. The facilitator did none. |

332 bids were beaten more than 2 minutes before their lot ended, and none came
back before the end.

## The change

### Chain (branch `fix/validator-run-refunds` on ChiefmonkeyArt/plebeian-arena-auctions, commits `9ae3e53` + `ddd617d`, release v0.5.4, arena ADR 0012; for @maxime-tt to merge into maxime-tt/plebeian-arena-auctions)

One chain for all auctions stays (owner, 2026-12-01). The README, KINDS.md, PROTOCOL.md §5 and the release note are updated to match.

- **`chain/settlement_execute.go` (new).** The validator carries out the swap itself.
  - It uses the bid's own pre-signed refund (or settle) template, with a witness holding the bidder's pre-signature and the committee's FROST signature: the same 2-of-2 SIG_ALL spend as before.
  - It unblinds the mint's answer and checks each DLEQ proof.
  - It records the settle tx through its own CometBFT RPC.
  - If someone else already swapped the escrow, the mint's restore (NUT-09) gives back the same committed outputs and the validator still records the move.
- **`chain/node.go` settlement pass.** Every validator now runs it, with failover by rank.
  - Validators are ranked by pubkey. The first one signs and executes at once.
  - The validator at rank k takes over once a move has waited k × 5 s, so a dead validator delays a refund by seconds, not until close.
  - A failed relay publish no longer stops the money moving.
- **The validator stays an executor, not an author.** It builds no outputs and chooses no destination. `verifySettle` on every validator still checks every recorded proof against the committed template and destination, so the worst a broken validator can do is delay.
- **Tests (`chain/settlement_execute_test.go`).**
  - An outbid bid is refunded and recorded **while the lot is still open**.
  - The witness order is bidder, then committee.
  - A second executor recovers through restore and submits the identical tx.
  - A refused swap records nothing.
  - Rank 0 executes at once; rank 1 fails over after 5 s.
  - The full chain suite passes (`go test ./...`).

### Reckless (PlebeianApp/Reckless, branch `fix/instant-validator-refunds`)

- **`useArenaSettlementCourier.ts`: no click, and no waiting.** The app keeps ADR-0071's behaviour: it claims a refund the moment the 1451 is signed, so the validators and the app may both try. That is harmless, because the mint refuses a second swap and the claim recovers a swap someone else made (restore). The 20 s validator-first grace from the first draft is dropped: as ADR-0071 notes, it would slow every refund until the validators run this change. The wallet also listens for the validators' receipts (1443 refund, 1444 settle) on the user's bids and claims each one as it lands.
- **Refund notification.** A new `bid-refunded` feed item: "25,000 sats back in your wallet", with the body "Refunded from <lot>, ready to bid again" and a Bid again button. It files under Bids. Test: `platform/web/notifications/refundFeedItem.test.ts`.
- **ADR-0066** is corrected in place, and the live-lifecycle report note no longer says "refund due at close".
- **Type check:** no new errors. The notifications, wallet and arena suites show the same 4 failures as before this change.

### The facilitator

It is **no longer required**, and it is not deleted. It holds no keys, so anyone may still run one as an extra executor. A second executor is harmless: the mint refuses a second swap of the same proofs, and the chain records a move once.

## Acceptance test (launch gate)

Run on the live stack, **with every bidder's browser closed after they bid** and **the facilitator stopped**. Use three bidders and at least 10 anti-snipe extensions.

- Every beaten leg's refund receipt (1443) arrives within 15 s of being outbid, and always before the lot closes.
- With one validator stopped, it arrives within 20 s.
- No bidder ever has more locked than their current bid plus one bid in flight.
- When a bidder reopens the app, their wallet equals their starting balance minus what they won, with no click. Each refund shows as "N sats back in your wallet".
- Make this an opt-in live test: `scripts/auctions/live-bidding-war.test.ts`.

## Rollout

1. @maxime-tt reviews the chain PR. It touches the settlement pass only: no consensus, state format or event change, so no wipe is needed.
2. Merge both PRs, then deploy the chain binary to the four validators and the Reckless app. The deploy needs owner approval.
3. Run the acceptance test above and record the numbers in this ADR.

## Not in scope

- Who custodies the escrow (2-of-2 SIG_ALL, bidder plus committee), the FROST committee, the lock time and lot timing rules.
- Refund alerts in the Plebeian Signer extension. That is a separate signer release, which reads the same 1443 receipts.
