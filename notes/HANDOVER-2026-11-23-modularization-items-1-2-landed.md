# HANDOVER — modularization items #1 and #2 landed (2026-11-23)

**Status:** handover for the next session. Items **#0, #1 and #2** of the predecessor
handover are **done and pushed**. Item **#3** is the next recommended slice.

**Basis:** `upstream/main` = `538a2f5e1`, the parent of this document's own commit
(fetched 2026-11-23, after this session's pushes). Expect it to have moved again by the time
you read this — fetch first (see §5.2).
Worktrees used and still on disk:

| path | branch / state | what it holds |
|---|---|---|
| `/home/admin_maxime/work/wt-mod-b1b` | `mod/b1b` @ `5ec07c96b` | the B1 slices (all pushed) — clean |
| `/home/admin_maxime/work/wt-mod-b1` | `mod/b1` @ `5896dee42` | B1.1–B1.3 — clean, superseded by `wt-mod-b1b` |
| `/home/admin_maxime/work/wt-mod-guards` | `mod/guards-a4` @ `ecd44a27b` | the guards slice — clean, superseded by `main` |

**Companions — note the trap:** `notes/HANDOVER-2026-11-23-modularization-programme.md` and
`notes/PLAN-modularization-migration.md` are **not tracked upstream**. They exist only as
untracked files in the stale local checkout `/home/admin_maxime/work/market/notes/`. This
document is tracked; those two are not. If they are still wanted, copy them into `notes/` and
commit them before the checkout is reset.

---

## 1. What landed (all pushed directly to `PlebeianApp/Reckless.git` `main`)

| commit | slice | content | evidence |
|---|---|---|---|
| `44b1ec45d` | **#1** | A4: `PlebianCurrencyClient` takes an injected `NostrRelayPort`; `createWebRelayPort()` added in `platform/web/sdkNostrIo.ts`; four guards + baselines + a CI workflow (16 paths) | `bun test sdk/commerce/payments/ctxcnClient.test.ts` 7/7; `grep SimplePool sdk/` empty |
| `ecd44a27b` | #1 | instance-literal baseline reseed after the SSR merge landed (1 path) | `check-instance-literals.sh` green |
| `0f4d3b52d` | **#2** | B1.1+B1.2: the pure read/parse stack moved into `sdk/commerce/auctions/arena/` (60 paths) | see §4 |
| `5896dee42` | #2 | B1.3: `arenaReceiptClaims`, `arenaLotRead`, `arenaReceiptClaimState` moved; params split; `arenaRead.ts` completed | see §4 |
| `5ec07c96b` | #2 | B1.4: `arenaParamsRelays`, `arenaWinRead`, `arenaBidEscrow` moved (16 paths) | see §4 |

Upstream merged `#79` (SSR first paint), `#80` (FAQ keys/currency/V4V) and `#81` (profile
listing images) on top of the guards commits while this session ran, then `538a2f5e1` moved
the ADR-0049 plan and handover into `notes/`. **The guards commits and all three B1 commits
are ancestors of `538a2f5e1`** (`git merge-base --is-ancestor ecd44a27b upstream/main` etc.).

## 2. The rails `#1` put in place

| guard | rule | baseline | state |
|---|---|---|---|
| `scripts/check-sdk-transport.sh` **(new)** | no raw relay transport in `sdk/**` outside `sdk/core/nostr-io/` (`new SimplePool`, `new RelayPool`, `new NDK(`, `Relay.connect(`, `nostr-tools/pool`, `applesauce-relay`) | `sdk-transport-baseline.txt`, **0 rows** | green |
| `scripts/check-kind-constants.sh` **(new)** | no exported numeric kind constant under `platform/ ui/ contextvm/ scripts/` (T9: one constant per kind, declared in `sdk/`) | `kind-constants-baseline.txt`, **3 rows** (`nip89.ts` ×2, `productNotificationScopes.ts`) | green, ratchet to 0 |
| `scripts/check-port-vocabulary.sh` **(new)** | no redeclaration of `NostrIo` / `NostrIoOptions` / `PoolPort` outside `sdk/core/nostr-io/` (T1) | `port-vocabulary-baseline.txt`, **1 row** (`platform/web/applesauceIo.ts:97`) | green, ratchet to 0 |
| `scripts/check-instance-literals.sh` **(edited)** | scope extended to `ui/` (G1) | `instance-literals-baseline.txt`, **49 rows / 114 occurrences** | green |
| `scripts/ndk-bridge-ledger.txt` **(edited)** | five `platform/server/**` relay-I/O sites declared as expiring A5 bridges | ledger 31 rows | `check-ndk-direction.sh` green, `M10=0` |
| `scripts/ndk-direction-baseline.txt` **(edited)** | `platform/server production` bridge row **14 → 6** (undeclared 8 → 6) | — | green |
| `.github/workflows/ci-modularization-guards.yml` **(new)** | runs the three new guards | — | — |

`platform/server/ndk.ts` cannot carry a ledger row (it imports only `./runtime`, no `sdk/`
capability) and stays undeclared by design — recorded in the ledger's comment.

## 3. A4 — the in-SDK transport defect

`sdk/commerce/payments/ctxcnClient.ts` no longer constructs `new SimplePool()`. It takes
`relay: NostrRelayPort<Event>` (`sdk/core/ports/nostrRelay`) by construction injection;
subscribe and publish go through that port; `close()` releases only its own subscription
(the port is the app's shared pool, owned by the host). The host wires it in
`platform/web/sdkNostrIo.ts`:

```ts
export function createWebRelayPort(options: { deadlineMs?: number } = {}): NostrRelayPort<Event> {
	return createPoolRelayPort(getWebPoolPort(), options)
}
```

`platform/web/payments/exchangeRatesQuery.ts` passes `relay: createWebRelayPort()`.
`createWebRelayPort` is the symbol `AGENTS.md:87` and `ADR-0002:392` had already named
(the predecessor's P0.3 "doc names a symbol that does not exist" is resolved by adding it).

The unit test is a real round trip, not a shape check: a stub `NostrRelayPort` decrypts the
published gift wrap, answers with a signed response addressed to the client, and asserts
`callTool` resolves, that `subscribe`/`publish` were handed the client's own relays, and that
`close()` unsubscribed. A client that still built its own pool would publish nowhere and time
out.

## 4. B1 — the arena read/parse stack is now in `sdk/`

`sdk/commerce/auctions/arena/` went from 4 files / ~1.4 k lines to **25 files / 9 480 lines**;
72 files changed overall (+2 289 / −2 182).

**Moved into `sdk/` (pure, no transport, no React):**
`arenaCreate`, `arenaLotState` (already there), `arenaAnchor`, `arenaReceiptsRead`,
`arenaCreateAdmitRead`, `arenaBidAdmitRead`, `arenaBidFunding`, `arenaRead`, `arenaParams`,
`arenaReceiptClaims`, `arenaReceiptClaimState`, `arenaLotRead`, `arenaParamsRelays`,
`arenaWinRead`, `arenaBidEscrow` — each with its tests where they existed.

**Deliberately left in the host:** the relay pump `createArenaAuctionRead`, the web factory
`createWebArenaAuctionRead`, `ownRelayFirst` and the drain constants (all in the now
1 021-line `arenaAuctionRead.ts`) and the host read factory `arenaParamsRead.ts` (92 lines).
(`arenaCreateAdmitFixture.ts` was listed here too, but step 4 moved it — see §10.)

**This was blocked when this document was written; it was finished the same day — see §10.**
The blocker was that five arena modules imported arena **view-model types** from
`@ui/auction/arena/*`, which `sdk/` may not import (`arenaClock`, `auctionSurfacesRead`,
`arenaBidPublish`, `arenaAuctionCreate`, `arenaBidFund`, plus `arenaWinCheck`, which had a
different blocker: `AuctionWonPayload` from `@platform/web/notifications`). The design call that
unlocked them — where the view-model *types*, the screen copy and the tones each live — was made
by the owner and recorded, with the review corrections that came out of it, in
`notes/DECISION-2026-11-23-arena-view-models-and-theme-split.md` §1 and §7. Read §7 before
re-litigating any of the layering; §10 below is the short version.

## 5. Findings worth carrying forward

1. **`--isolate` is load-bearing.** `bun test <a directory>` without it produced **55 phantom
   failures** in `platform/web/auctions/relay/`; the same set is **564/564 green** with
   `--isolate`. `AGENTS.md` records the cause for `mock.module()` (process-wide module mocks);
   it applies to any multi-file run. `bun run test:unit` already passes `--isolate`. Always
   pass it by hand too.
2. **`upstream/main` moves fast.** A push was rejected mid-session (non-fast-forward) because
   `#79` landed while the work ran; the rebase was conflict-free (zero file overlap), but
   **fetch immediately before pushing** and re-run the guards after the rebase — the
   instance-literal baseline needed three reseeds for exactly this reason
   (`79 → 89` red, then `103 → 113` for the SSR merge, then `113 → 114` for PR #80's FAQ
   commit, which added one `Plebeian Market` occurrence to `ui/faq/faq-view.test.tsx`).
3. **The refusal vocabulary was declared twice.** `ARENA_REFUSAL_BAD_CONTENT`,
   `_BAD_IDENTITY`, `_NOT_SUPERSEDING_ROOT` and `_IMMUTABLE_CHANGED` existed in both
   `arenaCreate.ts` and the read adapter with identical literals. Because the barrel is
   `export *`, a second declaration makes the name ambiguous; the moved files now **import**
   them. Any future module move into this barrel must re-run the duplicate-name check
   (`grep -oE "^export (const|function|type|interface|class) [A-Za-z0-9_]+"` per production
   file, `sort | uniq -d`).
4. **`check-auctions-ndk-surface.sh` does not scan `platform/web/auctions/relay/`** — its
   globs are single-level (`platform/web/auctions/*.ts`, `sdk/commerce/auctions/*.ts`). The
   moved modules therefore left its scope entirely (scanned count stayed 80). If that guard is
   meant to keep covering the arena code, it needs a recursive glob; today the move is
   invisible to it.
5. **An SDK test importing platform code is a wart, not an error.** `bun`'s
   `sdk/boundary.test.ts` skips test files, so an SDK test *may* import `@platform/…` — but
   B1.3's moved `arenaReceiptClaims.test.ts` did, and the fix was to move the pure helper it
   needed (`arenaReceiptClaimState.ts`) into `sdk/` as well. Prefer that.
6. **Pre-existing reds — do not chase these inside a modularization slice.**
   `bun run test:unit` → 5 759 pass / 10 fail / 5 errors, always the same six names:
   `Platform dependency boundary > web code does not pull server modules…`,
   `deferred fixes stay honestly deferred (S1) > F4: font-body/font-header…`,
   `(unnamed)` (`platform/web/auctions/auctionAdmissionGate.test.ts`,
   `isAppRelayWritesOnly` not exported by `ndkStore.ts`), and three cart-store tests that
   time out. Also red at this base: `check-ui-assembler.sh` (138 > 137),
   `check-ui-styles.sh`, and `tsc` (`tsconfig.sdk.json` 47 errors, `tsconfig.platform.json`
   51 — it was 52 before B1.4 fixed a fixture type error).
7. **The local instance lags.** `market-e2e.service` (the market app on `:3460`,
   `market-e2e.playday.it`) runs from `/home/admin_maxime/work/wt-e2e` and is at
   **`ecd44a27b`** — it has the guards but **not** B1. Redeploy with:
   `git -C ~/work/wt-e2e checkout --detach <sha> && systemctl --user restart market-e2e.service`
   (startup takes ~20 s and rebuilds the bundle; `routeTree.gen.ts` shows as locally modified
   by design — `bun run start` regenerates it).
8. **The handover and plan notes are untracked** (see the Companions note above). They are the
   authority for the design; losing the checkout loses them.

## 6. Next — recommended order

The predecessor's §4 order, with #0/#1/#2 struck:

| # | item | note |
|---|---|---|
| **3** | **Retire the 30408 leftovers** — classify the 52 production files first, then remove the dead clusters, then docs/specs | do not delete before #4's fixture exists |
| **4** | **Arena seed fixture + a verdict source** | unblocks #3's e2e coverage |
| **5** | **A5 — server relay I/O onto one host adapter** | the seven sites; five now have ledger rows |
| **6** | **C1 + C2 — tokens to `ui/theme`, instance values to `platform/`** | |
| **7** | **A1/A3 — delete the duplicate `NostrIo`, converge the read adapters** | `check-port-vocabulary.sh` already ratchets it |
| **8** | **B3–B9 domain extraction** | do it after the B1 remainder proves the pattern |
| ~~9~~ | ~~**B1 remainder** — re-home the arena view-model types, then move the five blocked modules~~ | **done the same day — see §10** |

## 7. Verification commands

```bash
cd /home/admin_maxime/work/wt-mod-b1b     # or a fresh worktree from upstream/main
git fetch upstream --prune && git log --oneline -1 upstream/main
git rev-list --count upstream/main..HEAD  # must be 0 before relying on this tree

# the rails (all must exit 0)
for s in check-sdk-transport check-kind-constants check-port-vocabulary \
         check-instance-literals check-ndk-direction check-auctions-ndk-surface \
         check-src-boundary; do bash scripts/$s.sh >/dev/null && echo "$s OK" || echo "$s FAIL"; done
# known-red at this base, not yours: check-ui-assembler.sh, check-ui-styles.sh

# always isolate a multi-file run
bun test --isolate sdk/commerce/auctions/arena/ sdk/boundary.test.ts

# the suite the acceptance uses (already isolated internally)
bun run test:unit            # expect 10 fail / 5 errors, the six names in §5.6

# typecheck counts (red at base; watch for NEW lines, not the total)
bunx tsc --noEmit -p tsconfig.sdk.json 2>&1 | grep -c "error TS"        # 47
bunx tsc --noEmit -p tsconfig.platform.json 2>&1 | grep -c "error TS"   # 51
```

## 8. Open decisions

| # | decision | state |
|---|---|---|
| 1 | which line | **settled**: `upstream/main`, the Reckless repo. |
| 2 | `platform/` or `apps/` | **settled**: `platform/`. |
| 3 | tokens declaration site | `ui/theme` (C1), as decided. |
| 4 | instance values location | `platform/web/theme/instance/**` (C2), as decided. |
| 5 | 30408 retirement scope | retire the family, keep the arena; classify the 52 files first. |
| 6 | arena seed/verdict source | build a fixture or fake verdict source; no live chain for e2e. |
| 7 | canonical remote | **resolved**: `PlebeianApp/Reckless.git` is canonical; the operator confirmed the rename 2026-11-23. The local `AGENTS.md` "Canonical Remote" section now names it — but that section is an **uncommitted local edit** and upstream `AGENTS.md` has no such section, so it is local-only doctrine. |
| 8 | **new** — arena view-model types | **settled**: the shapes moved to `sdk/commerce/auctions/arena/view.ts`; the screen copy, the display formatters and the tones stayed in `ui/auction/arena/model.ts`. The owner restated the layering (sdk = logic and the shapes logic produces; ui = anything on a screen; platform = configuration and values) and the decision doc records the review that came out of it (§7 there). |

## 9. Non-goals (unchanged)

- Do not re-run the live-activity/chat increment (upstream).
- Do not re-open the read-path performance work (ADR-0031–0038).
- Do not burn down the `platform/web/routes` raw-palette debt.
- Do not delete the 30408 cluster before the arena fixture exists.
- Do not merge the `apps/rename-platform` line forward.

---

## 10. Addendum — B1 finished the same day (2026-11-23)

The owner's ruling (`notes/DECISION-2026-11-23-arena-view-models-and-theme-split.md` — **untracked**,
local) unblocked §4's list. Its §7 records the review corrections that came out of this work; read it
before re-litigating the layering. Six commits on `PlebeianApp/Reckless.git` `main`:

| commit | step | what it did |
|---|---|---|
| `89a5b24eb` | 2, corrected | the arena view **shapes** → `sdk/.../view.ts` (21 types + `sellerRemainderBps`); the **screen copy, the display formatters and the tones stay** in `ui/auction/arena/model.ts` (828 → 359 lines). Corrects the decision's step 2, which moved the copy into sdk. Collision resolved: the display summary is `ArenaRelayCounts`, the per-relay record keeps `ArenaRelayHealth`. |
| `08b24f855` | 1 | `bid-rules.ts` → `sdk/.../bidRules.ts`. It follows step 2 (it imports the shapes). Six importers — three more than the decision listed: `bid-panel.tsx` and its test used the relative form, and `widget-book/libraries/auction.tsx` was missing from the list. |
| `92b4592aa` | 3 | `ArenaBidSubmissionState`, `ArenaCreateAcceptanceState`, `ArenaCreatePublishedFacts` → `sdk/.../submission.ts`; the steppers, the copy and `ARENA_CREATE_STEP_KEYS` stay with their components. |
| `b2451bbf6` | 4, pass A | `arenaClock`, `arenaBidPublish`, `arenaAuctionCreate`, `arenaBidFund` (+ tests) → sdk. `arenaCreateAdmitFixture` moved too (the moved test must not reach back into `@platform/`), and `ArenaCreateContent` → `ArenaCreateWireContent` (a different shape from `arenaCreate.ts`'s). One duplicate test and a dead helper were removed from the moved bid-publish test — the fake-seam-to-caught-up coverage is asserted in `arenaAuctionRead.test.ts`. |
| `1738ded38` | 4, pass B | the surface builders → `sdk/.../surfaces.ts` (415 lines); the host file keeps the hook half (571 → 201). The status rule was folded into `arenaSurfaceStatus`/`arenaSurfaceRelayCounts`, and the ui `AuctionListStatus` (byte-identical union) was **deleted** in favour of the sdk `ArenaSurfaceStatus` — one rule, one shape. |
| `05c5164a8` | 5 | `AuctionWonPayload` → `sdk/.../win.ts`; `arenaWinCheck` and `arenaEscrowCocoSend` (+ tests) → sdk; an sdk→platform edge in `auctionWon.test.ts` removed. `arenaEscrowCocoSend` only became portable when `arenaBidEscrow` moved (B1.4). |

**End state:** `sdk/commerce/auctions/arena/` is 44 files / 16 590 lines and no production file there
imports `@ui/`, `@platform/` or react. `platform/web/auctions/relay/` keeps 13 files / 7 945 lines:
`arenaAuctionRead.ts` (the pump), `arenaParamsRead.ts` (the host read factory), `auctionSurfacesRead.ts`
(the hook half), their tests, `ownRelayFirst.test.ts`, and the React hosts. `ui/auction/arena/` keeps
`model.ts` (359 lines of copy, formatters and tones) by design.
`contextvm/tools/live-activity-worker.ts` already consumes the sdk barrel — the reuse B1 was for.

**Verified on the pushed tip:** seven rails green (`check-sdk-transport` 0 rows, `check-port-vocabulary`
1 row, `check-kind-constants` 3 rows, `check-instance-literals` 114); `bun test --isolate
sdk/commerce/auctions/arena/ sdk/boundary.test.ts` → 387 pass; `tsc` 47 sdk / 50 platform (one
pre-existing fixture error was fixed while moving its test).

**Known remainders, deliberate:**

1. `sdk/commerce/auctions/arena/arenaWinCheck.test.ts` still imports the platform notification runtime
   (`@platform/web/notifications/{auctionWin,instance}`) for its one real-queue case. Test-only, exempted
   by `sdk/boundary.test.ts`, unchanged in intent; inverting `enqueueAuctionWin` into a port would clear it.
2. The decision doc's §7.7 findings are still open and are **not** B1's: `sdk/commerce/auctions/countdownLabels.ts`
   formats user-visible copy in sdk, and `SettlementTone`/`SettlementIconKey` in `settlementDescriptor.ts` are
   a presentation vocabulary nothing outside that file consumes.
3. The decision doc itself is untracked (like its predecessors) — copy it into `notes/` if the rulings should
   outlive the checkout. This document is tracked.
