/**
 * `v4vClaimDiscovery.test.ts` — the recipient's discovery among a courier's
 * kind-1452 carriers, over an in-memory fake port. No relay, no mint: the port
 * is the only effect, so every case is a pure assertion.
 */
import { describe, expect, test } from 'bun:test'
import { getPubKeyFromPrivKey } from '@cashu/cashu-ts'
import { bytesToHex } from '@noble/hashes/utils.js'
import { finalizeEvent, getPublicKey } from 'nostr-tools'
import { auctionP2pkPubkeysMatch } from '@sdk/commerce/auctions/auctionP2pk'
import { ARENA_CARRIER_REFUSAL_BAD_SCHEMA, type ArenaSettlementCarrierEventLike } from './arenaSettlementCarrierRead'
import {
	V4V_CLAIM_BID_KIND,
	V4V_CLAIM_CARRIER_KIND,
	V4V_CLAIM_REFUSAL_NO_BIDS,
	V4V_CLAIM_REFUSAL_NO_CARRIER,
	V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS,
	discoverV4vClaimLegs,
	type V4vClaimReadPort,
} from './v4vClaimDiscovery'

// ---------- Deterministic keys --------------------------------------------

const COURIER_SK = new Uint8Array(32).fill(9)
const COURIER_PUB = getPublicKey(COURIER_SK)
const SELLER_COMPRESSED = bytesToHex(getPubKeyFromPrivKey(new Uint8Array(32).fill(11)))
const RECIPIENT_COMPRESSED = bytesToHex(getPubKeyFromPrivKey(new Uint8Array(32).fill(7)))
const SELLER_XONLY = SELLER_COMPRESSED.slice(2)
const RECIPIENT_XONLY = RECIPIENT_COMPRESSED.slice(2)
/** The compressed `02…` form NIP-61 pins for a P2PK lock, whatever the key's real Y. */
const RECIPIENT_LOCK = `02${RECIPIENT_XONLY}`
const SELLER_LOCK = `02${SELLER_XONLY}`
const COORDINATE = `1440:${SELLER_XONLY}:lot-1`

const KEYSET = '009a1f293253e41e'
const POINT = `02${'ab'.repeat(32)}`
const DLEQ = { e: '1'.repeat(64), s: '2'.repeat(64), r: '3'.repeat(64) }

let nonceSeed = 0
const p2pkSecret = (data: string): string => {
	nonceSeed += 1
	return JSON.stringify(['P2PK', { nonce: nonceSeed.toString(16).padStart(64, '0'), data, tags: [['sigflag', 'SIG_INPUTS']] }])
}

interface ProofOverride {
	amount?: number
	lock?: string
	secret?: string
	keyset?: string
}

function proof(over: ProofOverride = {}): Record<string, unknown> {
	return {
		id: over.keyset ?? KEYSET,
		amount: over.amount ?? 8,
		secret: over.secret ?? p2pkSecret(over.lock ?? RECIPIENT_LOCK),
		C: POINT,
		dleq: DLEQ,
	}
}

let createdAt = 1_795_000_000

function carrierEvent(options: {
	bid: string
	outcome?: 'settle' | 'refund'
	proofs: Record<string, unknown>[]
	content?: Record<string, unknown>
	tags?: string[][]
	at?: number
}): ArenaSettlementCarrierEventLike {
	const outcome = options.outcome ?? 'settle'
	const body = options.content ?? {
		schema: 'arena.settlement.v1',
		bid: options.bid,
		outcome,
		proofs: options.proofs,
		sig: 'd'.repeat(128),
	}
	createdAt += 1
	return finalizeEvent(
		{
			kind: V4V_CLAIM_CARRIER_KIND,
			created_at: options.at ?? createdAt,
			tags: options.tags ?? [
				['bid', options.bid],
				['outcome', outcome],
				['p', COURIER_PUB],
			],
			content: JSON.stringify(body),
		},
		COURIER_SK,
	) as unknown as ArenaSettlementCarrierEventLike
}

// ---------- The in-memory port --------------------------------------------

interface PortCalls {
	bidReads: string[]
	carrierReads: string[][]
}

function fakePort(options: {
	bidIds?: readonly string[]
	carriers?: readonly ArenaSettlementCarrierEventLike[]
	/** A carrier the port returns even though it was not asked for one of its bids. */
	leak?: readonly ArenaSettlementCarrierEventLike[]
} = {}): { port: V4vClaimReadPort; calls: PortCalls } {
	const calls: PortCalls = { bidReads: [], carrierReads: [] }
	return {
		calls,
		port: {
			readBidIdsForAuction: async (coordinate) => {
				calls.bidReads.push(coordinate)
				return options.bidIds ?? []
			},
			readCarriersForBids: async (bidIds) => {
				calls.carrierReads.push([...bidIds])
				const wanted = new Set(bidIds)
				const selected = (options.carriers ?? []).filter((event) => {
					const bid = event.tags.find((tag) => tag[0] === 'bid')?.[1]
					return bid !== undefined && wanted.has(bid)
				})
				return [...selected, ...(options.leak ?? [])]
			},
		},
	}
}

// ==========================================================================

describe('discoverV4vClaimLegs', () => {
	test('the read order is the auction bids, then one batched carrier read', async () => {
		expect(V4V_CLAIM_BID_KIND).toBe(1441)
		expect(V4V_CLAIM_CARRIER_KIND).toBe(1452)

		const empty = fakePort()
		await discoverV4vClaimLegs(empty.port, { auction: COORDINATE, recipientLockPubkey: RECIPIENT_XONLY })
		expect(empty.calls.bidReads).toEqual([COORDINATE])
		expect(empty.calls.carrierReads).toEqual([])

		const bid = 'b'.repeat(64)
		const second = fakePort({ bidIds: [bid], carriers: [] })
		await discoverV4vClaimLegs(second.port, {
			auction: { sellerPubkey: SELLER_XONLY, d: 'lot-1' },
			recipientLockPubkey: RECIPIENT_XONLY,
		})
		expect(second.calls.bidReads).toEqual([COORDINATE])
		expect(second.calls.carrierReads).toEqual([[bid]])
	})

	test('finds exactly the recipient legs among a carrier of several outputs', async () => {
		const bid = 'b'.repeat(64)
		const carried = [
			proof({ amount: 16, lock: RECIPIENT_LOCK }),
			proof({ amount: 8, lock: RECIPIENT_LOCK }),
			proof({ amount: 8, lock: SELLER_LOCK }),
			proof({ amount: 2, lock: SELLER_LOCK }),
			proof({ amount: 1, lock: SELLER_LOCK }),
		]
		const { port } = fakePort({ bidIds: [bid], carriers: [carrierEvent({ bid, proofs: carried })] })

		const result = await discoverV4vClaimLegs(port, { auction: COORDINATE, recipientLockPubkey: RECIPIENT_XONLY })

		expect(result.coordinate).toBe(COORDINATE)
		expect(result.recipientLockPubkey).toBe(RECIPIENT_XONLY)
		expect(result.bidIds).toEqual([bid])
		expect(result.moves).toHaveLength(1)
		expect(result.refusals).toEqual([])

		const [move] = result.moves
		expect(move.moveKey).toBe(`${bid}\u0000settle`)
		expect(move.bidId).toBe(bid)
		expect(move.outcome).toBe('settle')
		expect(move.legs).toHaveLength(2)
		expect(move.legs.map((leg) => leg.amount)).toEqual([16, 8])
		expect(move.total).toBe(24)
		expect(result.total).toBe(24)

		const [first] = move.legs
		expect(first.id).toBe(KEYSET)
		expect(first.secret).toBe(carried[0].secret as string)
		expect(first.C).toBe(POINT)
		expect(first.dleq).toEqual(DLEQ)
		expect(first.lockPubkey).toBe(RECIPIENT_XONLY)
		expect(auctionP2pkPubkeysMatch(first.lockPubkey, RECIPIENT_LOCK)).toBe(true)
		expect(move.legs.some((leg) => leg.lockPubkey === SELLER_XONLY)).toBe(false)
	})

	test('ignores carriers locked to someone else, to the identity key shape, or to an unreadable secret', async () => {
		const bid = 'b'.repeat(64)
		const foreignLock = `02${bytesToHex(getPubKeyFromPrivKey(new Uint8Array(32).fill(8))).slice(2)}`
		const identityLock = bytesToHex(getPubKeyFromPrivKey(new Uint8Array(32).fill(12))).slice(2)
		const carrier = carrierEvent({
			bid,
			proofs: [
				proof({ amount: 3, lock: foreignLock }),
				proof({ amount: 5, lock: identityLock }),
				proof({ amount: 7, secret: 'not a P2PK secret' }),
			],
		})
		const { port } = fakePort({ bidIds: [bid], carriers: [carrier] })

		const result = await discoverV4vClaimLegs(port, { auction: COORDINATE, recipientLockPubkey: RECIPIENT_XONLY })

		expect(result.moves).toEqual([])
		expect(result.total).toBe(0)
		expect(result.refusals).toHaveLength(1)
		expect(result.refusals[0]).toMatchObject({
			bidId: bid,
			outcome: 'settle',
			carrierEventId: carrier.id,
			refusal: V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS,
		})
	})

	test('an odd-Y destination key is found when the carrier pinned the 02 prefix', async () => {
		// A key whose real compressed form is 03…; NIP-61 pins the P2PK lock as 02…
		let oddY: string | null = null
		for (let fill = 1; fill < 256 && oddY === null; fill += 1) {
			const compressed = bytesToHex(getPubKeyFromPrivKey(new Uint8Array(32).fill(fill)))
			if (compressed.startsWith('03')) oddY = compressed
		}
		if (oddY === null) throw new Error('no odd-Y key found')
		const oddXOnly = oddY.slice(2)

		const bid = 'b'.repeat(64)
		const carried = proof({ amount: 11, lock: `02${oddXOnly}` })
		const { port } = fakePort({ bidIds: [bid], carriers: [carrierEvent({ bid, proofs: [carried] })] })

		// The carrier locks `02<x>`, the recipient holds `<x>`; only an x-only match finds it.
		const result = await discoverV4vClaimLegs(port, { auction: COORDINATE, recipientLockPubkey: oddXOnly })

		expect(result.moves).toHaveLength(1)
		expect(result.moves[0].legs).toHaveLength(1)
		expect(result.moves[0].legs[0].amount).toBe(11)
		expect(result.moves[0].legs[0].lockPubkey).toBe(oddXOnly)
		expect(result.total).toBe(11)
	})

	test('multiple bids and carriers are keyed by move and never duplicated', async () => {
		const bidA = 'b'.repeat(64)
		const bidB = 'c'.repeat(64)
		const sharedLeg = proof({ amount: 4 })
		// The same move carried twice (different courier events, the same proof)…
		const carrierA1 = carrierEvent({ bid: bidA, proofs: [sharedLeg], at: 1_795_000_100 })
		const carrierA2 = carrierEvent({ bid: bidA, proofs: [sharedLeg], at: 1_795_000_200 })
		// …and another bid's refund.
		const carrierB = carrierEvent({ bid: bidB, outcome: 'refund', proofs: [proof({ amount: 6 })], at: 1_795_000_300 })
		const leaked = carrierEvent({ bid: 'e'.repeat(64), proofs: [proof({ amount: 99 })] })

		const { port } = fakePort({ bidIds: [bidA, bidB], carriers: [carrierA1, carrierA2, carrierB], leak: [leaked] })
		const result = await discoverV4vClaimLegs(port, { auction: COORDINATE, recipientLockPubkey: RECIPIENT_XONLY })

		expect(result.moves.map((move) => move.moveKey)).toEqual([`${bidA}\u0000settle`, `${bidB}\u0000refund`])
		expect(result.moves).toHaveLength(2)
		expect(result.moves[0].legs).toHaveLength(1)
		expect(result.moves[0].total).toBe(4)
		expect(result.moves[1].legs).toHaveLength(1)
		expect(result.moves[1].total).toBe(6)
		expect(result.total).toBe(10)
		expect(result.refusals).toEqual([])

		const secrets = result.moves.flatMap((move) => move.legs.map((leg) => leg.secret))
		expect(new Set(secrets).size).toBe(secrets.length)

		// The leaked carrier names a bid this discovery never read: ignored, not a leg.
		expect(result.moves.some((move) => move.bidId === 'e'.repeat(64))).toBe(false)
	})

	test('a bid with no carrier is the named "not settled yet" state, not a throw', async () => {
		const bid = 'b'.repeat(64)
		const { port } = fakePort({ bidIds: [bid] })

		const result = await discoverV4vClaimLegs(port, { auction: COORDINATE, recipientLockPubkey: RECIPIENT_XONLY })

		expect(result.moves).toEqual([])
		expect(result.refusals).toHaveLength(1)
		expect(result.refusals[0]).toMatchObject({
			bidId: bid,
			outcome: null,
			carrierEventId: null,
			refusal: V4V_CLAIM_REFUSAL_NO_CARRIER,
		})
	})

	test('an auction with no bids reports no_bids and never reads carriers', async () => {
		const { port, calls } = fakePort({ bidIds: [] })
		const result = await discoverV4vClaimLegs(port, { auction: COORDINATE, recipientLockPubkey: RECIPIENT_XONLY })

		expect(result.bidIds).toEqual([])
		expect(result.moves).toEqual([])
		expect(result.total).toBe(0)
		expect(result.refusals).toHaveLength(1)
		expect(result.refusals[0]).toMatchObject({ bidId: null, outcome: null, carrierEventId: null, refusal: V4V_CLAIM_REFUSAL_NO_BIDS })
		expect(calls.carrierReads).toEqual([])
	})

	test('a malformed carrier keeps the carrier reader refusal name and does not abort the sweep', async () => {
		const bid = 'b'.repeat(64)
		const malformed = carrierEvent({
			bid,
			proofs: [proof({ amount: 2 })],
			content: {
				schema: 'arena.settle.v1',
				bid,
				outcome: 'settle',
				proofs: [proof({ amount: 2 })],
				sig: 'd'.repeat(128),
			},
		})
		const good = carrierEvent({ bid, proofs: [proof({ amount: 4 })], at: 1_795_000_400 })
		const { port } = fakePort({ bidIds: [bid], carriers: [malformed, good] })

		const result = await discoverV4vClaimLegs(port, { auction: COORDINATE, recipientLockPubkey: RECIPIENT_XONLY })

		expect(result.moves).toHaveLength(1)
		expect(result.moves[0].total).toBe(4)
		expect(result.refusals).toHaveLength(1)
		expect(result.refusals[0]).toMatchObject({
			bidId: bid,
			outcome: null,
			carrierEventId: malformed.id,
			refusal: ARENA_CARRIER_REFUSAL_BAD_SCHEMA,
		})
	})
})