# ADR-0032: Relay Health, Stuck Handshakes and the Naughty List

## Status

Accepted

## Date

2026-11-20

## Related

- `sdk/config/relayHealth.ts`: `RELIABLE_RELAYS`, `NAUGHTY_RELAYS` and `withoutNaughtyRelays`
- `platform/web/relays/socketGuard.ts`: the connect timeout and dead-relay tracking
- `sdk/core/relay-policy.ts`: read and zap relay sets drop naughty relays
- `platform/web/ndk/ndkStore.ts`: `isRelayAllowed`, NDK `relayConnectionFilter`, the zap NDK on demand
- `platform/web/applesauceIo.ts`: applesauce reads and writes skip naughty and dead relays
- `docs/relay-configuration.md`: how the lists are measured and updated

## Context

A visitor using Brave on Linux saw products load but no auctions, for hours, and nothing helped: clearing site data, unregistering workers, turning off extensions, turning off Shields. A private window worked. Restarting Brave fixed it.

Browsers let only one WebSocket handshake per server address wait at a time (RFC 6455 §4.1). Our site and our relay share one address. One handshake that never answered held every later socket to that address. The page had no error to show, because none of our relay clients (NDK, applesauce, nostr-tools) closes a socket that is still connecting.

The page also opened about 24 sockets to 13 relays on first load. Some of them never work: `sendit.nosflare.com` refuses reads, and `relay.nostr.net` and `relay.nsec.app` never open. `relay.damus.io` fails two times in three. Each failure was retried and reconnected.

## Decision

- **Measured lists.** `RELIABLE_RELAYS` and `NAUGHTY_RELAYS` live in `sdk/config/relayHealth.ts`, each entry with a note and the date of its probe. Defaults (`DEFAULT_PUBLIC_RELAYS`, `ZAP_RELAYS`, `DEFAULT_NIP46_RELAYS`) are drawn only from the reliable list. A test fails if a default is naughty.
- **Naughty relays are never opened.** The relay policy drops them from every read and zap set. NDK's `relayConnectionFilter` refuses them, which also covers relays from a user's relay list or outbox discovery. Applesauce reads and writes skip them. The app relay is always allowed.
- **Handshakes time out.** At boot, before any relay client starts, the page wraps the global `WebSocket` once. A socket that hasn't opened within 8 seconds is closed. That frees the browser's slot for the address and gives the library its normal close event.
- **Dead relays are dropped.** A relay that fails three times in a row without opening is marked dead for 15 minutes, and the mark is saved in localStorage (`plebeian_dead_relays`). NDK removes it from both pools, and applesauce stops sending it requests. One successful open clears the count. The app relay is never marked dead.
- **The zap NDK connects on demand.** It used to open its own sockets to every zap relay on every page load. The payment flow now connects it when it starts watching for a zap receipt.
- **NDK deprecation.** Subscriptions pass `relaySet` in `opts`, not as the third argument (removed in NDK 2.14).

## Consequences

- Fewer sockets on every load, no retry loops to relays that never answer, and a stuck handshake can block a relay for at most 8 seconds instead of until the browser restarts.
- A relay we dropped won't receive our reads or writes. Writes on public instances fan out to fewer relays.
- The lists go stale. Re-run the probe in `docs/relay-configuration.md` before trusting them, and move relays between lists with a fresh date.
- The guard wraps a browser global. It is a subclass, so `instanceof WebSocket` and the readyState constants still work. It is installed once and is idempotent.
