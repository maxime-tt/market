/**
 * `useV4vLotClaim.ts` — the lot page's wiring for a V4V **recipient's** claim.
 *
 * The gap this closes: a V4V recipient is a third party who never bid, so it
 * holds nothing the app's own-bids sweeps would deliver and sees nothing. The
 * engine (`sdk/commerce/auctions/arena/v4vClaimDiscovery.ts`) and the host
 * (`platform/web/wallet/useV4vClaim.ts`) exist and are tested; nothing mounted
 * them. This module is that mounting point for the `/auctions/<d>` lot page:
 *
 * 1. **It decides whether the viewer is a recipient at all.** A viewer is a V4V
 *    recipient of this lot exactly when the committed split carries a row whose
 *    `recipientPubkey` is the viewer's own wallet P2PK lock key, compared
 *    **x-only** through `auctionP2pkPubkeysMatch` — never compressed-string
 *    equality, because the split commits `02`+x while the wallet holds the real
 *    parity (`02`+x or `03`+x). A viewer with no wallet key, a lot with no
 *    split, or a split with no matching row is not a recipient and does no work.
 * 2. **It calls the host once for a recipient** — `discover()`, which reads the
 *    auction's bids and their settlement carriers through the app's bounded read
 *    seam (`v4vClaimPort.ts`). A non-recipient never calls it: no relay is read
 *    and no panel is mounted.
 * 3. **It owns the claim and its idempotence.** `claim()` is called once per
 *    enabled press; after `claimed` or `receive-refused` the affordance is
 *    disabled and the outcome is shown, and the panel never auto-retries.
 *
 * ## The one input the lot read cannot supply
 *
 * The mint. A create commits its escrow mint (`mintUrl`, ADR-0079 §6), but the
 * create parser deliberately keeps no `mintUrl` on `ArenaCreateContent` (it is
 * an immutable-field comparison only), and the lot read carries no params. The
 * auction's mint is therefore the **chain's** committed mint, read through the
 * app's own chain-mint resolver (`resolveChainMint` → the anchored kind-1448
 * `mint_url`, resolved to a browser-reachable origin and verified against the
 * chain's anchored keyset) — the same resolution the wallet's first mint and the
 * escrow lock use. A refusal is surfaced through the canonical
 * `mint-unreachable` copy rather than a second vocabulary, the panel renders its
 * `unavailable` state, and no host is built (so nothing is read or claimed).
 *
 * ## The amount the panel shows
 *
 * The **discovered legs** once a carrier is read (`discovery.total` — exactly
 * what `claim()` redeems, the money that actually moved to this key), and the
 * chain's committed settle-receipt output addressed to the viewer before that
 * (`v4vLotCommittedShare`) — because the committed output exists as soon as the
 * chain anchors the settle, while the carrier only appears once a courier
 * publishes, and a recipient that is owed 0 until the courier shows up would be
 * told it is owed nothing. The two agree whenever both are readable; the
 * discovered total wins because it is the exact claimable money.
 *
 * Reads only through the host's own ports. Nothing here publishes or signs.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { getDecodedToken } from '@cashu/cashu-ts'
import { useStore } from '@tanstack/react-store'
import { auctionP2pkPubkeysMatch } from '@sdk/commerce/auctions/auctionP2pk'
import type { ArenaAuctionView, ArenaCreateV4vSplitRow, ArenaReceiptOutput } from '@sdk/commerce/auctions/arena'
import type { NoticeTone } from '@ui/shared/notice'
import type { V4vClaimPanelOutcome, V4vClaimPanelState } from '@ui/auction/v4v-claim-view'
import { resolveChainMint } from '@platform/web/chainMint'
import { cashuStore } from '@platform/web/wallet/cashuStore'
import { getWalletPrivkey, walletOps } from '@platform/web/wallet/walletOps'
import {
	createV4vClaimHost,
	v4vClaimOutcomeMessage,
	type V4vClaimHost,
	type V4vClaimHostDeps,
	type V4vClaimReceive,
	type V4vClaimResult,
} from '@platform/web/wallet/useV4vClaim'

// =========================================================================
// Pure decisions — exported so the wiring's rules are testable without a DOM
// =========================================================================

/**
 * Whether the committed split carries a row addressed to the viewer's own lock
 * key, compared x-only. A malformed row (the create gate's
 * `create.bad-split-recipient` case) is a non-match, not a throw: the panel is
 * deciding what to render, and a key that cannot be parsed cannot be the
 * viewer's.
 */
export function isV4vLotRecipient(
	split: readonly ArenaCreateV4vSplitRow[] | null | undefined,
	lockPubkey: string | null | undefined,
): boolean {
	if (!lockPubkey || lockPubkey.trim() === '') return false
	if (!split || split.length === 0) return false
	for (const row of split) {
		try {
			if (auctionP2pkPubkeysMatch(row.recipientPubkey, lockPubkey)) return true
		} catch {
			// Not a pubkey; it cannot match this viewer.
		}
	}
	return false
}

/**
 * The chain's committed sats for the viewer, summed from a settle receipt's
 * outputs whose recipient is the viewer's lock key (x-only). `null` when the
 * receipt is absent or names no output for this key — "no committed amount
 * read", never a `0` the panel could show as a share.
 */
export function v4vLotCommittedShare(
	outputs: readonly ArenaReceiptOutput[] | null | undefined,
	lockPubkey: string | null | undefined,
): number | null {
	if (!lockPubkey || lockPubkey.trim() === '' || !outputs) return null
	let total = 0
	let found = false
	for (const output of outputs) {
		if (output.recipient === null || output.amount === null || !Number.isFinite(output.amount)) continue
		try {
			if (!auctionP2pkPubkeysMatch(output.recipient, lockPubkey)) continue
		} catch {
			continue
		}
		total += output.amount
		found = true
	}
	return found ? total : null
}

/** The `Notice` tone for one claim outcome. `claimed` is the only success. */
export function v4vClaimOutcomeTone(status: V4vClaimResult['status']): NoticeTone {
	switch (status) {
		case 'claimed':
			return 'success'
		case 'no-legs':
		case 'relay-unreadable':
			return 'info'
		case 'mint-unreachable':
			return 'warning'
		case 'receive-refused':
		case 'invalid-input':
			return 'error'
	}
}

/**
 * Whether an outcome ends the attempt: the UI disables the button and does not
 * retry. `receive-refused` is terminal because the mint refused this exact move
 * (including "already spent" on a second claim); a transient `mint-unreachable`
 * or a not-yet-published `no-legs` is not.
 */
export function v4vClaimOutcomeIsTerminal(status: V4vClaimResult['status']): boolean {
	return status === 'claimed' || status === 'receive-refused'
}

// =========================================================================
// The hook
// =========================================================================

/** The chain mint resolution, as the hook needs it: a URL, or the reason there is none. */
export type V4vLotMintResolution = { ok: true; mintUrl: string } | { ok: false; message: string }

/**
 * The seams a test (or a future host) injects. Every one defaults to the app's
 * real behaviour; the lot host passes none of them.
 */
export interface V4vLotClaimDeps {
	/** The viewer's own P2PK lock key (compressed or x-only). Default: the wallet's key material. */
	getLockPubkey?: () => string | null
	/** The spending key for that lock key. Default: the wallet's key-material lookup. */
	getSpendingKey?: (lockPubkey: string) => string | null
	/** The auction's mint. Default: the chain's committed mint, resolved and verified. */
	resolveMintUrl?: (view: ArenaAuctionView) => Promise<V4vLotMintResolution>
	/** The claim host. Default: {@link createV4vClaimHost} over the injected receive. */
	createHost?: (deps: V4vClaimHostDeps) => V4vClaimHost
}

/** What the panel renders: the `V4vClaimPanelProps` minus its own layout props. */
export interface V4vLotClaim {
	recipient: boolean
	state: V4vClaimPanelState
	amount: number | null
	claiming: boolean
	canClaim: boolean
	outcome: V4vClaimPanelOutcome | null
	onClaim: () => void
}

type ClaimRead = { state: V4vClaimPanelState; discovered: number | null }

const EMPTY_READ: ClaimRead = { state: 'reading', discovered: null }

/** The wallet's own lock key, from the key-material cache `ensureAuctionWalletKey` fills. */
const defaultGetLockPubkey = (): string | null => walletOps.getAuctionWalletP2pk()

/** The spending key for that lock key. */
const defaultGetSpendingKey = (lockPubkey: string): string | null => getWalletPrivkey(lockPubkey)

/** The chain's committed mint, resolved to a browser-reachable origin and verified. */
async function resolveChainMintUrl(): Promise<V4vLotMintResolution> {
	const resolved = await resolveChainMint()
	return resolved.ok ? { ok: true, mintUrl: resolved.mintUrl } : { ok: false, message: resolved.message }
}

/**
 * The sum of a token's proofs, or `null` when it cannot be decoded without the
 * mint's keysets. `walletOps.receiveLockedEcash` answers only whether the wallet
 * took the token (its credited amount is not surfaced), so the claimed figure is
 * re-derived from the token that was actually sent.
 */
function tokenProofSum(token: string): number | null {
	try {
		let total = 0
		for (const proof of getDecodedToken(token, []).proofs) total += proof.amount.toNumber()
		return total
	} catch {
		return null
	}
}

/** The real receive: the wallet's own P2PK receive, with the amount taken from the packed token. */
function realReceive(lastDiscovered: () => number | null): V4vClaimReceive {
	return async ({ token, privkey, mintUrl }) => {
		const amount = tokenProofSum(token)
		const ok = await walletOps.receiveLockedEcash(token, privkey, mintUrl)
		if (!ok) throw new Error('the wallet is not ready to receive a claim')
		return { amount: amount ?? lastDiscovered() ?? 0, mintUrl }
	}
}

/** The wallet's own lock key and its spending key, read synchronously from the key-material cache. */
function readWalletKeys(
	getLockPubkey: () => string | null,
	getSpendingKey: (lockPubkey: string) => string | null,
): { lock: string | null; spending: string | null } {
	const lock = getLockPubkey()
	if (lock === null || lock.trim() === '') return { lock: null, spending: null }
	return { lock, spending: getSpendingKey(lock) }
}

/**
 * Wire the V4V claim panel for one lot.
 *
 * The recipient test runs on every render (it is pure and cheap); the relay read
 * runs **once** per (lot, key) pair, and only for a recipient. Every state the
 * panel can show is decided here, so the panel itself stays props-only.
 */
export function useV4vLotClaim(view: ArenaAuctionView | null, deps: V4vLotClaimDeps = {}): V4vLotClaim {
	const getLockPubkey = deps.getLockPubkey ?? defaultGetLockPubkey
	const getSpendingKey = deps.getSpendingKey ?? defaultGetSpendingKey
	const resolveMintUrl = deps.resolveMintUrl ?? resolveChainMintUrl
	const createHost = deps.createHost ?? createV4vClaimHost

	// The wallet key material is a synchronous cache, filled by `ensureAuctionWalletKey`
	// on demand: a wallet that was not ready at login would otherwise be stranded.
	const [keys, setKeys] = useState(() => readWalletKeys(getLockPubkey, getSpendingKey))
	const [read, setRead] = useState<ClaimRead>(EMPTY_READ)
	const [outcome, setOutcome] = useState<V4vClaimPanelOutcome | null>(null)
	const [terminal, setTerminal] = useState(false)
	const [claiming, setClaiming] = useState(false)
	const [host, setHost] = useState<V4vClaimHost | null>(null)

	const lock = keys.lock
	const spending = keys.spending
	// The lot's identity as **stable strings**: the view object is rebuilt on every
	// relay progress, and keying the read on its identity would re-run `discover()`
	// on every event. The object itself is read through a latest-value ref, assigned
	// in the effect below (which runs before the discover effect it feeds).
	const coordinate = view?.coordinate ?? null
	const rootEventId = view?.rootEventId ?? null
	const viewRef = useRef<ArenaAuctionView | null>(view)

	const recipient = view !== null && isV4vLotRecipient(view.content.v4vSplit, lock)
	// The `ensure` is only meaningful for the real wallet; an injected key source
	// (a test) is authoritative and must not be overwritten by it.
	const needsEnsure = deps.getLockPubkey === undefined

	// The wallet becoming ready is the one event that makes a recipient's key
	// readable. Without this the panel decided once, on mount (wallet not ready in
	// a fresh page load), and never re-tested — a recipient had to navigate away
	// and back. The store's status is the app's own readiness signal.
	const walletStatus = useStore(cashuStore, (state) => state.status)

	useEffect(() => {
		if (walletStatus !== 'ready') return
		let cancelled = false
		const apply = () => {
			if (cancelled) return
			const next = readWalletKeys(getLockPubkey, getSpendingKey)
			setKeys((prev) => (prev.lock === next.lock && prev.spending === next.spending ? prev : next))
		}
		apply()
		if (readWalletKeys(getLockPubkey, getSpendingKey).lock !== null || !needsEnsure) return
		void walletOps
			.ensureAuctionWalletKey()
			.then(apply)
			.catch(() => {
				// A wallet that cannot provision a key has nothing to claim with; the
				// panel stays unmounted rather than stating a share it cannot back.
			})
		return () => {
			cancelled = true
		}
	}, [walletStatus, needsEnsure, getLockPubkey, getSpendingKey])

	useEffect(() => {
		viewRef.current = view
	})

	useEffect(() => {
		if (coordinate === null || !needsEnsure) return
		if (readWalletKeys(getLockPubkey, getSpendingKey).lock !== null) return
		let cancelled = false
		void walletOps
			.ensureAuctionWalletKey()
			.then(() => {
				if (!cancelled) setKeys(readWalletKeys(getLockPubkey, getSpendingKey))
			})
			.catch(() => {
				// A wallet that cannot provision a key has nothing to claim with; the
				// panel stays unmounted rather than stating a share it cannot back.
			})
		return () => {
			cancelled = true
		}
	}, [coordinate, needsEnsure, getLockPubkey, getSpendingKey])

	useEffect(() => {
		setRead(EMPTY_READ)
		setOutcome(null)
		setTerminal(false)
		setClaiming(false)
		setHost(null)

		const current = viewRef.current
		if (!recipient || current === null || lock === null || spending === null) return
		let cancelled = false
		let lastDiscovered: number | null = null

		void (async () => {
			const mint = await resolveMintUrl(current)
			if (cancelled) return
			if (!mint.ok) {
				// Reuse the canonical copy instead of growing a second vocabulary for
				// "the mint could not be established".
				const refused: V4vClaimResult = { status: 'mint-unreachable', reason: mint.message, mintUrl: '' }
				setRead({ state: 'unavailable', discovered: null })
				setOutcome({ message: v4vClaimOutcomeMessage(refused), tone: v4vClaimOutcomeTone(refused.status) })
				return
			}

			const created = createHost({
				auction: { createEventId: current.rootEventId, coordinate: current.coordinate, mintUrl: mint.mintUrl },
				recipientLockPubkey: lock,
				privkey: spending,
				receive: realReceive(() => lastDiscovered),
			})
			const found = await created.discover()
			if (cancelled) return
			setHost(created)
			if (found.status === 'discovered' && found.discovery.moves.length > 0) {
				lastDiscovered = found.discovery.total
				setRead({ state: 'claimable', discovered: found.discovery.total })
			} else {
				setRead({ state: 'nothing', discovered: null })
			}
		})()

		return () => {
			cancelled = true
		}
	}, [recipient, coordinate, rootEventId, lock, spending, resolveMintUrl, createHost])

	const onClaim = useCallback(() => {
		if (host === null || claiming || terminal) return
		setClaiming(true)
		void host
			.claim()
			.then((result) => {
				setOutcome({ message: v4vClaimOutcomeMessage(result), tone: v4vClaimOutcomeTone(result.status) })
				setTerminal(v4vClaimOutcomeIsTerminal(result.status))
			})
			.finally(() => setClaiming(false))
	}, [host, claiming, terminal])

	// The discovered legs win once read; the chain's committed settle output is the
	// pre-carrier figure (see the module doc).
	const committed = v4vLotCommittedShare(view?.settleReceipt?.outputs, lock)
	const amount = read.discovered ?? committed

	return {
		recipient,
		state: read.state,
		amount,
		claiming,
		canClaim: recipient && host !== null && !claiming && !terminal,
		outcome,
		onClaim,
	}
}
