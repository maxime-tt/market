/**
 * `useV4vClaim.ts` — the V4V **recipient's** claim host: read its own settlement
 * legs, then redeem them with the key that unlocks them.
 *
 * A V4V recipient is a third party who never bid. Nothing in the existing
 * bidder/seller sweeps (`walletOps.claimAuctionReceipts`, the courier) pays it:
 * those read the signed-in user's own bids. The recipient holds exactly one thing
 * the money answers to — its NUT-11 P2PK spending key — and
 * `discoverV4vClaimLegs` matches that key against every carried proof. This host
 * runs that discovery through the app's bounded relay seam
 * (`v4vClaimPort.ts`) and exposes the one money movement that follows.
 *
 * The claim is the **existing** P2PK receive, not a second money path: the
 * discovered legs `{ id, amount, secret, C, dleq }` are a `cashu-ts` `Proof`, so
 * they pack into one token and go through `receiveTokenWithPrivkey` against the
 * auction's mint — the same call the settlement executor uses
 * (`arenaSettlementExecute.ts:552`).
 *
 * **Idempotent without a ledger.** A second claim of the same move re-reads the
 * same carriers and re-packs the same proofs; the mint's NUT-07 state refuses
 * them as spent, and that refusal is surfaced as `receive-refused` with the
 * mint's own reason. There is no claim record here and no local "already
 * claimed" flag: the mint is the authority on whether the money moved.
 *
 * **Never throws to the caller.** Construction, discovery, packing, receiving
 * and error classification all answer named outcomes. A relay that could not be
 * read is `relay-unreadable`; an unreadable key or a missing wallet is
 * `invalid-input`; a network failure is `mint-unreachable`; anything the mint
 * declines (including already-spent proofs) is `receive-refused`.
 *
 * No UI, no React state: this is the host a page mounts. It reads the store's
 * wallet and mint only through the caller-supplied ports.
 */

import { Amount, getEncodedToken, NetworkError, type Proof } from '@cashu/cashu-ts'
import { normalizeAuctionP2pkPubkey } from '@sdk/commerce/auctions/auctionP2pk'
import {
	discoverV4vClaimLegs,
	type V4vClaimDiscoveryResult,
	type V4vClaimReadPort,
	type V4vClaimRefusal,
} from '@sdk/commerce/auctions/arena/v4vClaimDiscovery'
import { receiveTokenWithPrivkey, type AuctionFundsMintAccess, type AuctionFundsWallet } from '@sdk/commerce/payments/wallet/auctionFunds'
import {
	createV4vClaimPort,
	V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE,
	type V4vClaimPortFailure,
	type WebV4vClaimReadPort,
} from './v4vClaimPort'

/**
 * The auction a recipient claims from: the two addresses it is read by and the
 * mint the money sits at. The create event id and the coordinate are both
 * required — the coordinate identifies the auction for discovery, while the
 * create's `e` is the only indexed address of its bids.
 */
export interface V4vClaimAuction {
	/** The kind-1440 create event id (64 hex) — the `e` tag of every bid. */
	createEventId: string
	/** `1440:<seller pubkey>:<d>`. */
	coordinate: string
	/** The mint URL the auction's escrow and settlement proofs live at. */
	mintUrl: string
}

/**
 * The one money movement: pack `token` and receive it with `privkey`. The real
 * implementation is `receiveTokenWithPrivkey` bound to the wallet and mint; a
 * test injects its own and needs neither.
 */
export type V4vClaimReceive = (input: { token: string; privkey: string; mintUrl: string }) => Promise<{
	amount: number
	mintUrl: string
}>

export interface V4vClaimHostDeps {
	auction: V4vClaimAuction
	/** The recipient's own P2PK lock key, x-only (64 hex) or compressed (66 hex). */
	recipientLockPubkey: string
	/** The key that can sign for that lock key (NUT-11 `witness`). */
	privkey: string
	/** The read port. Default: {@link createV4vClaimPort} over the app's relay seam. */
	port?: V4vClaimReadPort
	/** The receive. Default: `receiveTokenWithPrivkey` over `wallet` + `mint`. */
	receive?: V4vClaimReceive
	/** The wallet the claim is received into. Required when `receive` is omitted. */
	wallet?: AuctionFundsWallet
	/** Mint/keyset access for the receive. Required when `receive` is omitted. */
	mint?: AuctionFundsMintAccess
}

export type V4vClaimDiscoveryOutcome =
	| { status: 'discovered'; discovery: V4vClaimDiscoveryResult }
	| { status: 'relay-unreadable'; refusal: typeof V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE; detail: string }
	| { status: 'invalid-input'; reason: string }

/** What {@link V4vClaimHost.claim} answers. Every arm is a state the page can render. */
export type V4vClaimResult =
	| {
			status: 'claimed'
			/** The amount the receive credited to the wallet. */
			amount: number
			mintUrl: string
			/** The moves this claim covered (`${bidId}\0${outcome}`). */
			moveKeys: string[]
			/** Findings that yielded no leg, passed through from discovery. */
			refusals: V4vClaimRefusal[]
	  }
	| {
			status: 'no-legs'
			/** The auction coordinate that was read. */
			coordinate: string
			/** Every discovery finding, unchanged: `no_bids`, `no_carrier`, … */
			refusals: V4vClaimRefusal[]
	  }
	| { status: 'mint-unreachable'; reason: string; mintUrl: string }
	| { status: 'receive-refused'; reason: string; mintUrl: string; moveKeys: string[] }
	| { status: 'relay-unreadable'; refusal: typeof V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE; detail: string }
	| { status: 'invalid-input'; reason: string }

export interface V4vClaimHost {
	/** Run discovery without moving money (a preview the page can show). */
	discover(): Promise<V4vClaimDiscoveryOutcome>
	/** Discover again, then redeem every discovered leg in one token. */
	claim(): Promise<V4vClaimResult>
}

/** The P2PK lock key to x-only hex, or the reason it is unusable. */
function normalizeRecipientKey(key: string): { ok: true; value: string } | { ok: false; reason: string } {
	try {
		return { ok: true, value: normalizeAuctionP2pkPubkey(key) }
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : String(error) }
	}
}

/**
 * A receive failure as one of the two named money outcomes. A `NetworkError` (or
 * a fetch-shaped message) is `mint-unreachable`; everything else — a
 * `MintOperationError` such as code 110 "proofs are already spent", or any other
 * mint refusal — is `receive-refused` carrying the mint's own reason.
 */
function receiveFailure(error: unknown, mintUrl: string, moveKeys: string[]): V4vClaimResult {
	const reason = error instanceof Error ? error.message : String(error)
	const unreachable =
		error instanceof NetworkError ||
		/failed to fetch|fetch failed|network|timed? ?out|timeout|econnrefused|enotfound|etimedout|enetunreach|socket|connection (?:refused|reset)/i.test(
			reason,
		)
	if (unreachable) return { status: 'mint-unreachable', reason, mintUrl }
	return { status: 'receive-refused', reason, mintUrl, moveKeys }
}

/**
 * The canonical user-facing copy for an outcome. The page renders this; it never
 * has to interpret a status or a refusal name itself.
 */
export function v4vClaimOutcomeMessage(result: V4vClaimResult): string {
	switch (result.status) {
		case 'claimed':
			return `Claimed ${result.amount} sats to your wallet.`
		case 'no-legs':
			return 'Nothing to claim yet: no settlement carrier holds a share locked to this wallet.'
		case 'mint-unreachable':
			return `The mint could not be reached, so nothing was claimed: ${result.reason}`
		case 'receive-refused':
			return `The mint refused this claim: ${result.reason}`
		case 'relay-unreadable':
			return 'The auction’s settlement carriers could not be read. Try again in a moment.'
		case 'invalid-input':
			return `This claim cannot run: ${result.reason}`
	}
}

/**
 * Build the host for one (auction, key) pair.
 *
 * The key is normalized once; a malformed key is remembered as an
 * `invalid-input` reason instead of thrown, so even a caller bug answers a
 * named outcome. The auction's mint is the one the caller names — this host does
 * not pick a mint, because only the caller knows which chain reading the auction
 * belongs to.
 */
export function createV4vClaimHost(deps: V4vClaimHostDeps): V4vClaimHost {
	const { auction, privkey } = deps
	const key = normalizeRecipientKey(deps.recipientLockPubkey)
	const port: V4vClaimReadPort =
		deps.port ??
		createV4vClaimPort({
			createEventId: auction.createEventId,
		})

	const { wallet, mint } = deps
	let receive: V4vClaimReceive | null = deps.receive ?? null
	if (receive === null && wallet !== undefined && mint !== undefined) {
		receive = (input) =>
			receiveTokenWithPrivkey({
				wallet,
				mint,
				token: input.token,
				privkey: input.privkey,
				mintUrl: input.mintUrl,
			})
	}

	async function discover(): Promise<V4vClaimDiscoveryOutcome> {
		if (!key.ok) return { status: 'invalid-input', reason: key.reason }
		if (privkey.trim() === '') return { status: 'invalid-input', reason: 'a P2PK spending key is required' }
		let discovery: V4vClaimDiscoveryResult
		try {
			discovery = await discoverV4vClaimLegs(port, {
				auction: auction.coordinate,
				recipientLockPubkey: key.value,
			})
		} catch (error) {
			// An injected port that throws is a read that could not settle. The app's
			// own port records and answers instead, but the host is the boundary that
			// promises the caller no throw.
			return {
				status: 'relay-unreadable',
				refusal: V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE,
				detail: error instanceof Error ? error.message : String(error),
			}
		}
		// The app's own port records a read that never settled instead of throwing.
		// An injected port without that record can only be read as "it answered".
		const candidate = port as Partial<WebV4vClaimReadPort>
		const failure: V4vClaimPortFailure | null = typeof candidate.failure === 'function' ? candidate.failure() : null
		if (failure !== null) {
			return { status: 'relay-unreadable', refusal: failure.refusal, detail: failure.detail }
		}
		return { status: 'discovered', discovery }
	}

	return {
		discover,

		async claim(): Promise<V4vClaimResult> {
			const found = await discover()
			if (found.status === 'invalid-input') return found
			if (found.status === 'relay-unreadable') return found

			const { discovery } = found
			if (discovery.moves.length === 0) {
				return { status: 'no-legs', coordinate: discovery.coordinate, refusals: discovery.refusals }
			}

			const moveKeys = discovery.moves.map((move) => move.moveKey)
			const seen = new Set<string>()
			const proofs: Proof[] = []
			for (const move of discovery.moves) {
				for (const leg of move.legs) {
					if (seen.has(leg.secret)) continue
					seen.add(leg.secret)
					// A discovered leg IS a `cashu-ts` proof: the money is packed
					// straight from discovery, never re-read or re-parsed.
					proofs.push({
						id: leg.id,
						amount: Amount.from(leg.amount),
						secret: leg.secret,
						C: leg.C,
						...(leg.dleq === null ? {} : { dleq: { e: leg.dleq.e, s: leg.dleq.s, r: leg.dleq.r } }),
					})
				}
			}

			if (receive === null) {
				return { status: 'invalid-input', reason: 'the wallet and its mint access are required to receive a claim' }
			}

			const token = getEncodedToken({ mint: auction.mintUrl, proofs })
			try {
				const received = await receive({ token, privkey, mintUrl: auction.mintUrl })
				return {
					status: 'claimed',
					amount: received.amount,
					mintUrl: received.mintUrl,
					moveKeys,
					refusals: discovery.refusals,
				}
			} catch (error) {
				return receiveFailure(error, auction.mintUrl, moveKeys)
			}
		},
	}
}
