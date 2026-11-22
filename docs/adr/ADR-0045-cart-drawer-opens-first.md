# ADR-0045: Cart Drawer Opens First, Totals Follow

## Status

Proposed

## Date

2026-11-22

## Related

- `platform/web/cart/cartStore.ts`: `cartActions.addProduct` (new `onAdded` option), `updateSellerData`
- `platform/web/routes/products.$productId.tsx`: `handleAddToCartClick`
- `platform/web/payments/exchangeRatesQuery.ts`: `btcExchangeRatesQueryOptions`
- ADR-0039 (no third-party price API): exchange rates come over ContextVM
- ADR-0044 (products browse and product page): the buy card's Add to cart button

## Context

On a product page, Add to cart opened the cart drawer only after
`cartActions.addProduct` had fully resolved. The item itself is in the cart
about 60 ms after the click, but `addProduct` then works out V4V shares, groups
products by seller and runs `updateSellerData`. That last step waits for the
Bitcoin exchange rates (`btcExchangeRatesQueryOptions`) before it computes the
seller totals.

Measured on 2026-11-22:

| Where                              | Click to drawer | Time in `updateSellerData` |
| ---------------------------------- | --------------- | -------------------------- |
| reckless.plebeian.app (rates load) | 2.8-3.3 s       | most of it                 |
| Local e2e (rates never load)       | about 18 s      | about 17 s                 |

Rates time out after 5 s per ContextVM call and the cart's query client retries
twice, so a slow or missing rate service holds the drawer back for 15 s or
more. Until then nothing visible happens, so the button looks broken. This was
the same for signed-in and signed-out buyers.

## Decision

1. `cartActions.addProduct` takes an optional second argument,
   `{ onAdded?: () => void }`. It fires as soon as the cart state holds the
   item (or the cart was already in that state), before the V4V shares,
   seller grouping, seller totals and remote publish run.
2. The product page passes `onAdded` to open the cart drawer. The totals fill
   in afterwards; the drawer already re-renders from the cart store as they
   arrive.
3. If `addProduct` returns early without adding (for example an invalid seller
   key), the handler still opens the drawer when it returns, as before.
4. Everything else in `addProduct` is unchanged and still awaited, so other
   callers (product cards, re-adds from orders) behave exactly as before.

## Consequences

- The drawer opens within a fraction of a second of the click, whatever the
  exchange-rate service is doing.
- For a moment the drawer can show the item before its seller total and fiat
  line are ready. Sats prices are known straight away; only conversions wait.
- `addProduct` callers that want the same behaviour can opt in with `onAdded`.

## Tests

- `platform/web/cart/cart.test.ts`: with `updateSellerData` stalled, `onAdded`
  fires with the item already in the cart while `addProduct` is still pending.
- `e2e/tests/products-pages.spec.ts`: "add to cart opens the cart drawer
  straight away". Rates never load in the e2e setup; the drawer must show the
  item within 3 s. It fails without this change and passes with it.
