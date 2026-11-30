# ADR-0065: Arena traffic on the instance relay, and a bid that hears its own verdict

Status: Accepted (2026-11-30)

## Context

Measured live on 2026-11-30, signed out and signed in, on a lot page:

- The lot read, the bid publish and the terms read went to every query relay:
  the instance relay plus relay.minibits.cash, offchain.pub and
  nostr.bitcoiner.social. Only the instance relay stores arena kinds. Every
  bid was acknowledged by 1 of 4 relays, and each lot page opened four
  sockets and 46–54 REQs in its first 12 s.
- One bid was admitted by the chain 5 s after signing but showed on the page
  only after more than 60 s. The page learnt about admissions only from the
  lot read, and the bid panel's settle poll tore down and reopened that whole
  read every 5 s.
- The first bid after sign-in showed its invoice after 6 s. Coco, the escrow
  mint's keysets and the balances were brought up on the click, not at
  sign-in, and a balance store that was still empty asked for a Lightning
  top-up the ecash balance already covered.
- A signed-in bidder's win monitor re-read every lot they had ever bid on,
  every 20 s, and fell back to all query relays for any lot without a
  verdict. The win prompt also held a live read of a finished lot.

The kind-1448 terms read already follows the rule "the instance relay alone
when there is one" (`arenaParamsRelays`), for the same reason.

## Decision

1. **Arena relays.** A named lot's read, the bid publish, the terms read and
   the bid's verdict watch use `webArenaRelays()`: the instance relay alone
   when there is one, the query relays otherwise. The whole-arena index read
   keeps the query set for discovery.
2. **The bid hears its own verdict.** While a published bid is unsettled the
   bid host holds one live subscription for `{kinds:[1449,1450], '#e':[bid id]}`
   on the arena relays. Any event asks the host for one fresh read. The settle
   poll stays as the backstop, at 10 s instead of 5 s, because each reopen
   restarts the whole lot read.
3. **Warm the wallet at sign-in.** The bid host brings Coco up, makes the
   auction spend key, registers the escrow mint and reads the balances as soon
   as the bidder is signed in. Before asking for a top-up the click reads the
   balances once more, so ecash that covers the bid is spent, not topped up.
4. **Finished lots stay quiet.** The win monitor skips a lot whose verdict it
   has read for 10 minutes; that lot's own verdict subscription wakes it at
   once. Its wide fallback runs only when there is no instance relay. The win
   prompt reads its lot once (`live: false`).

## Consequences

- A lot page dials one relay instead of four for arena data; a bid reports
  "1 of 1 relays" on a normal deployment.
- Admission appears about as fast as the chain publishes it, not on the next
  poll.
- A deployment without an instance relay behaves as before.
- When the four new Plebeian nodes join, each reads and writes its own
  instance relay, which is where its validators publish. A lot that lives only
  on another instance's relay is found through the index read, not the lot
  read; cross-instance lots are a later decision.
