/**
 * `platform/web/auctions/relay/AuctionBidHost.tsx` — the platform binding for
 * the arena bid panel.
 *
 * It owns everything the props-only `@ui/auction/arena/bid-panel` may not:
 * the viewer identity, the ticking clock the end check needs, the typed amount,
 * and the publish. The panel receives a `check` and a `submission` state and
 * renders words; it never sees a relay, a signer or a promise
 * (`ui/AGENTS.md:118-120`).
 *
 * ## Where the relays come from
 *
 * The bid is offered to **`webArenaRelays()`** — the instance relay alone when
 * there is one, the same set the lot page's read subscribes to (ADR-0065). That
 * is deliberate: a bid published to relays the read does not watch would be
 * invisible to the very view that placed it, and the "presumed → seen" upgrade
 * would be unobtainable. In a
 * normal deployment the policy answers the same configured relays for reads and
 * writes; when it does not, the panel's "x of y relays" line is the honest
 * record of it, not a smoothed-over one.
 *
 * ## The signing seam
 *
 * Signing goes through the active signer capability
 * (`getActiveSignerCapability`, the same seam `platform/web/app-settings/*`
 * uses) on a signed bare event, and publishing through the SDK seam
 * (`createWebNostrIo().publish`, i.e. `sdk/core/nostr-io` via
 * `platform/web/sdkNostrIo.ts`, per `AGENTS.md:85-89`). Neither is the retired
 * 30408 publish binding.
 *
 * ## The escrow
 *
 * A bid on the consolidated protocol carries its money: proofs locked under a
 * 2-of-2 `[bidder, committee]` condition, plus a pre-signed settle and refund
 * template (`arenaBidFunding.ts`). This host obtains that payload before it
 * publishes anything: `assembleArenaBidFunding` (`arenaBidFund.ts`) reads the
 * committee key and mint from the relay's committed **kind-1448** params event
 * (`arena.params.v1`, through `arenaParamsRead.ts`), takes the wallet spend
 * key from `walletOps.getAuctionBidWalletSigner()`, derives the locktime floor
 * from the lot's own `mode` / `endsAt` / `windowSec` and the relay's committed
 * settlement-safety and latency terms, locks exactly the bid amount through Coco
 * (`lockArenaEscrowWithCoco`), and builds the two templates. The result is
 * passed to `publishArenaBid` as both `funding` and `fundingTerms`, which
 * re-checks it against the same terms before a signature exists.
 *
 * Every way that assembly can fail — no committee key, no mint, no wallet spend
 * key, no Cashu wallet, a lot with no end or no mode or no seller wallet, a mint
 * that refuses the lock — is a **named refusal**, and the panel renders it as an
 * honest failure. Nothing is published, no key is invented, and the lock is
 * never retried: a mint that timed out may already have processed the swap, so a
 * second send would commit the bidder twice.
 *
 * ## Refencing the read after a bid
 *
 * The surfaces read is consumed to caught-up and then closed
 * (`auctionSurfacesRead.ts:256-262`). After a successful publish the host bumps
 * `refreshKey`, which tears the read down and opens it again, so "presumed"
 * becomes "seen" only when a relay really serves the bid — never because the
 * app assumed it.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useStore } from '@tanstack/react-store'
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { normalizeMintUrl } from '@sdk/commerce/payments/display'
import { authStore, getActiveSignerCapability } from '@platform/web/auth/authStore'
import { createWebNostrIo } from '@platform/web/sdkNostrIo'
import { createWebArenaParamsRead } from '@platform/web/auctions/relay/arenaParamsRead'
import { getArenaParamsHeldVersion, getArenaParamsVersion } from '@sdk/config/app-config'
import { resolveEscrowMintUrl } from '@platform/web/chainMint'
import { getReadContext } from '@platform/web/readContext'
import type { ArenaBidFunding, ArenaBidFundingTerms, ArenaBidSubmissionState } from '@sdk/commerce/auctions/arena'
import { arenaEscrowSendOverCoco } from '@sdk/commerce/auctions/arena'
import { ArenaBidFundError, assembleArenaBidFunding, type ArenaBidFundConfig, type ArenaBidFundPorts } from '@sdk/commerce/auctions/arena'
import { cashuActions, cashuStore } from '@platform/web/wallet/cashuStore'
import { walletOps } from '@platform/web/wallet/walletOps'
import { uiActions } from '@platform/web/app/uiStore'
import { webArenaRelays } from '@platform/web/auctions/relay/arenaRelays'
import { ARENA_LOT_STATE_KIND, ARENA_REFUSED_KIND } from '@sdk/commerce/auctions/constants'
import { applesauceIo } from '@platform/web/applesauceIo'
import { DepositLightningModalHost } from '@platform/web/wallet/DepositLightningModalHost'
import type { AuctionBidFundingFailureReason } from '@platform/web/auctions/useAuctionBidFunding'
import { ArenaBidPanel } from '@ui/auction/arena/bid-panel'
import {
	ARENA_BID_SETTLE_POLL_MS,
	ARENA_BID_VERDICT_GRACE_MS,
	arenaBidBlock,
	bidBlockedCopy,
	checkArenaBid,
	nextPublishedBidState,
	publishArenaBid,
	submissionFromError,
	withFreshArenaAdmissions,
	type ArenaBidderState,
} from '@sdk/commerce/auctions/arena'
import { readFreshArenaAdmissions } from '@platform/web/auctions/relay/arenaFreshAdmissions'
import type { ArenaAuctionDetailModel, ArenaSurfaceStatus } from '@sdk/commerce/auctions/arena'

/**
 * A submission that failed **after** the escrow was locked says so.
 *
 * The lock is not reversible and is not published anywhere, so the bidder's
 * funds sit at the mint until the lock's own refund path opens at `locktime`
 * (spec §4b). Presenting that as an ordinary "the bid failed" would hide the one
 * thing they need to know, and re-bidding the same amount would lock a second
 * escrow on top of the first.
 */
function withEscrowLockedNote(state: ArenaBidSubmissionState): ArenaBidSubmissionState {
	if (state.phase !== 'failed' && state.phase !== 'unpublished') return state
	return {
		...state,
		// The escrow lock had completed before this failure: the one fact the
		// stepper's lock step states. Without it the panel would claim no lock.
		escrowLocked: true,
		reason: `${state.reason} This bid's escrow is locked at the mint but the bid was not published, so those funds come back only through the lock's refund path after its locktime — do not bid the same amount again from this wallet.`,
	}
}

/**
 * What the bid's funding step needs before it can lock: a Lightning top-up for
 * the exact shortfall at the escrow mint.
 *
 * The mint is the one the escrow locks at (`readConfig` resolves it), never a
 * mint of the user's choosing: ecash on another mint cannot pay this escrow.
 */
export interface ArenaBidDepositRequest {
	/** The exact shortfall, in sats — the invoice amount. */
	amount: number
	/** The escrow mint the deposit must land at. */
	mint: string
	/** The raw position the bidder submitted; resubmitted when the top-up is paid. */
	raw: string
	/** The delta that shortfall belongs to, for the failure line. */
	delta: number
}

/**
 * The honest words for a top-up that ended without a bid. The same
 * classification the wallet's own deposit host uses
 * (`AuctionBidFundingFailureReason`); none of these claims the bid was placed.
 */
const ARENA_DEPOSIT_FAILURE_REASON: Record<AuctionBidFundingFailureReason, string> = {
	invoice_unpaid_or_expired_reclaimable:
		'The Lightning invoice was not paid before it expired, so no sats were minted and the bid was not published. Nothing was locked — you can try again.',
	invoice_paid_mint_failed_reclaimable:
		'The Lightning invoice was paid, but the mint did not issue the ecash, so the bid was not published. The payment is reconcilable from the wallet; retry once the mint answers.',
	deposit_outcome_uncertain:
		'The Lightning payment could not be confirmed either way, so this app will not claim the bid or the payment. No bid was published; the deposit stays reconcilable from the wallet.',
}

/** The sats this wallet can spend at `mintUrl`, matching mint URLs past their trailing slash. */
function spendableAtMint(mintUrl: string): number {
	const target = normalizeMintUrl(mintUrl)
	for (const [url, sats] of Object.entries(cashuStore.state.balances)) {
		if (normalizeMintUrl(url) === target) return sats
	}
	return 0
}

/**
 * The top-up a bid needs, or `null` when the escrow mint can already cover the
 * delta. `null` also when the terms cannot be read: the assembly then states
 * that refusal in its own words, and no invoice is built from terms that were
 * never committed.
 */
async function arenaBidTopUpFor(delta: number): Promise<Pick<ArenaBidDepositRequest, 'amount' | 'mint'> | null> {
	let config: ArenaBidFundConfig
	try {
		config = await arenaBidFundPorts.readConfig()
	} catch {
		return null
	}
	const mint = typeof config.mint_url === 'string' ? config.mint_url : null
	if (mint === null) return null
	let shortfall = delta - spendableAtMint(mint)
	// A store that looks short may only be stale (a wallet that came up after
	// the last read): read the balances once more before asking for an
	// invoice, so ecash that covers the bid is spent rather than topped up.
	if (shortfall > 0) {
		try {
			await cashuActions.refreshBalances()
		} catch {
			// The stale reading stands.
		}
		shortfall = delta - spendableAtMint(mint)
	}
	return shortfall > 0 ? { amount: shortfall, mint } : null
}

/**
 * The escrow ports, built from the app's own seams.
 *
 * The terms read is cached for at most {@link ARENA_BID_CONFIG_TTL_MS} and is
 * refreshed in the background while a lot page is open (ADR-0063): the
 * committee's FROST group key is regenerated by every `arena init`, so a reading
 * is never reused past the TTL, and it is dropped after any failed bid. It comes
 * from the relay's committed kind-1448 params event; there is deliberately **no
 * HTTP fallback** — a relay that serves no anchored reading is refused, not
 * papered over. `readWalletSigner` answers `null` until the one-time wallet-key
 * migration has produced the spend key, and `readEscrowManager` answers `null`
 * until Coco is ready — both are refusals, never substitutes.
 */
async function readArenaBidFundConfig(): Promise<ArenaBidFundConfig> {
	const read = createWebArenaParamsRead({
		relays: webArenaRelays(),
		store: getReadContext().store as unknown as EventStorePort<Event>,
		expectVersion: getArenaParamsVersion(),
		heldVersion: getArenaParamsHeldVersion(),
	})
	const { params } = await read()
	if (params === null) throw new Error('no anchored arena.params.v1 reading is available on the configured relays')
	// The escrow locks at a mint, not at a URL: the chain's committed `mint_url` can be a
	// loopback URL a browser may not reach, and coco refuses a mint it cannot read as
	// untrusted. `resolveEscrowMintUrl` substitutes the configured browser-reachable origin
	// of the chain's keyset (never a mint whose keyset disagrees) — the same resolution the
	// wallet's own first mint goes through. A refusal is returned to the caller rather than
	// locked at the unreachable URL.
	const escrowMint = await resolveEscrowMintUrl({ mintUrl: params.terms.mint_url, keysetId: params.terms.keyset_id })
	if (!escrowMint.ok) throw new Error(`${escrowMint.refusal}: ${escrowMint.message}`)
	return {
		committee_public_key: params.terms.group_key,
		mint_url: escrowMint.mintUrl,
		keyset_id: params.terms.keyset_id,
		keys: params.terms.keys,
		settlement_safety_sec: params.terms.settlement_safety_sec,
		bid_to_consensus_latency_sec: params.terms.bid_to_consensus_latency_sec,
		min_window_sec: params.terms.min_window_sec,
		max_window_sec: params.terms.max_window_sec,
		min_duration_sec: params.terms.min_duration_sec,
		max_duration_sec: params.terms.max_duration_sec,
		max_proofs: params.terms.max_proofs,
		threshold: params.terms.threshold,
	}
}

/**
 * How long one reading of the chain's terms is reused (ADR-0063).
 *
 * Reading the terms costs a relay round trip (up to 8 s) plus the mint's keysets
 * (up to 2 s), and a bid used to pay that twice, after the click. The terms
 * change only when the committee is re-initialised, so the lot page reads them
 * once when it opens, refreshes them in the background, and a click uses the
 * reading in hand. A reading older than this is never used for a lock: the
 * click then reads afresh, exactly as before.
 */
export const ARENA_BID_CONFIG_TTL_MS = 60_000
/** How often an open lot page refreshes its reading, inside the TTL. */
export const ARENA_BID_CONFIG_REFRESH_MS = 30_000

let arenaBidConfigCache: { value: ArenaBidFundConfig; at: number } | null = null
let arenaBidConfigInFlight: Promise<ArenaBidFundConfig> | null = null

/** Read the terms once, sharing one in-flight read between callers. */
function refreshArenaBidConfig(): Promise<ArenaBidFundConfig> {
	if (arenaBidConfigInFlight !== null) return arenaBidConfigInFlight
	const read = readArenaBidFundConfig()
		.then((value) => {
			arenaBidConfigCache = { value, at: Date.now() }
			return value
		})
		.finally(() => {
			arenaBidConfigInFlight = null
		})
	arenaBidConfigInFlight = read
	return read
}

/** The terms for a bid: a fresh-enough reading in hand, otherwise a new read. */
async function cachedArenaBidConfig(): Promise<ArenaBidFundConfig> {
	const cached = arenaBidConfigCache
	if (cached !== null && Date.now() - cached.at < ARENA_BID_CONFIG_TTL_MS) return cached.value
	return refreshArenaBidConfig()
}

/** Forget the reading, so the next bid reads the terms afresh (after any failed bid). */
export function forgetArenaBidConfig(): void {
	arenaBidConfigCache = null
}

/** Warm the reading in the background; a failure is left for the click to state. */
export function warmArenaBidConfig(): void {
	void refreshArenaBidConfig().catch(() => {})
}

/**
 * Warm the wallet half of a bid at sign-in (ADR-0065): bring Coco up, make
 * the auction spend key, register the escrow mint (its keysets are fetched
 * once, here, not inside the first invoice) and read the balances, so the
 * click's shortfall check sees the real balance rather than an empty store
 * and asks for a Lightning top-up only when the ecash truly falls short.
 * Every step is best effort: the click repeats what it needs and states any
 * failure in its own words.
 */
export async function warmArenaBidWallet(): Promise<void> {
	try {
		await walletOps.initialize()
	} catch {
		// The click's own path initialises again.
	}
	try {
		await walletOps.ensureAuctionWalletKey()
	} catch {
		// Retried on the click.
	}
	const manager = cashuStore.state.manager
	if (manager === null) return
	try {
		const config = await cachedArenaBidConfig()
		if (typeof config.mint_url === 'string') await manager.mint.addMint(config.mint_url, { trusted: true })
	} catch {
		// Terms not readable yet, or the mint is already known.
	}
	try {
		await cashuActions.refreshBalances()
	} catch {
		// The click reads the balance again.
	}
}

const arenaBidFundPorts: ArenaBidFundPorts = {
	readConfig: cachedArenaBidConfig,
	readWalletSigner: () => walletOps.getAuctionBidWalletSigner(),
	// The money moves through the one wallet the app already holds: Coco's own
	// `Manager`, bound to the escrow send port by `arenaEscrowSendOverCoco` (Coco
	// has no `init`, and its `prepare` takes the P2PK target — the adapter is that
	// mapping and nothing else).
	readEscrowManager: () => {
		const manager = cashuStore.state.manager
		return manager === null ? null : arenaEscrowSendOverCoco(manager)
	},
}

export interface AuctionBidHostProps {
	/** The auction as the read delivered it, or `null` when it has not been read. */
	model: ArenaAuctionDetailModel | null
	/** The read state that produced `model`. A partial read disables bidding. */
	readStatus: ArenaSurfaceStatus
	/** Unix seconds. The route already ticks a clock for the surfaces; pass the same one. */
	now: number
	/**
	 * Whether the chain is advancing — fresh kind-1447 commitments across several
	 * blocks — as the lot host derived it from the read. `null` when no read has
	 * settled. This is the signal the diagnosis needs: a published bid that is
	 * not in committed state is "the chain did not accept it" when this is
	 * `true`, and otherwise "the chain has not settled it yet" — which only
	 * becomes "the chain is not advancing" once the app has watched a window long
	 * enough to demonstrate it (`arenaBidPublish.ts`
	 * `ARENA_CHAIN_STALLED_AFTER_SEC`). The host never invents the value
	 * (`arenaBidPublish.ts` `arenaChainAdvancing`).
	 */
	chainAdvancing?: boolean | null
	/** Bumped by the route when it wants the panel to forget its last submission. */
	resetKey?: string | number
	className?: string
	/** Called after a bid reached at least one relay, so the route can re-read. */
	onPublished?: (eventId: string) => void
	/**
	 * Reopen the read. **Required, and polled**: while the chain has not settled a
	 * published bid the panel asks for a fresh read every
	 * `ARENA_BID_SETTLE_POLL_MS`, and the stall claim it may eventually make is
	 * measured over the reads those requests produced. A host that could not
	 * reopen the read could not honestly say the chain was watched at all, so this
	 * is not optional (see the timer below for the reasoning).
	 */
	onRefresh: () => void
}

/** The viewer, from the auth session: identity and wallet readiness are separate facts. */
function useArenaBidder(): ArenaBidderState {
	const { isAuthenticated, user } = useStore(authStore)
	const pubkey = isAuthenticated ? (user?.pubkey ?? null) : null
	// `ready` means "a signer is available", not "funds are locked": the escrow
	// payload is assembled at submit time (`arenaBidFund.ts`) from this signer's
	// wallet, the wallet store's spend key and the committee's terms. A bidder
	// whose wallet has no spendable balance gets past this gate and is then
	// refused honestly by the lock (`fund.lock-failed`), because only the mint
	// knows what the wallet can actually cover.
	const wallet: ArenaBidderState['wallet'] = pubkey === null ? 'missing' : getActiveSignerCapability() !== null ? 'ready' : 'unavailable'
	return useMemo(() => ({ pubkey, wallet }), [pubkey, wallet])
}

/** Everything a bid surface needs from the host: the check, the input and the publish. */
export interface AuctionBidController {
	viewer: string | null
	check: ReturnType<typeof checkArenaBid> | null
	blockedReason: ReturnType<typeof arenaBidBlock>
	/** The typed text, raw: empty means "use the floor", which the field shows as placeholder. */
	amountInput: string
	/** The floor offered as the placeholder, in sats; `''` when unknown. */
	prefill: string
	/** Whether the typed text differs from the value the last submission used. */
	dirty: boolean
	onAmountChange: (value: string) => void
	pending: boolean
	submission: ArenaBidSubmissionState
	onSubmit: () => void
	/** Submit a specific typed position at once (the Arena swipe), through the same publish path. */
	onSubmitAmount: (raw: string) => void
	/** Open the sign-in dialog (a signed-out "Sign in to bid" control, ADR-0063). */
	onSignIn: () => void
	/**
	 * The Lightning top-up dialog, host-owned. A surface renders this node; it
	 * stays mounted (closed) so the existing deposit host's open→closed reset
	 * runs, and it portals itself, so it renders nothing until it is opened.
	 */
	depositModal: ReactNode
}

/**
 * The bid state and the publish, without a view. `AuctionBidHost` renders it
 * through the catalogue `ArenaBidPanel`; the Arena lot page renders it through
 * its own ladder, input and swipe. Both share every check and every refusal.
 */
export function useAuctionBidController({
	model,
	readStatus,
	now,
	chainAdvancing = null,
	resetKey,
	onPublished,
	onRefresh,
}: Omit<AuctionBidHostProps, 'className'>): AuctionBidController {
	const bidder = useArenaBidder()
	// The field is **raw**: an empty box means "use the floor", which is shown as
	// the placeholder. Folding the floor into this value made the box always
	// non-empty, so the panel could not tell a typed value from a retained one.
	const [amountInput, setAmountInput] = useState('')
	// The raw value the last submission used. The value only counts as dirty when
	// the bidder has typed something different — a retained, already-submitted
	// number is the position that bid is raising, not a fresh intent to judge.
	const [lastSubmittedRaw, setLastSubmittedRaw] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	const [submission, setSubmission] = useState<ArenaBidSubmissionState>({ phase: 'idle' })
	// The escrow locktime this host funded the last bid against, held so the
	// diagnosis can state it when the chain does not accept the bid.
	// `null` until a bid is funded; never invented.
	const [escrowLocktime, setEscrowLocktime] = useState<number | null>(null)
	// The top-up the bid needs before it can lock, or `null` when none does.
	const [depositRequest, setDepositRequest] = useState<ArenaBidDepositRequest | null>(null)
	const depositRequestRef = useRef<ArenaBidDepositRequest | null>(null)

	useEffect(() => {
		depositRequestRef.current = depositRequest
	}, [depositRequest])

	useEffect(() => {
		setSubmission({ phase: 'idle' })
		setAmountInput('')
		setLastSubmittedRaw(null)
		setEscrowLocktime(null)
		setDepositRequest(null)
	}, [resetKey, model?.coordinate])

	// Warm everything a bid needs before the click (ADR-0063): the chain's terms
	// and the mint's keysets, refreshed inside their TTL while the page is open,
	// and the wallet's auction spend key. A failure here is silent; the click
	// reads again and states it in its own words.
	const signedIn = bidder.pubkey !== null
	useEffect(() => {
		if (!signedIn) return
		warmArenaBidConfig()
		void warmArenaBidWallet()
		const id = setInterval(warmArenaBidConfig, ARENA_BID_CONFIG_REFRESH_MS)
		return () => clearInterval(id)
	}, [signedIn])

	const blockedReason = arenaBidBlock(model, readStatus, now, bidder)
	// The floor is the **prefill**: the placeholder, never the value. A bidder who
	// types is editing the minimum, not starting from a blank box — and a box the
	// app filled in itself can never be mistaken for a typed bid.
	const prefill = useMemo(() => {
		if (model === null) return ''
		const check = checkArenaBid({ model, status: readStatus, now, bidder, raw: '1' })
		return check.minimum !== null ? String(check.minimum) : ''
	}, [model, readStatus, now, bidder])

	const effectiveInput = amountInput === '' ? prefill : amountInput
	const dirty = amountInput !== (lastSubmittedRaw ?? '')
	const check = model !== null ? checkArenaBid({ model, status: readStatus, now, bidder, raw: effectiveInput }) : null

	// A bid acknowledged by a relay becomes "seen" only when the read serves it.
	// Until a read has settled the question — the read serves the bid (seen), the
	// chain refused it in its own words (refused), the chain advanced without
	// taking it (not-accepted), or the chain's committed state has demonstrably
	// stood still (infrastructure) — the panel stays in `unconfirmed` and says so.
	// A partial read may simply not have arrived yet: it is never diagnosed from.
	useEffect(() => {
		setSubmission((previous) => nextPublishedBidState({ previous, model, readStatus, chainAdvancing, escrowLocktime, now }))
	}, [model, readStatus, chainAdvancing, escrowLocktime, now])

	// Once the chain has admitted the bid, the escrow locktime has done its job:
	// it exists only to state a lock the chain did NOT take. Keeping it past
	// admission would let a later `not-accepted` (or a refusal) state a lock the
	// chain's own fact has already discharged.
	//
	// The input is cleared here too: the value the admitted bid used is now the
	// bidder's **position**, and the floor has moved above it. Replacing the box
	// with the new prefill (an empty raw value, whose placeholder is the floor)
	// means the retained number is never re-judged against the floor it just
	// raised — the post-bid floor becomes the next bid's starting point.
	useEffect(() => {
		if (submission.phase !== 'admitted') return
		setEscrowLocktime(null)
		setAmountInput('')
	}, [submission.phase])

	// **Polling is what makes the chain's admission fact land.** A lot page's
	// read is live while the page is open (`auctionSurfacesRead.ts`, `live`), but
	// the arena index read is deliberately one-shot and every read ends at its own
	// deadline, so a snapshot's freshness decays with the wall clock while the
	// page stays open: without a reopen, a missed freshness window would become a
	// permanent claim about the chain, and an admission fact published after a read
	// would never be seen. While the chain has not settled the bid —
	// not admitted, not refused — the panel therefore asks its host for a fresh
	// read on a timer, and every read re-runs the state machine above. `seen` is
	// included (the relays holding the bid is not the end of the story, the
	// chain's admission fact is), and so are `not-accepted` and `infrastructure`:
	// the chain's admission fact may land after the read that first made the app
	// conclude otherwise, and `nextPublishedBidState` lets that fact correct the
	// conclusion. It stops only on the chain's own word: `admitted` or `refused`.
	//
	// The callback is held in a ref: a caller that passes a fresh closure each
	// render (the route does) must not restart the timer every render, or the
	// interval would never elapse.
	const unsettled =
		submission.phase === 'presumed' ||
		submission.phase === 'seen' ||
		submission.phase === 'unconfirmed' ||
		submission.phase === 'not-accepted' ||
		submission.phase === 'infrastructure'
	const onRefreshRef = useRef(onRefresh)
	useEffect(() => {
		onRefreshRef.current = onRefresh
	}, [onRefresh])
	useEffect(() => {
		if (!unsettled) return
		const id = setInterval(() => onRefreshRef.current(), ARENA_BID_SETTLE_POLL_MS)
		return () => clearInterval(id)
	}, [unsettled])
	// The chain's word on this bid, watched directly (ADR-0065). Admission and
	// refusal facts (kinds 1449/1450) tag the bid id, so one narrow live
	// subscription on the arena relays hears the verdict the moment the
	// validators publish it, instead of waiting for the next timed re-read.
	//
	// Hearing it does **not** reopen the read at once (ADR-0066). The lot page's
	// read is live and asks for the same facts, so the fact normally reaches the
	// page through that read in the same instant; reopening tore the live
	// subscription down and paid a fresh REQ round trip for an event the page was
	// already receiving. The watch is now the backstop: if the bid is still
	// unsettled a short grace later (a read that missed the fact, a one-shot
	// read), it asks the host for one fresh read. The timer above stays too.
	const watchedBidId = unsettled && 'eventId' in submission ? submission.eventId : null
	useEffect(() => {
		if (watchedBidId === null) return
		let grace: ReturnType<typeof setTimeout> | null = null
		const unsubscribe = applesauceIo.subscribe(
			{ kinds: [ARENA_LOT_STATE_KIND, ARENA_REFUSED_KIND], '#e': [watchedBidId] },
			() => {
				if (grace !== null) return
				grace = setTimeout(() => onRefreshRef.current(), ARENA_BID_VERDICT_GRACE_MS)
			},
			{ relayUrls: webArenaRelays() },
		)
		return () => {
			if (grace !== null) clearTimeout(grace)
			unsubscribe()
		}
	}, [watchedBidId])

	const submitRaw = useCallback(
		async (raw: string) => {
			if (pending) return
			// The raw this submission uses: from now on the field is only "dirty"
			// when the bidder types something different.
			setLastSubmittedRaw(raw)
			// The check is re-run on the exact raw being published, so an amount
			// handed in by the swipe is held to the same rules as a typed one.
			const check = model !== null ? checkArenaBid({ model, status: readStatus, now, bidder, raw }) : null
			setPending(true)
			const submissionAmount = check?.amount ?? 0
			// The app's own funding step is step 1 of the stepper. State it while it
			// runs; move to `publishing` only once the escrow is actually locked. A
			// bid the check did not allow locks nothing, so it starts at publish.
			const willLock = model !== null && check !== null && check.allowed && check.amount !== null
			setSubmission(willLock ? { phase: 'locking', amount: submissionAmount } : { phase: 'publishing', amount: submissionAmount })
			// The chain's current top, read fresh (ADR-0076). The page's read may
			// have fallen behind; started now, it runs alongside the spend-key
			// check below and is awaited before any sats are locked.
			const freshAdmissions = willLock && model !== null ? readFreshArenaAdmissions(model.coordinate) : Promise.resolve(null)
			// The model this bid is checked and published against: the page's,
			// raised to the fresh top when the read shows one the page missed.
			let bidModel = model
			// Non-null once the escrow was actually locked: a failure after that point
			// means the bidder's money is committed at the mint, and the panel has to
			// say so (see `withEscrowLockedNote`).
			let funding: ArenaBidFunding | null = null
			let fundingTerms: ArenaBidFundingTerms | null = null
			try {
				const capability = getActiveSignerCapability()
				const pubkey = bidder.pubkey
				if (capability === null || pubkey === null) {
					setSubmission({ phase: 'failed', amount: check?.amount ?? 0, reason: 'No signer is available.' })
					return
				}
				const relays = webArenaRelays()
				const io = createWebNostrIo()
				// ONE clock reading for the locktime floor and for the event's
				// `created_at`, so the escrow is written against the same instant the
				// bid is published at. A second reading would let the two disagree.
				const nowSec = Math.floor(Date.now() / 1000)
				// The escrow first, and only for a bid the check has already allowed:
				// money is never locked for a bid that is about to be refused, and a
				// bid is never published without its escrow. `check.amount` is the
				// **delta** — the same `arenaBidDelta` `publishArenaBid` recomputes
				// from `raw` — so the sats locked are the sats the event names, never
				// the panel's (position) number. When the check is not allowed — or
				// names no amount — the publish path's own refusal is the honest
				// answer and no lock is attempted.
				if (model !== null && check !== null && check.allowed && check.amount !== null) {
					// Resolve (and, on a fresh wallet, create) the spend key before the escrow reads
					// the synchronous signer. The ensure retries, so a wallet that was not ready at
					// login is not stranded; if it still fails, `readWalletSigner` answers null and
					// the assembly refuses with `fund.wallet-signer-missing`.
					try {
						await walletOps.ensureAuctionWalletKey()
					} catch (keyErr) {
						console.warn('[wallet] Auction spend key is not available:', keyErr)
					}
					// A bid the escrow mint cannot cover is not locked at all: locking
					// would fail with the mint's own error and say nothing about the sats
					// the bidder is missing. The shortfall is stated as the Lightning
					// invoice it is, at the escrow mint (`arenaBidTopUpFor`), and the same
					// raw position is submitted again once that invoice is paid.
					// A bid that only ties (or trails) the chain's real top is refused
					// here, before any sats move: the chain would drop it at admission
					// without a word, and the panel would wait for the close.
					let lockAmount = check.amount
					const fresh = await freshAdmissions
					if (fresh !== null) {
						const merged = withFreshArenaAdmissions(model, fresh)
						bidModel = merged.model
						if (merged.topMoved) {
							onRefreshRef.current()
							const recheck = checkArenaBid({ model: merged.model, status: readStatus, now, bidder, raw })
							if (!recheck.allowed || recheck.amount === null) {
								const top = merged.topBidTotal
								const lead =
									top !== null
										? `Another bid already holds ${top.toLocaleString()} sats, so this bid was not sent. `
										: 'The top bid has moved, so this bid was not sent. '
								setSubmission({ phase: 'failed', amount: check.amount, reason: lead + bidBlockedCopy(recheck.reason, recheck) })
								return
							}
							lockAmount = recheck.amount
						}
					}
					const topUp = await arenaBidTopUpFor(lockAmount)
					if (topUp !== null) {
						setSubmission({ phase: 'idle' })
						setDepositRequest({ ...topUp, raw, delta: lockAmount })
						return
					}
					const assembled = await assembleArenaBidFunding({ model: bidModel ?? model, amount: lockAmount, now: nowSec }, arenaBidFundPorts)
					funding = assembled.funding
					fundingTerms = assembled.fundingTerms
					// The escrow's own locktime, from the funds that were actually
					// locked — held so the diagnosis can state it if the chain does not
					// accept the bid.
					setEscrowLocktime(assembled.funding.locktime)
					// The lock is written: step 1 of the stepper is done, and the signed
					// event is now being offered (step 2).
					setSubmission({ phase: 'publishing', amount: lockAmount })
				}
				const result = await publishArenaBid(
					{ model: bidModel, status: readStatus, bidder, raw },
					{
						signer: {
							pubkey,
							sign: async (template) => {
								const signature = await capability.signEvent({ ...template, pubkey })
								return signature as unknown as Event
							},
						},
						// `NostrIo` is never closed: it shares the app's pool (`sdkNostrIo.ts:18`).
						publisher: { publish: (event) => io.publish(event) },
						relays,
						now: nowSec,
						// The locked escrow and its two pre-signed templates, plus the
						// terms they were built against. `publishArenaBid` re-verifies
						// the payload against those terms before a signature exists.
						funding,
						fundingTerms,
					},
				)
				// A zero-ACK publish (`unpublished`) still carries the lock fact when
				// the escrow was locked first, so the stepper can state step 1.
				setSubmission(funding !== null ? withEscrowLockedNote(result.state) : result.state)
				onPublished?.(result.eventId)
			} catch (error) {
				// A failed bid may have been built on terms that have since moved: the
				// next attempt reads them afresh rather than trusting the reading in hand.
				forgetArenaBidConfig()
				const failed = submissionFromError(error, check?.amount ?? 0)
				// An assembly refusal is thrown before any money moves; anything after
				// the lock is a different fact for the bidder, and it is said plainly.
				setSubmission(funding !== null && !(error instanceof ArenaBidFundError) ? withEscrowLockedNote(failed) : failed)
			} finally {
				setPending(false)
			}
		},
		[pending, model, readStatus, now, bidder, onPublished],
	)

	// Paying the invoice resumes the exact submission it was raised for. The
	// balances are refreshed first: the escrow's own pre-check reads them, and a
	// stale read would raise a second invoice for sats the mint already issued.
	const submitRawRef = useRef<(raw: string) => void>(() => {})
	useEffect(() => {
		submitRawRef.current = (raw) => void submitRaw(raw)
	}, [submitRaw])

	const handleDepositClose = useCallback(() => {
		setDepositRequest(null)
	}, [])

	const handleDepositSuccess = useCallback(() => {
		const request = depositRequestRef.current
		setDepositRequest(null)
		if (request === null) return
		void (async () => {
			try {
				await cashuActions.refreshBalances()
			} catch {
				// Best effort: the resume's own pre-check states a remaining shortfall
				// with a fresh invoice rather than locking against a stale balance.
			}
			submitRawRef.current(request.raw)
		})()
	}, [])

	const handleDepositFailed = useCallback((reason: AuctionBidFundingFailureReason) => {
		const request = depositRequestRef.current
		setDepositRequest(null)
		setSubmission({ phase: 'failed', amount: request?.delta ?? 0, reason: ARENA_DEPOSIT_FAILURE_REASON[reason] })
	}, [])

	// The existing deposit host, not a second invoice UI. It stays mounted while
	// closed so its open→closed reset (and the deposit classification that goes
	// with it) always runs; `variant="bid"` auto-generates the invoice for the
	// fixed amount, and `includeFeePadding={false}` keeps that amount **exactly**
	// the shortfall — the escrow will demand those sats, not a padded sum.
	const depositModal = (
		<DepositLightningModalHost
			open={depositRequest !== null}
			onClose={handleDepositClose}
			initialAmount={depositRequest?.amount}
			preferredMint={depositRequest?.mint}
			allowedMints={depositRequest === null ? undefined : [depositRequest.mint]}
			includeFeePadding={false}
			onSuccess={handleDepositSuccess}
			onFundingFailed={handleDepositFailed}
			variant="bid"
		/>
	)

	return {
		viewer: bidder.pubkey,
		check,
		blockedReason,
		amountInput,
		prefill,
		dirty,
		onAmountChange: setAmountInput,
		pending,
		submission,
		onSubmit: () => void submitRaw(effectiveInput),
		onSubmitAmount: (raw: string) => {
			setAmountInput(raw)
			void submitRaw(raw)
		},
		onSignIn: () => uiActions.openDialog('login'),
		depositModal,
	}
}

export function AuctionBidHost({ className, ...props }: AuctionBidHostProps) {
	const bid = useAuctionBidController(props)
	return (
		<>
			<ArenaBidPanel
				model={props.model}
				readStatus={props.readStatus}
				check={bid.check}
				blockedReason={bid.blockedReason}
				amountInput={bid.amountInput}
				prefill={bid.prefill}
				dirty={bid.dirty}
				onAmountChange={bid.onAmountChange}
				pending={bid.pending}
				submission={bid.submission}
				onSubmit={bid.onSubmit}
				className={className}
			/>
			{bid.depositModal}
		</>
	)
}
