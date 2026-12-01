# ADR-0075: Settled Lightning quotes stop being polled

Status: Accepted (2026-12-01)

## Context

Every open wallet tab keeps sending `POST /mint/v1/mint/quote/bolt11/check` (NUT-29 batch quote check) to the mint, and the mint answers 429 "Rate limit exceeded". Measured live for the test bidder (f5fb757d):

- Each call asks about the same 19 Lightning deposit quotes. They are stored locally as `PAID`.
- The mint reports all 19 as `ISSUED`, both over its WebSocket and over the single-quote endpoint.
- This device holds a `finalized` coco mint operation for each one, for the full amount. The sats were received long ago.
- With every wallet tab closed for 75 s, the endpoint answers normally again. With one tab open, the 429s return.

Root cause, in `@cashu/coco-core` 2.0.0 (pinned):

- When a mint operation finalises, coco records `ISSUED` on its quote through `applyBolt11MintQuoteStateFallback`. That fallback is ignored once the quote has a remote observation (`remoteUpdatedAt !== null`). A deposit that was polled while it was being paid therefore stays `PAID` locally after its sats are issued.
- The mint operation watcher re-watches every pending quote on start (`watchExistingPendingQuotesOnStart`), and coco's subscription manager polls watched quotes every 20 s alongside the WebSocket.
- Nutshell limits that endpoint at `mint_transaction_rate_limit_per_minute` (20) with the `fixed-window-elastic-expiry` strategy. Every request extends the window, and the count resets only after 60 s with no requests at all. Polling every 20 s therefore locks the endpoint after about 7 minutes and keeps it locked for as long as the tab is open.
- While it is locked, the poll that would see `ISSUED` and end the watch can never succeed. The polling is endless.

## Decision

The first version (#155) asked coco to refresh each stale quote. Live, the refreshes returned 200 and nothing changed:

- Nutshell's `ISSUED` answer carries an `updated_at` one second older than the one coco stored with `PAID` (1796084557 against 1796084558).
- coco's `resolveMintQuoteObservation` discards an older observation as `ignored-stale`. The refresh can never land.

The decision is therefore:

- At start, before the watchers load the pending quotes, the app settles each pending bolt11 quote only when two independent facts hold:
  - this device holds a `finalized` coco mint operation for it;
  - the mint has just answered, on its single-quote endpoint, that the full quote amount is paid and issued.
- When both hold, the app writes the quote through coco's own `mintQuoteRepository.upsertMintQuote`, with `amountIssued` equal to the amount and state `ISSUED`. That is `settleIssuedQuotes` in `sdk/commerce/payments/state/cocoStart.ts`.
- The start waits at most 3 s for this. Anything slower finishes in the background and takes effect at the next start.
- When a bolt11 mint operation finalises during a session (`mint-op:finalized`), the app asks coco to refresh the quote first. If coco still holds it as not issued, the app settles it the same way. coco's watcher keeps that one quote until the next start, because coco has no public way to drop a single watch.
- Quotes without a finalized operation, or that the mint does not report as fully issued, are left exactly as coco handles them.

The app writes quote state only to record what the mint has just confirmed. It never infers it.

## Not in scope

- coco's polling interval, its fallback bug and its strict timestamp rule. Nutshell's `updated_at` going backwards. All four belong upstream, and reports to coco and Nutshell are the follow-up.
- The mint's limiter settings live on the VPS (operator approval). The operator should check whether Nutshell's limiter keys on each visitor or on the proxy's address. If it keys on the proxy's address (`mint_rate_limit_proxy_trust` off behind Caddy), every visitor shares one budget of 20 a minute on swap, mint and melt as well.

## Consequences

- An idle wallet has no pending quotes left to poll, so its batch checks and their 429s stop. This is measured live before and after.
- A refresh that fails, for example because the mint is offline, is logged, and the quote is retried at the next start.
- Each stale quote costs one single-quote request, once.
- On a coco upgrade, re-check whether coco settles these quotes itself. If it does, remove `settleIssuedQuotes`.
