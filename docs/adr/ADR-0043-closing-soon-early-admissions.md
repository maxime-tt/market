# ADR-0043: Closing Soon Early Admissions

## Status

Accepted

## Date

2026-11-22

## Related

- `platform/web/storefront/auctionListRead.ts`: `earlyAdmissionIds`, `collectAuctionListRead`
- `platform/web/auctions/relay/arenaAuctionRead.ts`: `missingCreateAdmissions`, `ArenaRelayOpenOptions.targeted`, `createWebArenaAuctionRead`
- `platform/web/storefront/MagazineBlockSlots.tsx`: `ClosingPicksSlot`
- ADR-0038 (home data first): the own-relay-first hold this builds on

## Context

On a phone-speed line, Closing soon showed up 2.7 to 4.9 s after the auctions
grid, even though both use the same read.

The two blocks filter differently. Closing soon (`selectAuctionList`) lists only
lots the chain accepted, meaning lots that have a create-admission (kind 1449,
`arena.createadmit.v1`). The auctions grid in auto mode lists every lot in
`snapshot.auctions` with no such check.

Our relay answers the arena REQ one filter at a time. Measured on a cold load:

| Filter           | Events | Size   | Arrives      |
| ---------------- | ------ | ------ | ------------ |
| 1440 (lots)      | 45     | 44 KB  | 6.2 to 8.2 s |
| 1449 (limit 200) | 200    | 211 KB | from 8.4 s   |

The 1449 window mixes lot states, create-admissions and bid admissions, so the
few admissions Closing soon needs come after about 255 KB of lots and other
1449 events.

We tried and dropped two other approaches:

- **Ask for 1449 first.** The page showed "Nothing on the block" in 5 of 5 runs,
  because the lots now arrived last.
- **Ask for the admissions early on the same socket.** The answer queued behind
  the bulk download and arrived at about 14 s.

While measuring, we also found that `missingCreateAdmissions` never finished
early. The web relay stream stays open after its caught-up marker (it's a live
read), and the loop never stopped at that marker. So every call waited out its
full deadline, including the existing end-of-read call on the home and lot
pages.

## Decision

1. **Ask early for only what Closing soon can show.** As lots arrive,
   `earlyAdmissionIds` picks the first 8 in Closing soon's order (open lots by
   soonest end, then the rest). It skips lots that already have an admission or
   that we already asked about. 8 is the editor's cap for `closingLimit`. The
   read then requests their create-admissions by `#e`.
2. **Send it on the small-reads socket.** `missingCreateAdmissions` marks its
   REQ `targeted: true`. For our relay, `createWebArenaAuctionRead` sends
   targeted reads on the `shared` lane, not the bulk socket, so they don't queue
   behind the bulk download. A targeted read doesn't open the public-relay gate;
   only the main read does. We added a separate flag because `bounded` is also
   used by full reads, so it can't decide which socket to use.
3. **Show each relay's answer as it lands.** A new `onRelayAnswer` callback
   passes along each relay's answer as soon as that relay finishes. Closing soon
   shows our relay's answer without waiting for the public relays.
4. **A relay that caught up has answered.** `missingCreateAdmissions` stops
   reading a relay at its caught-up marker.
5. **Correctness stays with the end step.** Early asks are cancelled when the
   main read finishes. The existing end-of-read step still asks for every
   admission that's still missing, so the final list is the same as before.

## Results

Local production build against the live relays, phone-speed line (150 ms
latency, 200 KB/s down, 4x CPU slowdown), 5 runs each, alternating:

| Measure                     | Before (main) | After           |
| --------------------------- | ------------- | --------------- |
| Closing soon visible        | 8.7 to 10.8 s | 5.9 to 6.7 s    |
| Gap after the auctions grid | 2.7 to 4.9 s  | 0 to 0.7 s      |
| Featured products           | 6.5 to 7.6 s  | 6.7 to 7.2 s    |
| Final Closing soon rows     | 5 lots        | the same 5 lots |

## Consequences

- Closing soon now appears with the auctions grid or just after it.
- One extra small REQ per batch of new candidate lots, two on a typical home
  load. Each is a few KB on the small-reads socket.
- Every `missingCreateAdmissions` call now returns once relays catch up instead
  of at its deadline. That also helps the home and lot pages' end-of-read step.

## Not done

- **The auctions grid doesn't check admissions.** In auto mode it lists lots the
  chain hasn't accepted, but Closing soon doesn't. Whether the grid should check
  too is @maxime-tt's call.
- **Tag create-admissions so they can be requested on their own.** If validators
  added a tag (or used their own kind) for create-admissions, the arena REQ could
  ask for them without lot states and bid admissions. That would roughly halve
  the 1449 download. It's a protocol change, so it's @maxime-tt's call.
