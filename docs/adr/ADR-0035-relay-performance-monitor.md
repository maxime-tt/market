# ADR-0035: Relay Performance Monitor

## Status

Accepted

## Date

2026-11-21

## Related

- ADR-0032 (relay health lists): the hand-measured reliable and naughty lists this builds on
- `sdk/config/relaySelection.ts`: ranking and selection, shared by server and dashboard
- `platform/server/relayProbe/`: the probe and its NIP-66 output
- `platform/server/http/relayHealth.ts`: `GET /api/relay-health`
- `platform/web/routes/_dashboard-layout/dashboard/app-settings/relays.tsx`: the admin page
- `docs/relay-monitor.md`: how to run it

## Context

ADR-0032 gave us a reliable list and a naughty list, measured by hand on one day. Relays change: a good one goes flaky, a slow one gets fixed. We want the instance to keep measuring and, if the owner asks, pick its public read relays from the results.

Two things we don't want:

- **Browser telemetry.** Visitors' browsers report nothing. All measuring happens on our server.
- **Probing on page load.** Probes cost time and sockets. Page load only reads the result.

## Decision

### The probe

A server job (`bun platform/server/relayProbe/run.ts`) runs every 15 minutes from a systemd timer. For each candidate relay it:

1. Opens a WebSocket (8 s timeout) and times it.
2. Sends one `REQ` for a single kind-0 event, and times the `EOSE`.
3. Closes the socket.

A sample counts as up when the `EOSE` arrives in time. Samples go to a JSON-lines file and are kept for 7 days.

Candidates are the reliable and naughty lists, the defaults, the zap relays, the owner's manual list and anything pinned or banned. Nothing else: the probe never goes looking for new relays.

After each run the probe writes `relay-health.json`: per relay uptime over 24 h and 7 days, median connect and answer times, the last result, and the current selection.

### Honest identity

The probe has its own key (`relay-monitor.key` beside the health file, made on first run). It publishes [NIP-66](https://github.com/nostr-protocol/nips/blob/master/66.md) events to **our own relay only**:

- one kind-10166 announcement (every 15 minutes, open and read checks, 8 s timeouts)
- one kind-30166 event per relay that answered, with `rtt-open`, `rtt-read`, and `uptime-24h` and `uptime-7d` (as fractions)

Anyone can see what we measured and who signed it. Publishing is off unless `RELAY_PROBE_PUBLISH_RELAY` is set.

### Selection

The owner picks one of three modes (stored as `relaySelection` in the app settings event):

| Mode               | Public read relays                           |
| ------------------ | -------------------------------------------- |
| `manual` (default) | The App Miscellaneous list, as before        |
| `top`              | The best N by 24 h uptime, then answer time  |
| `uptime`           | Every relay at or above X % uptime over 24 h |

Rules for both automatic modes:

- **Cap of 6.** Each relay is one more socket on every page load.
- **Pinned** relays are always in and count towards the cap.
- **Banned** relays are never in. Naughty-list relays (ADR-0032) are never in either.
- **General relays only.** Single-purpose relays on the reliable list (wallet connect, zap receipts, profile indexes, ContextVM) are marked `general: false`. They are probed and shown, but only picked if pinned.
- **Enough data:** a relay needs 8 samples (2 hours) before it can be picked.
- **Hysteresis.** A relay already in use stays while it ranks within N + 2 (`top`) or stays within 2 points of the threshold (`uptime`). The list doesn't flap on one bad probe.
- **Never empty.** If nothing qualifies, or the health file is missing or older than 2 hours, the manual list is used.

`/api/config` applies the selection when it serves `publicRelays`, so browsers pick it up on their next load. No client change is needed.

## Consequences

- The owner sees real numbers, hourly and daily, on Dashboard › App Settings › Relays.
- Setting changes apply at once; new measurements apply within 15 minutes.
- The reliable and naughty lists in code stay as they are. The naughty list still wins in the browser.
- Admins can view the page; only the owner can change the mode, since it lives in the owner-signed app settings like `publicRelays`.
- One small cost: about 30 short WebSockets from the server every 15 minutes.
