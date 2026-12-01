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

- After the wallet starts, the app asks coco to re-read each pending bolt11 quote that already has a `finalized` mint operation on this device, once, through `manager.quotes.mint.refresh`. That uses the single-quote endpoint, which is not behind the locked batch limit. The mint's answer (`ISSUED`) lands through coco's normal observation path, and coco's watcher stops watching a complete quote. This is `settleIssuedQuotes` in `sdk/commerce/payments/state/cocoStart.ts`. It runs in the background before the start-up recovery passes (ADR-0074).
- When a bolt11 mint operation finalises during a session (`mint-op:finalized`), the app refreshes that one quote the same way, so a new deposit never becomes a stale `PAID` quote.
- Quotes without a finalized operation are left exactly as coco handles them. An unpaid or paid-but-not-issued deposit keeps being watched.

The app never writes quote state itself. The state change always comes from the mint's own answer.

## Not in scope

- coco's polling interval and its fallback bug. Both belong upstream, and a report to coco is the follow-up.
- The mint's limiter settings live on the VPS (operator approval). The operator should check whether Nutshell's limiter keys on each visitor or on the proxy's address. If it keys on the proxy's address (`mint_rate_limit_proxy_trust` off behind Caddy), every visitor shares one budget of 20 a minute on swap, mint and melt as well.

## Consequences

- An idle wallet has no pending quotes left to poll, so its batch checks and their 429s stop. This is measured live before and after.
- A refresh that fails, for example because the mint is offline, is logged, and the quote is retried at the next start.
- Each stale quote costs one single-quote request, once.
