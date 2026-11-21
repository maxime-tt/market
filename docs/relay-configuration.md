# Relay Configuration

This document describes how the Plebeian Market application connects to Nostr relays based on the deployment environment.

## Overview

The application supports three deployment stages, each with different relay behavior:

| Stage           | Main Relay                            | Default Relays | Behavior                            |
| --------------- | ------------------------------------- | -------------- | ----------------------------------- |
| **Production**  | `wss://relay.plebeian.market`         | ✅             | Read & write to all                 |
| **Staging**     | `wss://relay.staging.plebeian.market` | ✅             | Read all, **write only to staging** |
| **Development** | `ws://localhost:10547`                | Configurable   | See below                           |

## Architecture

```mermaid
flowchart TB
    subgraph Config["Configuration"]
        ENV[/Environment Variables/]
        API["/api/config endpoint"]
        ENV --> API
    end

    subgraph Stages["Deployment Stages"]
        PROD[Production]
        STAGING[Staging]
        DEV[Development]
    end

    API --> PROD
    API --> STAGING
    API --> DEV

    subgraph Production
        PROD_MAIN["wss://relay.plebeian.market"]
        PROD_DEFAULT["Default Public Relays"]
        PROD --> PROD_MAIN
        PROD --> PROD_DEFAULT
    end

    subgraph Staging
        STG_MAIN["wss://relay.staging.plebeian.market"]
        STG_DEFAULT["Default Public Relays"]
        STAGING --> STG_MAIN
        STAGING --> STG_DEFAULT
    end

    subgraph Development
        DEV_MAIN["ws://localhost:10547"]
        DEV_DEFAULT["Default Public Relays (optional)"]
        DEV --> DEV_MAIN
        DEV --> DEV_DEFAULT
    end
```

## Relay Connection Flow

```mermaid
sequenceDiagram
    participant App as Application
    participant Config as Config Store
    participant NDK as NDK Store
    participant Relays as Nostr Relays

    App->>Config: Fetch /api/config
    Config-->>App: { appRelay, stage, ... }
    App->>NDK: initialize()
    NDK->>NDK: getRelayUrls(stage)

    alt Development + LOCAL_RELAY_ONLY=true
        NDK->>Relays: Connect to localhost only
    else Development + LOCAL_RELAY_ONLY=false
        NDK->>Relays: Connect to localhost + defaults
    else Production or Staging
        NDK->>Relays: Connect to main + defaults
    end

    Relays-->>NDK: Connected
```

## Staging Write Restriction

Staging has special behavior: it reads from all connected relays but **only writes to the staging relay**. This prevents staging data from polluting production relays.

```mermaid
flowchart LR
    subgraph Staging["Staging Environment"]
        APP[Application]
    end

    subgraph ReadRelays["READ from All"]
        R1["relay.staging.plebeian.market"]
        R2["relay.nostr.band"]
        R3["nos.lol"]
        R4["relay.damus.io"]
        R5["...other defaults"]
    end

    subgraph WriteRelay["WRITE to Staging Only"]
        W1["relay.staging.plebeian.market"]
    end

    APP -->|"subscribe()"| R1
    APP -->|"subscribe()"| R2
    APP -->|"subscribe()"| R3
    APP -->|"subscribe()"| R4
    APP -->|"subscribe()"| R5

    APP -->|"publish()"| W1
```

> [!IMPORTANT]
> The **outbox model is disabled** for staging. This prevents NDK from automatically discovering user relay lists and publishing to them, ensuring all writes go only to the staging relay.

## Development Mode

Development mode supports two configurations via the `LOCAL_RELAY_ONLY` environment variable:

```mermaid
flowchart TB
    DEV[Development Mode]

    DEV --> CHECK{LOCAL_RELAY_ONLY?}

    CHECK -->|true| LOCAL["Connect to localhost only<br/>ws://localhost:10547"]
    CHECK -->|false| FULL["Connect to localhost + default relays"]

    LOCAL --> ISOLATED["Isolated testing<br/>No external network"]
    FULL --> INTEGRATED["Integrated testing<br/>Read from public network"]
```

### When to use each mode

| Mode                     | Use Case                                      |
| ------------------------ | --------------------------------------------- |
| `LOCAL_RELAY_ONLY=true`  | Isolated testing, no internet, fast iteration |
| `LOCAL_RELAY_ONLY=false` | Testing with real data, integration testing   |

## Configuration Files

### Environment Variables

```bash
# Development (local)
NODE_ENV=development
APP_RELAY_URL=ws://localhost:10547
LOCAL_RELAY_ONLY=true  # Set to 'false' to include default relays

# Staging
NODE_ENV=staging
APP_RELAY_URL=wss://relay.staging.plebeian.market

# Production
NODE_ENV=production
APP_RELAY_URL=wss://relay.plebeian.market
```

## Default Public Relays

These relays are used in addition to the main relay (unless `LOCAL_RELAY_ONLY=true` in development):

- `wss://nos.lol`
- `wss://relay.primal.net`
- `wss://nostr.mom`
- `wss://relay.minibits.cash`

Instances can set their own with `INSTANCE_PUBLIC_RELAYS`. Naughty relays are dropped from any list, yours included.

## Reliable and naughty relays

`sdk/config/relayHealth.ts` keeps two measured lists (ADR-0032):

- **Reliable**: answered every probe from two networks, quickly. Defaults come only from here.
- **Naughty**: never opened, refused reads, or failed most probes. The app never connects to them, wherever they come from. Your app relay is always allowed.

On top of that, the browser closes any relay socket that hasn't opened in 8 seconds, and skips a relay for 15 minutes after three failures in a row.

To re-check the lists, probe each relay three times and look for `ok 3/3` with a quick EOSE:

```bash
for r in wss://nos.lol wss://relay.damus.io; do echo "$r"; for i in 1 2 3; do timeout 8 websocat -n1 "$r" <<< '["REQ","p",{"kinds":[1],"limit":1}]' >/dev/null && echo ok || echo fail; done; done
```

Move a relay between lists in `relayHealth.ts` with today's date in `checked`, and say why in `note`.

For numbers that keep themselves up to date, and an option to let the server pick the public read relays, see the [relay monitor](relay-monitor.md) (ADR-0035).

## Saved relay events

Browsers keep the relay events they read in IndexedDB, so pages load fast on a return visit. If the data behind them changes, for example after a validator upgrade, a chain reset or a relay purge, set a new value and restart the server:

```bash
EVENT_CACHE_EPOCH=2026-11-20-validators
```

Every visitor drops their saved events once on their next load and reads fresh ones from the relays. Any new string works. See ADR-0031.

## Code References

- **Stage Type & Constants**: [constants.ts](file:///Users/schlaus/workspace/market/src/lib/constants.ts)
- **NDK Store & Relay Logic**: [ndk.ts](file:///Users/schlaus/workspace/market/src/lib/stores/ndk.ts)
- **Config Store**: [config.ts](file:///Users/schlaus/workspace/market/src/lib/stores/config.ts)
- **Server Config API**: [index.tsx](file:///Users/schlaus/workspace/market/platform/web/app/entry.tsx)
