# ADR-0071: An outbid refund is claimed the moment it is signed

Status: accepted (2026-12-01)
Amends: ADR-0066 (instant bid feedback and the app refund courier)
Related: arena commit `ed19921` (facilitator keeps a 1451 whose anchor is not yet provable), arena ADR 0012 (proposed: validators carry out settlement again)

## Context

The chain marks every leg of a dethroned bid `outbid` in the block that admits the higher bid, and `outcomeDue` makes it refundable at once. The committee signs the refund (kind 1451) about 5 s later. With no facilitator running, the bidder's own app does the swap (`useArenaSettlementCourier`).

A live run on 2026-12-01 (bidder A outbid by bidder B on lot `merch-lightning-jumper-tpcgcp`) showed the refund signed 4.8 s after the outbid and **never claimed** while the tab stayed open. The trace showed three causes in the app:

1. **A fresh 1451 was dropped.** The courier checks a 1451's anchor against a chain tip it caches for 15 s. The coordinator anchors at its own, newer committed height, so a fresh signature looked "above the highest committed height" and was refused, and nothing retried it. The poll does not re-read a bid it has already inspected, so the refund waited for a page reload. The facilitator had the same bug and fixed it on 2026-11-24 (`ed19921`).
2. **A 15 s hold per move.** After any attempt, the same move could not be tried again for 15 s, and everything else fell back to the 60 s poll.
3. **A slow claim read.** `readArenaClaimFacts` read every query relay, one read after another: receipts, terms, tip, then the bid, the 1451 and the mint state for each move in turn. A bounded read over many relays also ends when the first relay is caught up, the failure `arenaParamsRelays` already documents for the terms read. Every sweep also re-read every move the wallet had already claimed. A bidder with about 30 past bids spent about 0.8 s per old move before reaching the fresh refund.

## Decision

1. **Early is not wrong.** `ArenaCommitteeSignatureError.aheadOfCommittedHeight` marks the one refusal that only means "not yet provable" (`isArenaCommitteeSignatureAheadOfTip`). The courier re-checks such a 1451 against a fresh tip at once. If it is still ahead, the courier keeps it and re-checks it on every live kind-1447, so it is claimed the moment its block is visible. A missing, mismatched or badly signed anchor is still dropped.
2. **No time hold.** The 15 s per-move floor is gone. At-most-once comes from an in-flight set (one claim per move at a time), the persisted `arena_receipt_claims_v1` record, and the mint refusing a second swap. A claim that did not move the money retries after 1.5 s, 3 s and 6 s, then the 60 s poll takes over (`arenaCourierPolicy.ts`).
3. **Claimed moves are not re-read.** A sweep skips moves the claim record holds or that are in flight.
4. **The claim reads the arena relays, in parallel.** `readArenaClaimFacts` reads `webArenaRelays()` (the instance relay when there is one), the same rule as the terms read. The receipts, terms and tip are read together. Each move's 1441 and 1451 are read together, with up to four moves at a time so a long sweep does not flood the relay or the mint, which rate-limits with HTTP 429.

## Consequences

- With the app open, an outbid refund is claimed within about a block of its signature, instead of after the next 60 s poll or a reload.
- With the app closed, nothing changes: the refund waits for the facilitator, the next visit, or validator-run settlement (arena ADR 0012, Reckless PR #144).
- PR #144 adds a 20 s validator-first grace before the app swaps. That grace should apply only once the validators actually carry out refunds; until then it would add 20 s to every refund.
- Tests: `arenaCommitteeSignatureRead.test.ts` (early versus wrong), `arenaCourierPolicy.test.ts` (retry ladder, sweep selection).

## Amendment (2026-12-01): the chain head is the highest roster commitment

Measured after the first release: a refund 1451 for height 23826 arrived at 02:17:25, all four validators had published their 23826 kind-1447 by 02:17:30, yet the claim only ran at 02:17:38 (the third retry) and the sats landed at +26.1 s after the outbid.

Cause: both the courier and the claim read took the chain head from `kinds: [1447], limit: 1`, the newest event by `created_at`. Each validator publishes its own 1447 for every block and they land out of order, so the newest event was often a lagging validator one height behind. The claim then refused the fresh 1451 as ahead of the chain and fell back to the retry ladder.

Decision: a tip read asks for the last `ARENA_TIP_READ_LIMIT` (16) commitments and takes the highest anchored height among those authored by the committed roster (`highestArenaCommitment`). A commitment from outside the roster cannot raise the head. The courier's cached head only moves forward.

## Amendment (2026-12-01): a claim of known moves does not wait on kind-wide scans

Measured after the head fix: the anchor was on the relay before the 1451, yet the claim's first round took 8 s. Its receipts read (`kinds: [1443, 1444], limit: 200`) and terms read (`kinds: [1448]`) each returned zero events but took 8–20 s to end while the relay was busy with a block; tag and id reads answered in about 0.4 s at the same moment. The per-move reads only started when the 8 s deadline cut the slow pair off.

Decision: a claim given move hints reads receipts by `#bid` for those bids only, and may reuse the chain's terms read within the last 30 s. The background sweep without hints keeps the kind-wide receipt read and always reads the terms fresh, so a receipt or a regenerated group key is still seen within one sweep.

## Amendment (2026-12-01): the terms read asks for the newest 16

Measured after the scan fix: the terms read alone still took 6.6 s on a page's first claim. The read had no limit, and the validators republish the same terms every few minutes, so the relay sent its cap of 500 kind-1448s (one group key across all of them) and the browser verified every signature. With a limit the same read takes about 80 ms. `readArenaParams` now asks for `ARENA_PARAMS_READ_LIMIT` (16), four rounds from four validators. The selection still keeps the newest anchored reading. This also shortens every bid, which reads the terms fresh.

## Amendment (2026-12-01): a claim of known moves gives the receipt read 1.5 s

Measured after the terms fix: the `#bid` receipt read for one bid took 8.2 s with zero results while a block landed (0.3 s idle), because the relay filters every receipt ever published for that tag. A claim with move hints now gives that read 1.5 s (`ARENA_CLAIM_RECEIPT_HINT_DEADLINE_MS`). A receipt missed there is harmless: the mint refuses a second swap and the claim restores a swap someone else made (ADR-0072). The background sweep keeps the full 8 s deadline and the full receipt read.

## Amendment (2026-12-01): one chain-tip read at a time

Measured after the receipt deadline: the relay itself was the bottleneck while a block landed (the refund's own 1451 read took 6.0 s), and the page added to it with about 20 concurrent `kinds: [1447], limit: 16` reads in 10 s, one per past bid the courier re-checked with a stale tip. Concurrent tip reads now share one request. A caller that joins a read already in flight may miss a 1447 published a moment later; the live 1447 subscription re-checks every pending 1451 when it lands.
