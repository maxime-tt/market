# ADR-0070: The bid deposit dialog cannot hang

Status: Accepted (2026-12-01)

## Context

"Bid with lightning" sometimes sat on a spinner for good: no invoice, no error, only Cancel. Placing the bid again after Cancel worked.

Root cause, in `sdk/commerce/payments/state/cashu.ts`:

- The wallet starts warming right after sign-in. `initialize()` returned at once to any caller while that start was still running.
- `startDeposit` called `initialize()`, then read the manager. It was still missing, so `startDeposit` logged a warning and returned `null` without changing the deposit phase.
- The dialog's auto-start latch had already recorded the attempt for that mint and amount, so it never tried again. The view shows a spinner whenever a mint is selected and no invoice exists.
- `addMint` before the quote had no time limit either, so a mint that never answered held the dialog the same way.

## Decision

- `initialize()` keeps one in-flight start. A caller during a start waits for it instead of returning early.
- `startDeposit` bounds the wallet start (15 s) and `addMint` (5 s). `addMint` stays best-effort: on timeout the quote is asked for anyway.
- A deposit that cannot start because the wallet did not start ends in the `failed` phase with "Your wallet did not start. Please try again." It never returns a silent `null`.
- The bid quick view hides the spinner on error and shows a "Try again" button, which starts a fresh deposit.

Failures before an invoice exist are still not classified as `deposit_outcome_uncertain`: no invoice means no payment could have been made (#1235 round-3 B3).

## Consequences

- Every path from opening the dialog ends in an invoice or a visible error within about 20 s.
- The first bid after sign-in waits for the wallet start instead of failing.
- Two tests in `platform/web/wallet/cashuDepositPhases.test.ts` pin the visible failure and the bounded `addMint`.
