# ADR-0064: The Bid Locktime Counts From the End the Chain Named

## Status

Accepted

## Date

2026-11-30

## Related

- ADR-0063 (snappy, honest bids)
- `sdk/commerce/auctions/arena/surfaces.ts` (`auctionEndsAt`, `auctionCreateAdmitEndsAt`, `endSourceOf`)
- `sdk/commerce/auctions/arena/arenaBidFund.ts` (locktime floor headroom)
- `sdk/commerce/auctions/arena/arenaBidFunding.ts` (`arenaBidLocktimeFloor`)
- `sdk/commerce/auctions/arena/arenaCreateAdmitFixture.ts`

## Context

On 2026-11-30 three of four live bids on fresh fixed-close merch lots were never admitted and never refused. The relay stored each bid, its escrow proofs were unspent at the mint, and its lock matched the one admitted bid. The difference was one second:

| Lot                        | Chain `end_time` | Bid locktime | Locktime − end |
| -------------------------- | ---------------- | ------------ | -------------- |
| Admitted bids (house bots) | 1796069902       | 1796070817   | 915            |
| Nonce Divining Rod         | 1796069288       | 1796070202   | 914            |
| Cashu Nut Bank             | 1796069586       | 1796070500   | 914            |

The chain's floor is `end + settlement_safety (900) + bid_to_consensus_latency (15)`, measured against the end it set when it admitted the create. It counts the duration from that block's time, which can be a second or more after the create's `created_at`. For a lot with no anti-snipe extension, the app read its end as `created_at + durationSec` and ignored the `end_time` in `arena.createadmit.v1`. When the block landed a second later, every lock was one second short. The chain's `CheckTx` refuses that before the mempool (`locktime too early`), so no refusal fact is ever published and the bid just sits as pending.

## Decision

1. A lot's end is, in order: the latest committed end (`arena.lot.v1`), the `end_time` the chain named in `arena.createadmit.v1`, and only then the create-derived end. An end the chain named is reported as `committed`.
2. When the funding has only a create-derived end, the locktime floor adds one `bid_to_consensus_latency` of headroom. Locking too long only delays a refund by seconds. Locking one second too short loses the bid without a word.
3. The test fixture for create admissions now derives `end_time` from the create, so tests can no longer pass with an end the chain would never name.

## Consequences

- Bids on fixed lots lock against the chain's own end and are admitted.
- The countdown can show a lot's end a second later than before. That is the end the chain enforces.
- A lot read before its createadmit arrives cannot be bid on anyway (it is not followed), so the headroom in item 2 is a backstop.
- The chain still drops a bad lock silently at `CheckTx`. A chain-side refusal fact for `CheckTx` failures would turn the next mismatch of this kind into a visible error. That is for the validator work, not this app.
