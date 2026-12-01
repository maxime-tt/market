/**
 * `v4vClaimPort.test.ts` — the recipient's read port over a fake store.
 *
 * No relay, no socket: the port's `read` is a real `EventReadContext` built over
 * an in-memory store (`createEventReadContext` + `streamFromFetch`), so the
 * bounded-fetch path is the one exercised and every filter the port asks for is
 * recorded. The fixtures are signed kind-1441 bids and kind-1452 carriers: the
 * carrier parser verifies the event signature, so a cast cannot stand in for
 * one.
 */
import { describe, expect, test } from 'bun:test'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import {
	createEventReadContext,
	createMemoryEventStore,
	streamFromFetch,
	type EventFilter,
	type EventStorePort,
} from '@sdk/core/event-store'
import type { Event } from '@sdk/core/nostr-io'
import {
	discoverV4vClaimLegs,
	V4V_CLAIM_REFUSAL_NO_BIDS,
	V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS,
} from '@sdk/commerce/auctions/arena/v4vClaimDiscovery'
import type { ArenaSettlementCarrierEventLike, ArenaSettlementProof } from '@sdk/commerce/auctions/arena/arenaSettlementCarrierRead'
import { createV4vClaimPort, V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE, V4V_CLAIM_READ_LIMIT, type V4vClaimRelayRead } from './v4vClaimPort'

const CREATE_ID = 'cd'.repeat(32)
const LOT_D = 'lot-1'
const MINT_URL = 'https://mint.example'
const KEYSET_ID = '009a1f293253e41e'

const SELLER_SK = generateSecretKey()
const SELLER = getPublicKey(SELLER_SK)
const BIDDER_SK = generateSecretKey()
const COURIER_SK = generateSecretKey()
const COURIER = getPublicKey(COURIER_SK)
const RECIPIENT_SK = generateSecretKey()
const RECIPIENT_XONLY = getPublicKey(RECIPIENT_SK)
/** NIP-11 pins a compressed lock (`02…`); discovery normalises it to x-only. */
const RECIPIENT_LOCK = `02${RECIPIENT_XONLY}`
const OTHER_LOCK = getPublicKey(generateSecretKey())

const COORDINATE = `1440:${SELLER}:${LOT_D}`

function p2pkSecret(lock: string): string {
	return JSON.stringify(['P2PK', { nonce: '11'.repeat(32), data: lock, tags: [] }])
}

function proof(lock: string, amount: number): ArenaSettlementProof {
	return { id: KEYSET_ID, amount, secret: p2pkSecret(lock), C: `02${'aa'.repeat(32)}`, dleq: null }
}

function bid(createdAt: number): Event {
	return finalizeEvent(
		{
			kind: 1441,
			created_at: createdAt,
			tags: [
				['e', CREATE_ID],
				['a', COORDINATE],
			],
			content: JSON.stringify({ schema: 'arena.bid.v1', amount: 0 }),
		},
		BIDDER_SK,
	) as unknown as Event
}

function carrier(input: {
	bidId: string
	outcome: 'settle' | 'refund'
	proofs: ArenaSettlementProof[]
	createdAt: number
}): ArenaSettlementCarrierEventLike {
	const content = {
		schema: 'arena.settlement.v1',
		bid: input.bidId,
		outcome: input.outcome,
		proofs: input.proofs,
		sig: 'ab'.repeat(64),
	}
	return finalizeEvent(
		{
			kind: 1452,
			created_at: input.createdAt,
			tags: [
				['bid', input.bidId],
				['outcome', input.outcome],
				['p', COURIER],
			],
			content: JSON.stringify(content),
		},
		COURIER_SK,
	) as unknown as Event
}

/** The store plus the exact filters each bounded fetch asked for. */
async function fixtureStore(events: readonly Event[]): Promise<{
	store: EventStorePort<Event>
	queries: EventFilter[][]
}> {
	const store = createMemoryEventStore<Event>()
	for (const event of events) await store.add(event)
	const queries: EventFilter[][] = []
	return { store, queries }
}

function storeBackedRead(store: EventStorePort<Event>, queries: EventFilter[][]): V4vClaimRelayRead {
	return createEventReadContext<Event>({
		store,
		stream: streamFromFetch(store, async (filters) => {
			queries.push(filters.map((filter) => ({ ...filter })))
			return store.query(filters)
		}),
	})
}

describe('createV4vClaimPort', () => {
	test('reads the recipient legs by #e bids then #bid carriers, never by #a', async () => {
		const first = bid(1_700_000_010)
		const second = bid(1_700_000_020)
		const recipientCarrier = carrier({
			bidId: first.id,
			outcome: 'settle',
			// One leg locked to the recipient (compressed), one to the seller.
			proofs: [proof(RECIPIENT_LOCK, 64), proof(OTHER_LOCK, 128)],
			createdAt: 1_700_000_030,
		})
		const foreignCarrier = carrier({
			bidId: second.id,
			outcome: 'refund',
			proofs: [proof(OTHER_LOCK, 32)],
			createdAt: 1_700_000_040,
		})
		const { store, queries } = await fixtureStore([first, second, recipientCarrier, foreignCarrier])
		const port = createV4vClaimPort({
			createEventId: CREATE_ID,
			read: storeBackedRead(store, queries),
		})

		const discovery = await discoverV4vClaimLegs(port, {
			auction: { sellerPubkey: SELLER, d: LOT_D },
			recipientLockPubkey: RECIPIENT_XONLY,
		})

		expect(port.failure()).toBeNull()
		expect(discovery.moves).toHaveLength(1)
		expect(discovery.moves[0].bidId).toBe(first.id)
		expect(discovery.moves[0].outcome).toBe('settle')
		expect(discovery.moves[0].legs).toHaveLength(1)
		expect(discovery.moves[0].legs[0]).toMatchObject({
			id: KEYSET_ID,
			amount: 64,
			lockPubkey: RECIPIENT_XONLY,
		})
		expect(discovery.moves[0].total).toBe(64)
		expect(discovery.total).toBe(64)
		expect(discovery.refusals.map((refusal) => refusal.refusal)).toContain(V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS)

		// The bid read: the create's `e`, the relay's own cap. Never the 106-char `a`.
		expect(queries[0]).toEqual([{ kinds: [1441], '#e': [CREATE_ID], limit: V4V_CLAIM_READ_LIMIT }])
		// The carrier read: one batched `#bid` REQ for both bids.
		expect(queries[1]).toHaveLength(1)
		expect(queries[1][0].kinds).toEqual([1452])
		expect([...(queries[1][0]['#bid'] as string[])].sort()).toEqual([first.id, second.id].sort())
		expect(queries[1][0].limit).toBe(2 * 4)
		for (const filters of queries) {
			for (const filter of filters) expect(filter['#a']).toBeUndefined()
		}
	})

	test('an auction with no bids is v4vclaim.no_bids, not a relay failure', async () => {
		const { store, queries } = await fixtureStore([])
		const port = createV4vClaimPort({ createEventId: CREATE_ID, read: storeBackedRead(store, queries) })

		const discovery = await discoverV4vClaimLegs(port, {
			auction: COORDINATE,
			recipientLockPubkey: RECIPIENT_XONLY,
		})

		expect(port.failure()).toBeNull()
		expect(discovery.moves).toEqual([])
		expect(discovery.refusals.map((refusal) => refusal.refusal)).toEqual([V4V_CLAIM_REFUSAL_NO_BIDS])
	})

	test('the limit bounds the bid answer', async () => {
		const first = bid(1_700_000_010)
		const second = bid(1_700_000_020)
		const { store, queries } = await fixtureStore([first, second])
		const port = createV4vClaimPort({
			createEventId: CREATE_ID,
			read: storeBackedRead(store, queries),
			limit: 1,
		})

		const ids = await port.readBidIdsForAuction(COORDINATE)

		expect(ids).toHaveLength(1)
		expect(queries[0]).toEqual([{ kinds: [1441], '#e': [CREATE_ID], limit: 1 }])
	})

	test('the carrier read batches #bid and keeps each batch inside the limit', async () => {
		const first = bid(1_700_000_010)
		const second = bid(1_700_000_020)
		const firstCarrier = carrier({
			bidId: first.id,
			outcome: 'settle',
			proofs: [proof(RECIPIENT_LOCK, 8)],
			createdAt: 1_700_000_030,
		})
		const secondCarrier = carrier({
			bidId: second.id,
			outcome: 'settle',
			proofs: [proof(RECIPIENT_LOCK, 16)],
			createdAt: 1_700_000_040,
		})
		const { store, queries } = await fixtureStore([first, second, firstCarrier, secondCarrier])
		const port = createV4vClaimPort({
			createEventId: CREATE_ID,
			read: storeBackedRead(store, queries),
			carrierBatch: 1,
			limit: 3,
		})

		const carriers = await port.readCarriersForBids([first.id, second.id])

		expect(carriers.map((event) => event.id).sort()).toEqual([firstCarrier.id, secondCarrier.id].sort())
		expect(queries).toHaveLength(2)
		for (const filters of queries) {
			expect(filters).toHaveLength(1)
			expect(filters[0]['#bid']).toHaveLength(1)
			// min(limit 3, 1 bid × 4) = 3
			expect(filters[0].limit).toBe(3)
		}
	})

	test('an unreadable relay is a named failure, not a throw', async () => {
		const port = createV4vClaimPort({
			createEventId: CREATE_ID,
			read: {
				async fetch() {
					throw new Error('relay reset by peer')
				},
			},
		})

		const ids = await port.readBidIdsForAuction(COORDINATE)

		expect(ids).toEqual([])
		expect(port.failure()).toEqual({
			refusal: V4V_CLAIM_PORT_REFUSAL_RELAY_UNREADABLE,
			detail: `the bid read for create ${CREATE_ID} failed: relay reset by peer`,
		})
	})
})
