# ADR-0074: The wallet opens before start-up recovery finishes

Status: Accepted (2026-12-01)

## Context

After sign-in, a bidder's /wallet page showed an empty Cashu section and "Loading transactions…" for minutes. Measured live for the test bidder (f5fb757d), sign-in to balance took 70 s, and earlier runs took 2–3 min. The time grows with the number of bids a wallet has made.

Root cause, in `@cashu/coco-core` 2.0.0 (pinned):

- `initializeCoco` awaits every start-up recovery pass before it returns: pending sends, melts, payment-request receives and mint operations.
- Every bid escrow is a coco send operation that stays `pending` until the escrow coins are spent. This wallet had 20 such sends and 90 inflight proofs. Each start re-checks every one of them at the mint.
- The `Manager` constructor hard-codes the mint request limiter at 20 requests per minute per mint, one every 3 s after the first burst. The app cannot configure this through `initializeCoco`.
- The app sets `status: 'ready'` only after `initializeCoco` returns, so the wallet stays hidden until recovery has drained through that limiter.

Effects:

- The wallet looks empty or broken for a minute or more.
- ADR-0070 bounds the wallet start at 15 s for a Lightning bid deposit. A bidder with history therefore gets "Your wallet did not start" instead of an invoice.

Clearing local storage does not cause the delay. The same start happens on every sign-in. It was first noticed after a storage clear because that forces a fresh sign-in.

## Decision

- The app starts coco with the same steps as `initializeCoco`, in the same order, but returns the manager once the repositories, plugins, legacy quote reconcile, watchers and processors are up. That is `startCocoManager` in `sdk/commerce/payments/state/cocoStart.ts`.
- The four recovery passes then run in the background, one after another, as coco runs them. A failed pass is logged and the next still runs. Recovery is retried at the next start, as before.
- The wallet is marked `ready` as soon as the manager exists, so the balance, mints and deposits show without waiting for recovery.

This is safe within coco's own design:

- Every send, melt and mint operation takes a per-operation lock (`acquireOperationLock`). Recovery and new work on the same operation cannot interleave.
- New spends select only `ready` proofs. Proofs held by a pending send are `inflight` and stay out of reach until recovery settles or rolls them back.
- Watchers and processors already run alongside user actions after start-up, so concurrent mint traffic is not new.

Bid escrow, claims and refunds use their own cashu-ts `Wallet` per mint, not coco's limiter, so they never wait behind recovery. Lightning deposit quotes do share coco's limiter and may queue behind recovery for a short while after sign-in.

## Not in scope

- The limiter rate. It is hard-coded in coco. Raising it needs an upstream option, not a patch to its internals.
- Pending bid escrows that never finish. Fewer of them is the courier's and validators' job (ADR-0071, ADR-0072). This ADR stops them from blocking the wallet.
- The seed. `getOrCreateSeed` silently makes a new seed when `cashu_wallet_seed_<pubkey>` is missing, even if the IndexedDB wallet built with the old seed is still there. Existing proofs stay spendable because they are bearer secrets, but a deterministic restore from the old seed becomes impossible. That decision belongs to the recoverable-funds design, which still awaits the owner's choices.

## Consequences

- The wallet opens in roughly the time the repository, watcher and processor start takes, independent of bid history. It is measured live before and after.
- `startCocoManager` mirrors coco 2.0.0's `initializeCoco`. A coco upgrade must re-check it against the new `initializeCoco`. A test pins the step order and the non-blocking recovery.
- A balance can change shortly after the wallet opens, as recovery finalises or rolls back old sends. The existing `proofs:*` listeners already refresh it.
