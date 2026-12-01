/**
 * `sdk/commerce/auctions/arena/arenaBidFund.ts` — assembling a funded 1441.
 *
 * ## What this module is
 *
 * The one place the two halves of a consolidated-protocol bid are put
 * together: the **lock** (`arenaBidEscrow` moves the bidder's money into the
 * 2-of-2 escrow) and the **payload** (`arenaBidFunding` builds the pre-signed
 * settle and refund templates). It reads the auction's committed terms, derives
 * the locktime floor (spec §2.1–§2.2), locks exactly the bid amount, and
 * returns the `{ funding, fundingTerms }` pair `publishArenaBid` requires.
 *
 * Everything it touches is a **port**, so the whole assembly is testable
 * without a browser, a mint or a relay:
 *
 * - `readConfig` — the escrow's committed terms (**kind 1448**,
 *   `arena.params.v1`), read from the relay by
 *   `platform/web/auctions/relay/arenaParamsRead.ts`: the committee FROST group
 *   key, the Cashu mint the escrow must live on, its keyset, the network's
 *   bounds, and the two locktime terms (`settlement_safety_sec`,
 *   `bid_to_consensus_latency_sec`). This was `GET /api/auctions/config` until
 *   the chain began committing its params; the HTTP read is retired and there is
 *   deliberately no fallback to it;
 * - `readWalletSigner` — the wallet spend key's digest-signing surface
 *   (`walletOps.getAuctionBidWalletSigner`), `null` until the one-time key
 *   migration produced the pair;
 * - `readEscrowManager` — the escrow send port bound to Coco's `Manager`
 *   (`cashuStore.state.manager` through `arenaEscrowSendOverCoco`), the only
 *   object that may move the money, `null` until the wallet is ready;
 * - `readKeysetInputFeePpk` — the escrow mint's **observed** keyset input fee
 *   (NUT-02 ppk), read from the mint's own keysets. Optional: the assembly falls
 *   back to the module's bounded read, so production needs no extra wiring. Only
 *   a split bid reads it (a split-less bid has no leg small enough to be dust).
 *
 * ## The order is the safety property
 *
 * Every check that can be made **without** moving money is made before the
 * lock, in this order: the amount, the committee key, the mint url, the two
 * relay locktime terms (settlement safety, bid-to-consensus latency), the wallet
 * signer, the wallet manager, the lot's end and mode, its window, its seller
 * wallet, the committed v4v split's recipients, and — for a split bid — the
 * escrow keyset's observed input fee, from which the split's dust floor comes.
 * A leg below that floor is a logical zero leg, dropped rather than refused.
 * Only then does the escrow send run, exactly once. A payload that could not be
 * built is therefore refused *before* the bidder's proofs are committed, rather
 * than after — the difference between "your bid was refused" and "your money is
 * locked and your bid was refused".
 *
 * Beyond that boundary the ordering is forced: the templates can only be signed
 * once the proofs exist, so a mint that answers a lock with something unparseable
 * leaves funds the app cannot address. That residual is stated in
 * {@link ArenaBidFundRefusal} and is why no lock is ever retried or re-attempted
 * here — a second lock would double-commit the bidder.
 *
 * ## What it does NOT do
 *
 * It does not sign the event (the Nostr identity's job, in `AuctionBidHost`), it
 * does not publish, it does not refund, and it never invents a key or a mint
 * url: a missing one is a named refusal, never a guess.
 */
import { lockArenaEscrowWithCoco, type ArenaEscrowSendManager } from './arenaBidEscrow'
import {
	arenaBidLocktimeFloor,
	arenaDenominationSplit,
	arenaSettleDestinations,
	ArenaBidFundingError,
	buildArenaBidFunding,
	type ArenaBidFunding,
	type ArenaBidFundingTerms,
	type ArenaBidSplitRow,
	type ArenaEscrowProof,
	type ArenaWalletSpendSigner,
} from './arenaBidFunding'
import type { ArenaAuctionDetailModel } from './view'
import { readKeysetInputFeePpk } from '@sdk/commerce/payments/wallet/keysetFee'

// =========================================================================
// Ports
// =========================================================================

/**
 * The escrow terms the assembly reads, as the relay's kind-1448 params event
 * (`arena.params.v1`) carries them — mapped by the caller
 * (`group_key` → `committee_public_key`, `mint_url` → `mint_url`). Every field
 * is `null` when the relay did not carry it: **nothing is defaulted here**, so
 * a missing term is a named refusal, never a guess. The assembly consumes the
 * committee key, the mint and the two locktime terms; the rest are the relay's
 * committed document, exposed for the surfaces.
 */
export interface ArenaBidFundConfig {
	/** The committee's single FROST group key (spec §1.1), from the relay's `group_key`. */
	committee_public_key?: string | null
	/** The mint the escrow lives on; preferred over `mint_url` when both are set. */
	cashu_mint_url?: string | null
	/** The mint url as the relay names it (`mint_url`). */
	mint_url?: string | null
	/** The mint's keyset id (the relay's `keyset_id`). */
	keyset_id?: string | null
	/** The mint's denomination → pubkey map (the relay's `keys`). */
	keys?: Record<string, string> | null
	/** The settlement safety window the locktime floor adds after the established end. */
	settlement_safety_sec?: number | null
	/** The bid-to-consensus latency the locktime floor adds on top of the safety window. */
	bid_to_consensus_latency_sec?: number | null
	min_window_sec?: number | null
	max_window_sec?: number | null
	min_duration_sec?: number | null
	max_duration_sec?: number | null
	max_proofs?: number | null
	threshold?: number | null
}

export interface ArenaBidFundPorts {
	readConfig(): Promise<ArenaBidFundConfig>
	/** The wallet spend key's signing surface, or `null` before the key migration. */
	readWalletSigner(): ArenaWalletSpendSigner | null
	/**
	 * The escrow send port over Coco's manager (`arenaEscrowSendOverCoco`), or
	 * `null` while the wallet is not ready. Never a substitute key.
	 */
	readEscrowManager(): ArenaEscrowSendManager | null
	/**
	 * The escrow mint's **observed** keyset input fee (NUT-02 ppk), read from the
	 * mint's own keysets. Optional: when absent the assembly uses its own bounded
	 * read (`readKeysetInputFeePpk`, over the auction layer's `fetchMintKeysets`
	 * — 2s timeout, short negative cache), so production needs no extra wiring.
	 * Overridden in tests so no network is touched. `null` means the mint served
	 * no such keyset.
	 */
	readKeysetInputFeePpk?(mintUrl: string, keysetId: string): Promise<number | null>
}

// =========================================================================
// Refusals — names, not sentences
// =========================================================================

export type ArenaBidFundRefusal =
	/** The relay served no usable, anchored `arena.params.v1` reading. */
	| 'fund.config-unreadable'
	/** The relay's params state no committee key, or one that is not a compressed secp256k1 key. */
	| 'fund.committee-key-missing'
	/** The relay's params state no mint, or one that is not an http(s) url. */
	| 'fund.mint-url-missing'
	/** The relay's params state no settlement-safety window, so no locktime floor can be derived. */
	| 'fund.settlement-safety-missing'
	/** The relay's params state no bid-to-consensus latency, so no locktime floor can be derived. */
	| 'fund.bid-latency-missing'
	/** The wallet spend key does not exist yet (the one-time key migration has not run). */
	| 'fund.wallet-signer-missing'
	/** The Cashu wallet is not ready, so there is no manager to send with. */
	| 'fund.wallet-manager-missing'
	/** The lot states no end time, so there is no locktime floor to derive. */
	| 'fund.no-end-time'
	/** The lot states no mode, or one the protocol does not define (`fixed` | `antisnipe`). */
	| 'fund.unknown-mode'
	/** An `antisnipe` lot states no positive window, so the end a bid establishes is unknown. */
	| 'fund.no-window'
	/** The lot states no seller wallet, so the settle template has no destination. */
	| 'fund.seller-wallet-missing'
	/** The stated seller wallet is not a compressed secp256k1 key. */
	| 'fund.seller-wallet-invalid'
	/** A committed v4v split row names a recipient that is neither a 64-hex x-only key nor a `"02"`-prefixed compressed one. */
	| 'fund.split-recipient-invalid'
	/** The bid amount is not a positive safe integer. Nothing is rounded. */
	| 'fund.amount-invalid'
	/** The relay committed no mint keys (denominations), so no payout can be built. */
	| 'fund.keyset-keys-missing'
	/** An amount the escrow must pay cannot be made from the mint keyset's denominations. */
	| 'fund.amount-unrepresentable'
	/**
	 * The mint's keyset input fee (NUT-02 ppk) could not be read, so the split's
	 * dust floor — `ceil(ppk / 1000) + 1` — cannot be derived. Refused rather
	 * than assumed, because a floor that is too low is refused by the chain
	 * *after* the money is locked (spec §2.2's reasoning, applied to fees).
	 */
	| 'fund.keyset-fee-unreadable'
	/** The mint answered the lock with no proofs at all. */
	| 'fund.escrow-empty'
	/** The mint's locked proofs do not total the bid amount. */
	| 'fund.escrow-mismatch'
	/** The locked proofs name more than one keyset, so the templates cannot pin one. */
	| 'fund.mixed-keysets'
	/** A proof carries no keyset id to pin the template outputs to. */
	| 'fund.keyset-id-invalid'
	/**
	 * The mint refused the escrow send, or its answer never arrived. Nothing is
	 * published and no second lock is attempted: a mint that timed out *may* have
	 * processed the swap, and re-sending would commit the bidder twice. `detail`
	 * carries the mint's own words.
	 */
	| 'fund.lock-failed'

export const ARENA_BID_FUND_REFUSAL_TEXT: Record<ArenaBidFundRefusal, string> = {
	'fund.config-unreadable': 'the escrow terms could not be read from the relay',
	'fund.committee-key-missing': 'the committee key is not committed on the relay, so no escrow can be locked to it',
	'fund.mint-url-missing': 'no Cashu mint is committed on the relay, so the escrow cannot be minted',
	'fund.settlement-safety-missing': 'the relay commits no settlement-safety window, so no locktime floor can be derived',
	'fund.bid-latency-missing': 'the relay commits no bid-to-consensus latency, so no locktime floor can be derived',
	'fund.wallet-signer-missing':
		'this wallet has no spend key for auction escrows yet — open the wallet so it can be created, then try the bid again',
	'fund.wallet-manager-missing': 'the Cashu wallet is not ready, so no escrow can be funded',
	'fund.no-end-time': 'the auction states no end time, so no locktime floor can be derived',
	'fund.unknown-mode': 'the auction states no mode this client can derive a locktime floor from',
	'fund.no-window': 'the auction states no anti-snipe window, so the end this bid establishes is unknown',
	'fund.seller-wallet-missing': 'the auction states no seller wallet, so the settle has no destination',
	'fund.seller-wallet-invalid': 'the auction’s seller wallet is not a valid payment key',
	'fund.split-recipient-invalid': 'a committed v4v split row names an invalid recipient key',
	'fund.amount-invalid': 'the bid amount must be a positive whole number of sats',
	'fund.keyset-keys-missing': 'the relay commits no mint keyset denominations, so no payout can be built from amounts the mint can honour',
	'fund.amount-unrepresentable': 'an amount this escrow must pay cannot be made from the mint keyset’s denominations',
	'fund.keyset-fee-unreadable': 'the escrow mint’s keyset input fee could not be read, so the v4v split’s dust floor is unknown',
	'fund.escrow-empty': 'the mint locked nothing for this bid',
	'fund.escrow-mismatch': 'the locked escrow does not total the bid amount',
	'fund.mixed-keysets': 'the locked escrow mixes keysets, so one keyset cannot be pinned for the templates',
	'fund.keyset-id-invalid': 'a locked proof carries no keyset id',
	'fund.lock-failed': 'the escrow lock did not complete, so nothing was published',
}

export class ArenaBidFundError extends Error {
	readonly refusal: ArenaBidFundRefusal
	/** The extra detail a refusal carries, e.g. the mint's message. Never key material. */
	readonly detail?: string

	constructor(refusal: ArenaBidFundRefusal, detail?: string) {
		super(detail === undefined ? ARENA_BID_FUND_REFUSAL_TEXT[refusal] : `${ARENA_BID_FUND_REFUSAL_TEXT[refusal]} (${detail})`)
		this.name = 'ArenaBidFundError'
		this.refusal = refusal
		this.detail = detail
	}
}

/**
 * Annotated `never`, for the same reason `arenaBidFunding`'s own helper is: only
 * an explicit return type makes TypeScript treat the call as terminating, which
 * every narrowing below depends on.
 */
const refuse: (refusal: ArenaBidFundRefusal, detail?: string) => never = (refusal, detail) => {
	throw new ArenaBidFundError(refusal, detail)
}

// =========================================================================
// Small helpers
// =========================================================================

const COMPRESSED_PUBKEY = /^0[23][0-9a-f]{64}$/
const isCompressed = (value: unknown): value is string => typeof value === 'string' && COMPRESSED_PUBKEY.test(value)

/**
 * A v4v split row's recipient, in either form the create may commit: the 64-hex
 * x-only Nostr key the form validates, or NIP-61's already-`"02"`-prefixed
 * 66-hex Cashu lock key. The two are the same x-only point; a `"03"`-prefixed
 * key is not one of them and is refused by name.
 */
const X_ONLY_OR_02_PUBKEY = /^(?:[0-9a-f]{64}|02[0-9a-f]{64})$/
const isSplitRecipient = (value: unknown): value is string => typeof value === 'string' && X_ONLY_OR_02_PUBKEY.test(value)

/** A non-negative integer, or `null`. Used for the relay's numeric terms. */
const asCount = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null)

/** The modes the protocol defines (spec §3). Anything else has no derivable floor. */
const AUCTION_MODES = new Set(['fixed', 'antisnipe'])

/** `cashu_mint_url` first, then the legacy `mint_url`; `null` when neither is a usable url. */
function mintUrlOf(config: ArenaBidFundConfig): string | null {
	for (const candidate of [config.cashu_mint_url, config.mint_url]) {
		if (typeof candidate !== 'string') continue
		const trimmed = candidate.trim()
		if (trimmed === '') continue
		try {
			const parsed = new URL(trimmed)
			if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return trimmed
		} catch {
			continue
		}
	}
	return null
}

// =========================================================================
// The assembly
// =========================================================================

/** The lot terms the escrow and its templates are built against. */
export type ArenaBidFundTerms = Pick<ArenaAuctionDetailModel, 'mode' | 'endsAt' | 'windowSec' | 'sellerWallet' | 'v4vSplit'> &
	Partial<Pick<ArenaAuctionDetailModel, 'endSource'>>

export interface AssembleArenaBidFundingInput {
	/** The auction as read, or `null` when nothing was read (refused, never guessed). */
	model: ArenaBidFundTerms | null
	/** The bid amount in sats. Locked exactly; never rounded, never topped up. */
	amount: number
	/** Unix seconds, injected so the locktime floor is reproducible. */
	now: number
}

export interface ArenaBidFundingAssembly {
	/** The funded payload the 1441 content carries. */
	funding: ArenaBidFunding
	/** The auction's terms, for `publishArenaBid`'s pre-signature re-check. */
	fundingTerms: ArenaBidFundingTerms
}

/**
 * Assemble one funded bid: read the committee's terms, derive the locktime
 * floor, lock exactly `amount`, and build the two pre-signed templates.
 *
 * Throws {@link ArenaBidFundError} for every precondition and for the lock
 * itself, and `ArenaBidFundingError` (from `arenaBidFunding`) if the built
 * payload is rejected by its own lock parser. It never retries the lock and
 * never returns a partially funded payload.
 */
export async function assembleArenaBidFunding(
	input: AssembleArenaBidFundingInput,
	ports: ArenaBidFundPorts,
): Promise<ArenaBidFundingAssembly> {
	// --- 1. Everything checkable before money moves -------------------------
	if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
		refuse('fund.amount-invalid', `got ${String(input.amount)}`)
	}
	const amount = input.amount

	let config: ArenaBidFundConfig
	try {
		config = await ports.readConfig()
	} catch (error) {
		return refuse('fund.config-unreadable', error instanceof Error ? error.message : String(error))
	}
	const committeeKey = typeof config.committee_public_key === 'string' ? config.committee_public_key.trim() : ''
	if (!isCompressed(committeeKey)) {
		return refuse('fund.committee-key-missing', committeeKey === '' ? 'no committee_public_key' : 'not a compressed secp256k1 key')
	}
	const mintUrl = mintUrlOf(config)
	if (mintUrl === null) {
		return refuse('fund.mint-url-missing', 'neither cashu_mint_url nor mint_url is an http(s) url')
	}
	// The two locktime terms are the relay's, never this module's own defaults: a
	// relay that commits the terms but omits one has not committed a floor, and
	// substituting the 900/15 fallback would lock against a bound the chain may
	// not hold (spec §2; `arenaBidLocktimeFloor`).
	const settlementSafetySec = asCount(config.settlement_safety_sec)
	if (settlementSafetySec === null) refuse('fund.settlement-safety-missing', 'the relay states no settlement_safety_sec')
	const latencySec = asCount(config.bid_to_consensus_latency_sec)
	if (latencySec === null) refuse('fund.bid-latency-missing', 'the relay states no bid_to_consensus_latency_sec')

	const signer = ports.readWalletSigner()
	if (signer === null) return refuse('fund.wallet-signer-missing', 'the wallet spend key is not available')
	if (!isCompressed(signer.pubkey)) return refuse('fund.wallet-signer-missing', 'the wallet spend key is not a compressed secp256k1 key')
	const bidderWallet = signer.pubkey.toLowerCase()

	const manager = ports.readEscrowManager()
	if (manager === null) return refuse('fund.wallet-manager-missing', 'the Cashu manager is not available')

	const model = input.model
	if (model === null) return refuse('fund.no-end-time', 'no auction was read')
	const endAt = model.endsAt
	if (typeof endAt !== 'number' || !Number.isFinite(endAt) || endAt <= 0) {
		refuse('fund.no-end-time', 'the create stated no positive duration')
	}
	const mode = model.mode
	// A floor derived from the wrong mode can only be too low, and a floor that is
	// too low is refused by the chain *after* the money is locked (spec §2.2). So
	// an unrecognized mode is a refusal, not a default.
	if (typeof mode !== 'string' || !AUCTION_MODES.has(mode)) {
		refuse('fund.unknown-mode', `mode is ${JSON.stringify(mode ?? null)}`)
	}
	const windowSec = model.windowSec
	if (mode === 'antisnipe' && (typeof windowSec !== 'number' || !Number.isFinite(windowSec) || windowSec <= 0)) {
		refuse('fund.no-window', 'the create stated no positive window_seconds')
	}
	const sellerWallet = model.sellerWallet
	if (typeof sellerWallet !== 'string' || sellerWallet.trim() === '') refuse('fund.seller-wallet-missing', 'sellerWallet is null')
	if (!isCompressed(sellerWallet)) refuse('fund.seller-wallet-invalid', 'sellerWallet is not a compressed secp256k1 key')
	const v4vSplit: readonly ArenaBidSplitRow[] | undefined = model.v4vSplit ?? undefined
	for (const row of v4vSplit ?? []) {
		// A row's recipient is the create's own form — 64-hex x-only. It becomes a
		// Cashu P2PK lock key at the ONE conversion point in `arenaBidFunding`'s
		// `buildArenaOutcomeTemplate`, so the check here must not demand a
		// compressed key the create never writes.
		if (!isSplitRecipient(row.recipientPubkey)) refuse('fund.split-recipient-invalid', `role ${row.role}`)
	}
	// The split's rounding (spec §6) is checked here, before the lock, so an
	// amount the committed split cannot represent never commits the bidder's
	// money. The dust floor that decides which legs are payable is a function of
	// the escrow keyset's **observed** input fee (NUT-02 ppk), read from the mint
	// through the auction layer's bounded keyset read — never assumed. A
	// split-less bid has no leg small enough to be dust, so it reads nothing.
	let inputFeePpk = 0
	if (v4vSplit !== undefined && v4vSplit.length > 0) {
		const readFee = ports.readKeysetInputFeePpk ?? readKeysetInputFeePpk
		let observed: number | null
		try {
			observed = await readFee(mintUrl, config.keyset_id ?? '')
		} catch (error) {
			return refuse('fund.keyset-fee-unreadable', error instanceof Error ? error.message : String(error))
		}
		if (observed === null) {
			refuse('fund.keyset-fee-unreadable', `${mintUrl} served no keyset for ${config.keyset_id ?? '(active)'}`)
		}
		inputFeePpk = observed
	}
	const settleDestinations = arenaSettleDestinations({ amount, sellerWallet, v4vSplit, inputFeePpk })

	// Every amount the escrow can ever pay — each settle destination and the
	// total the refund returns — must decompose into the mint keyset's
	// denominations. A Cashu output is a single denomination: the mint refuses a
	// non-denomination amount with HTTP 400 before it examines a signature, so an
	// output the mint can never honour locks the bidder's sats forever. This is
	// checked BEFORE the lock, naming the amount, so nothing is committed.
	const keys = config.keys ?? null
	if (keys === null) refuse('fund.keyset-keys-missing', 'the relay committed no mint keys (no denominations to build a payout from)')
	try {
		for (const destination of settleDestinations) arenaDenominationSplit(destination.amount, keys)
		arenaDenominationSplit(amount, keys)
	} catch (error) {
		if (error instanceof ArenaBidFundingError && error.refusal === 'template.keyset-unusable') {
			refuse('fund.keyset-keys-missing', error.detail)
		}
		if (error instanceof ArenaBidFundingError && error.refusal === 'template.amount-unrepresentable') {
			refuse('fund.amount-unrepresentable', error.detail)
		}
		throw error
	}

	// A create-derived end counts from the create's `created_at`; the chain counts
	// from the block that admitted it, up to one bid-to-consensus latency later.
	// Over-locking only delays a refund, and under-locking by one second is a bid
	// the chain drops silently, so a create-derived end gets that headroom (ADR-0064).
	const floorEnd = model.endSource === 'create-derived' ? (endAt as number) + latencySec : (endAt as number)
	const minLocktime = arenaBidLocktimeFloor({
		mode,
		endAt: floorEnd,
		windowSec,
		now: input.now,
		settlementSafetySec,
		bidToConsensusLatencySec: latencySec,
	})

	// --- 2. The one money movement ----------------------------------------
	let proofs: ArenaEscrowProof[]
	try {
		proofs = await lockArenaEscrowWithCoco(manager, {
			mintUrl,
			amount,
			bidderWallet,
			committeeKey,
			locktime: minLocktime,
		})
	} catch (error) {
		return refuse('fund.lock-failed', error instanceof Error ? error.message : String(error))
	}
	if (proofs.length === 0) return refuse('fund.escrow-empty')
	const lockedTotal = proofs.reduce((sum, proof) => sum + proof.amount, 0)
	if (lockedTotal !== amount) return refuse('fund.escrow-mismatch', `${lockedTotal} locked for a ${amount} bid`)

	// --- 3. One keyset, one pinned id -------------------------------------
	const keysets = new Set<string>()
	for (const proof of proofs) {
		if (typeof proof.id !== 'string' || proof.id.trim() === '') refuse('fund.keyset-id-invalid')
		keysets.add(proof.id)
	}
	if (keysets.size !== 1) refuse('fund.mixed-keysets', `${keysets.size} keysets: ${[...keysets].join(', ')}`)
	const keysetId = [...keysets][0]

	// --- 4. The payload ----------------------------------------------------
	const funding = await buildArenaBidFunding({
		proofs,
		sellerWallet,
		bidderWallet,
		committeeKey,
		keysetId,
		keys,
		minLocktime,
		signer,
		// `null` means "the create committed no split"; that is `undefined` here,
		// never an empty array, so the two cannot be confused downstream.
		v4vSplit,
		// The same observed fee the settle destinations were computed against, so
		// the templates and the re-check agree on the dust floor.
		inputFeePpk,
	})
	const fundingTerms: ArenaBidFundingTerms = {
		bidderWallet,
		sellerWallet,
		committeeKey,
		keysetId,
		keys,
		minLocktime,
		v4vSplit,
		inputFeePpk,
	}
	return { funding, fundingTerms }
}
