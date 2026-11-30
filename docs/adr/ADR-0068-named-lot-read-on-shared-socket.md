# ADR-0068: A named lot reads over the shared socket

Status: Accepted (2026-11-30)

## Context

ADR-0036 gave our own relay a second, `bulk` socket so the whole-arena answer would not hold up small first-screen reads. The lot page used it too. Chrome opens WebSockets to one host one at a time, so a cold lot page opened three sockets to `relay.reckless.plebeian.app` in sequence: NDK's, applesauce's shared one, then bulk. Each handshake took 330–740 ms.

Measured 2026-11-30 with the WebSocket timeline instrumented:

- The shared socket opened at 2.02 s and carried the 1448 params read.
- The bulk socket opened at 2.37 s and only then sent the lot's 1440 REQ.
- The lot showed at 2.51 s.

## Decision

`createWebArenaAuctionRead` takes `sharedSocket`. A named lot (`d !== null`) sets it, so its main read, its follow-ups and the deadline's connect check all use the shared lane. The whole-arena index keeps `bulk`.

## Consequences

- The lot's REQ goes out as soon as the shared socket opens, alongside the params read, without waiting for a third handshake.
- The lot page opens one socket fewer to our relay.
- The lot's live subscription shares a socket with the app's other small reads. Its answer is a few events, which is the load the shared lane was kept for.
