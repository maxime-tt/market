# Relay monitor

The relay monitor checks our public read relays every 15 minutes from the server. The owner can then let it pick the best ones. The design is in [ADR-0035](adr/ADR-0035-relay-performance-monitor.md).

Browsers send nothing. Every check comes from our server.

## What it does

Each run, for every relay on our lists, it:

1. Opens a WebSocket and times it.
2. Asks for one event and times the answer (`EOSE`).
3. Closes the socket.

It keeps 7 days of results and writes a summary that the server serves at `/api/relay-health`.

## The admin page

Open **Dashboard › App Settings › Relays**. Owners and admins can view it; only the owner can change it.

- **In use now** shows what browsers get as public read relays. Our own relay is always added.
- **How to pick** has three modes:
  - **Manual:** the list from App Miscellaneous (the default).
  - **Best performers:** the top N by 24 h uptime, then answer time.
  - **Uptime threshold:** every relay at or above X % over 24 h.
- **Measurements** has uptime over 24 h and 7 days, median connect and answer times, and the last check. Pin a relay to always use it, or ban it to never use it.

Both automatic modes:

- use at most 6 relays, pins included
- skip naughty-list relays
- wait for 2 hours of checks before picking a new relay
- don't drop a relay over one bad check

If there's nothing to go on, the manual list is used.

## Install on a server

These steps assume the Reckless layout: the app in `/home/deployer/reckless`, settings in `/home/deployer/reckless.env`.

1. Tell the probe where to keep its files, and which relay gets its signed results (use our own relay only):

   ```
   cat >> /home/deployer/reckless.env <<'ENV'
   RELAY_HEALTH_FILE=/home/deployer/reckless-data/relay-health.json
   RELAY_PROBE_PUBLISH_RELAY=ws://127.0.0.1:3334
   ENV
   ```

2. Install and start the timer:

   ```
   sudo cp /home/deployer/reckless/scripts/ops/relay-probe.service /home/deployer/reckless/scripts/ops/relay-probe.timer /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now relay-probe.timer && sudo systemctl start relay-probe.service
   ```

3. Restart the app so it reads the new setting, then check:

   ```
   journalctl -u relay-probe.service -n 5 --no-pager
   curl -s http://127.0.0.1:3001/api/relay-health | head -c 300
   ```

## Files

All of these sit beside `RELAY_HEALTH_FILE`:

| File                        | What it holds                                       |
| --------------------------- | --------------------------------------------------- |
| `relay-health.json`         | The summary the page reads                          |
| `relay-probe-samples.jsonl` | One line per check, 7 days                          |
| `relay-monitor.key`         | The monitor's own key (mode 600); made on first run |

## Signed results

With `RELAY_PROBE_PUBLISH_RELAY` set, the monitor signs its results with its own key and publishes them as [NIP-66](https://github.com/nostr-protocol/nips/blob/master/66.md) events:

- kind 10166: who it is and what it checks
- kind 30166: one per relay that answered, with `rtt-open`, `rtt-read`, `uptime-24h` and `uptime-7d`

The page shows the monitor's npub, so anyone can check what we measured.
