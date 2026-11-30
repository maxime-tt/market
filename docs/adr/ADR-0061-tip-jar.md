# ADR-0061: Tip Jar — tips that pay for the code, with the tipper's name in it

## Status

Proposed

## Date

2026-11-29

## Related

- ADR-0060 (Workshop and plugins), ADR-0042 (invite links, `@name` lookup)
- `sdk/core/tip/tipJar.ts`, `sdk/core/tip/onchainAddress.ts`
- `platform/server/http/tipJar.ts`
- `platform/web/tip/tipBinding.ts`, `platform/web/tip/TipHosts.tsx`, `ui/tip/tip-views.tsx`
- `platform/web/routes/tip.index.tsx`, `tip.$.tsx`, `_admin-layout/admin/tip-jar.tsx`
- `scripts/tip-credits.ts`, `FUELLED_BY.md`

## Context

Anyone should be able to tip the project in sats, by Lightning or onchain. The
sats fill a wallet that pays for AI work through Routstr. Tippers should see
exactly what their sats paid for, and their name should go into the code those
sats created.

This is separate from auctions. It must not share a wallet with auctions or the
NPC wallets, and it must not get in their way.

## Decision

### A dedicated tip wallet

- The site owner names one **tip wallet npub** in `/admin/tip-jar`. It is saved
  in the site settings as `appSettings.tipJar.pubkey`.
- That npub's profile has a Lightning address whose LNURL-pay service supports
  Nostr zaps (`allowsNostr` and a `nostrPubkey`).
- The wallet behind it is never the auction wallet, the escrow or an NPC wallet,
  and the site key is refused. No secrets for it live in this repository.
- Onchain is optional. The server gets a **watch-only** account key
  (`TIP_JAR_XPUB`, a zpub or vpub) from its environment and hands out fresh
  BIP84 addresses. Private keys (`xprv`, `zprv`, …) are refused.

### Events (no new kinds)

| What           | Kind  | Signed by                          | Notes                                                                        |
| -------------- | ----- | ---------------------------------- | ---------------------------------------------------------------------------- |
| Zap request    | 9734  | the tipper, or a throwaway key     | `p` = tip wallet, `amount`, `relays`, `lnurl`; `anon` tag for anonymous tips |
| Zap receipt    | 9735  | the LNURL provider's `nostrPubkey` | the only Lightning proof the page counts                                     |
| Spend          | 30078 | tip wallet or site owner           | `d` = `plebeian:tip-spend:<id>`, `l` = `tip_spend`; title, sats, PR, status  |
| Message choice | 30078 | tip wallet or site owner           | `d` = `plebeian:tip-hide:<tipId>`, `l` = `tip_hide`; show or hide a message  |

### Trust

- A Lightning tip counts only when its receipt is signed by the provider key the
  Lightning address names, the receipt's own signature checks, the embedded zap
  request's signature checks, it tips the tip wallet, and the invoice amount
  matches the request. A paid invoice on its own is not a tip.
- The ledger (spends, message choices) is read only from the tip wallet key and
  the site owner. Anyone else's records are ignored.
- Before paying, the browser checks the invoice is for exactly the amount asked.
- An onchain tip counts from its first confirmation; unconfirmed sats show as
  pending only.

### Where the sats go

Tips are matched to spends **oldest first**: the first sats in pay for the
first spend. Each tipper has a receipt at `/tip/@name` or `/tip/<npub>`, and
each spend has a page at `/tip/r/<id>` with its backers.

### Credits in the code

- Every named backer of a shipped spend gets a commit trailer:
  `Fuelled-by: @name <npub…>`.
- Every shipped spend goes into `FUELLED_BY.md`.
- Backers with **10,000 sats or more lifetime** also get a one-line comment
  beside the code: `// ⚡ Fuelled by @name — 4,200 sats · <site>/tip/r/<id>`.
- `scripts/tip-credits.ts` prints these and rewrites `FUELLED_BY.md`. It reads
  only; it never signs or publishes.
- Names are `@handle` (NIP-05 local part, else profile name) or a short npub.
  Anonymous sats are counted but never named.

### Messages

Profile names show automatically. A tip's message stays off the page until the
tip wallet or the owner approves it in `/admin/tip-jar`. Messages never go into
code.

### Plugin gating and safety

- The Tip Jar is the `plebeian.tip-jar` plugin in the Workshop (ADR-0060).
  `/api/tip/*` returns 404 and `/tip` says "closed" until it is added.
- `/api/tip/onchain-address` is rate limited (20 per IP per hour) and keeps at
  most 15 unpaid addresses; NIP-98 optionally names the tipper. Its store is
  `data/tip-jar/onchain.json` (mode 600, git-ignored).
- Everything fits the site's CSP: no inline scripts, no third-party scripts,
  fonts or trackers. LNURL, relays and Esplora are reached over https/wss.

## Not in v1

- Paying Routstr from the tip wallet automatically. Spends are recorded by hand.
- Moving any real funds. The owner tests with small amounts first.
- Thank-you DMs sent automatically; they are a button in the admin page.
- Splitting one tip across sites, or refunds.

## Consequences

- The record is public and checkable by anyone with relay access.
- Trust rests on the Lightning provider's receipt key and the owner's ledger
  key. A dishonest provider could forge receipts; a dishonest owner could
  record false spends. Both are visible and attributable.
- Onchain needs a server env change (`TIP_JAR_XPUB`, optional
  `TIP_JAR_ESPLORA_URL`), which needs the operator's approval.
