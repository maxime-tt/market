# ADR-0039: No Third-Party Price API

## Status

Accepted

## Date

2026-11-21

## Related

- `platform/web/payments/exchangeRatesQuery.ts`: `createExchangeRatesPort`
- `sdk/commerce/payments/exchangeRates.ts`: `BtcExchangeRatesPort.fetchYadioRates` is now optional
- `platform/web/payments/external.test.ts`, `sdk/commerce/payments/exchangeRatesWorkflows.test.ts`
- ADR-0038 (home data first): the price client already waits for idle

## Context

The browser gets the Bitcoin price from the ContextVM price service over Nostr.
When ContextVM didn't answer, it fell back to `https://api.yadio.io/exrates/BTC`.
That's a third-party host, so every visitor's IP address, browser and timing
went to it. We don't send visitors to third-party hosts for fonts, analytics or
anything else, and prices shouldn't be the exception.

In three live loads of the home page the fallback was never used: ContextVM
answered every time. So it costs privacy and buys very little.

## Decision

1. **The web app calls ContextVM only.** The yadio fallback is gone from the
   browser. No new host replaces it.
2. **The SDK fallback is optional.** `fetchYadioRates` stays in the port for
   other hosts but is optional. Without it, a ContextVM miss throws the usual
   `Failed to fetch BTC exchange rates` error straight away.
3. **A miss uses the existing error path.** Products priced in sats still show in
   sats. Fiat amounts next to them are left out until a retry gets a rate.
   React Query retries as before.
4. **A test guards it.** `never calls a third-party price API` fails if a
   ContextVM miss leads to any `fetch`.

## Consequences

- No visitor data goes to a price API.
- If ContextVM is down, USD/EUR amounts are missing, and products priced in a
  fiat currency can't show a sats price until it's back. Before, yadio covered
  that.
- Other hosts using the SDK can still pass their own fallback.

## Not done

- **A server-side price cache.** Our server could fetch and cache the rate, so
  the browser only talks to us. That keeps visitors private and adds a fallback
  for ContextVM. It needs a source, an endpoint and a decision on which
  third party the server may call; it's @maxime-tt's call.
