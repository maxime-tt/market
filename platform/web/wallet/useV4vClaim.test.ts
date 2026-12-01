/**
 * `useV4vClaim.test.ts` — the recipient claim host over a fake store and a fake
 * receive.
 *
 * No network: discovery runs through the real port with an injected store-backed
 * read, and the money movement is an injected function with a real spent-proof
 * ledger. The token the host packs is decoded and compared to the discovered
 * legs, so "packs exactly the discovered legs" is asserted on the wire value, not
 * on a call count alone.
 */
import { describe, expect, test } from 'bun:test'
import { MintOperationError, NetworkError, getDecodedToken } from '@cashu/cashu-ts'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import { createMemoryEventStore, type EventStorePort } from '@sdk/core/event-store'
import type { Event } from '@sdk/core/nostr-io'
import { V4V_CLAIM_REFUSAL_NO_BIDS, V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS } from '@sdk/commerce/auctions/arena/v4vClaimDiscovery'
import type { ArenaSettlementProof } from '@sdk/commerce/auctions/arena/arenaSettlementCarrierRead'
import { createV4vClaimHost, v4vClaimOutcomeMessage, type V4vClaimReceive } from './useV4vClaim'
import { createV4vClaimPort } from './v4vClaimPort'

const CREATE_ID = 'cd'.repeat(32)
const LOT_D = 'lot-2'
const MINT_URL = 'https://mint.example'
const KEYSET_ID = '009a1f293253e41e'

const SELLER = getPublicKey(generateSecretKey())
const BIDDER_SK = generateSecretKey()
const COURIER_SK = generateSecretKey()
const COURIER = getPublicKey(COURIER_SK)
const RECIPIENT_SK = generateSecretKey()
const RECIPIENT_XONLY = getPublicKey(RECIPIENT_SK)
const RECIPIENT_PRIVKEY = Array.from(RECIPIENT_SK)
	.map((byte) => byte.toString(16).padStart(2, '0'))
	.join('')
const RECIPIENT_LOCK = `02${RECIPIENT_XONLY}`
const OTHER_LOCK = getPublicKey(generateSecretKey())

const COORDINATE = `1440:${SELLER}:${LOT_D}`

function p2pkSecret(lock: string): string {
	return JSON.stringify(['P2PK', { nonce: '22'.repeat(32), data: lock, tags: [] }])
}

function proof(lock: string, amount: number): ArenaSettlementProof {
	return { id: KEYSET_ID, amount, secret: p2pkSecret(lock), C: `02${'bb'.repeat(32)}`, dleq: null }
}

const RECIPIENT_PROOF = proof(RECIPIENT_LOCK, 64)
const SELLER_PROOF = proof(OTHER_LOCK, 32)

function bid(createdAt = 1_700_000_010): Event {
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

function carrier(bidId: string, proofs: ArenaSettlementProof[], createdAt = 1_700_000_030): Event {
	return finalizeEvent(
		{
			kind: 1452,
			created_at: createdAt,
			tags: [
				['bid', bidId],
				['outcome', 'settle'],
				['p', COURIER],
			],
			content: JSON.stringify({
				schema: 'arena.settlement.v1',
				bid: bidId,
				outcome: 'settle',
				proofs,
				sig: 'ab'.repeat(64),
			}),
		},
		COURIER_SK,
	) as unknown as Event
}

async function storeOf(events: readonly Event[]): Promise<EventStorePort<Event>> {
	const store = createMemoryEventStore<Event>()
	for (const event of events) await store.add(event)
	return store
}

/** A fake receive with the mint's own law: the first receive spends the proofs, the next refuses them. */
function spentLedgerReceive(): { receive: V4vClaimReceive; tokens: string[] } {
	const spent = new Set<string>()
	const tokens: string[] = []
	return {
		tokens,
		receive: async ({ token, mintUrl }) => {
			tokens.push(token)
			const decoded = getDecodedToken(token, [])
			for (const entry of decoded.proofs) {
				if (spent.has(entry.secret)) throw new MintOperationError(110, 'proofs are already spent')
			}
			for (const entry of decoded.proofs) spent.add(entry.secret)
			return {
				amount: decoded.proofs.reduce((sum, entry) => sum + entry.amount.toNumber(), 0),
				mintUrl,
			}
		},
	}
}

function hostOver(store: EventStorePort<Event>, receive: V4vClaimReceive) {
	return createV4vClaimHost({
		auction: { createEventId: CREATE_ID, coordinate: COORDINATE, mintUrl: MINT_URL },
		recipientLockPubkey: RECIPIENT_XONLY,
		privkey: RECIPIENT_PRIVKEY,
		port: createV4vClaimPort({
			createEventId: CREATE_ID,
			read: { fetch: (filters) => store.query(filters) },
		}),
		receive,
	})
}

describe('createV4vClaimHost', () => {
	test('packs exactly the discovered recipient legs, once', async () => {
		const bidEvent = bid()
		const carrierEvent = carrier(bidEvent.id, [RECIPIENT_PROOF, SELLER_PROOF])
		const ledger = spentLedgerReceive()
		const host = hostOver(await storeOf([bidEvent, carrierEvent]), ledger.receive)

		const result = await host.claim()

		expect(result.status).toBe('claimed')
		if (result.status !== 'claimed') return
		expect(result.amount).toBe(64)
		expect(result.mintUrl).toBe(MINT_URL)
		expect(result.moveKeys).toEqual([`${bidEvent.id}\u0000settle`])
		expect(result.refusals).toEqual([])
		expect(v4vClaimOutcomeMessage(result)).toBe('Claimed 64 sats to your wallet.')

		expect(ledger.tokens).toHaveLength(1)
		const decoded = getDecodedToken(ledger.tokens[0], [])
		expect(decoded.mint).toBe(MINT_URL)
		expect(decoded.proofs).toHaveLength(1)
		expect(decoded.proofs[0].secret).toBe(RECIPIENT_PROOF.secret)
		expect(decoded.proofs[0].id).toBe(KEYSET_ID)
		expect(decoded.proofs[0].amount.toNumber()).toBe(64)
	})

	test('no legs: the discovery refusals pass through unchanged', async () => {
		const bidEvent = bid()
		const carrierEvent = carrier(bidEvent.id, [SELLER_PROOF])
		const ledger = spentLedgerReceive()
		const host = hostOver(await storeOf([bidEvent, carrierEvent]), ledger.receive)

		const preview = await host.discover()
		expect(preview.status).toBe('discovered')
		const claim = await host.claim()

		expect(claim.status).toBe('no-legs')
		if (preview.status !== 'discovered' || claim.status !== 'no-legs') return
		expect(claim.coordinate).toBe(COORDINATE)
		expect(claim.refusals).toEqual(preview.discovery.refusals)
		expect(claim.refusals.map((refusal) => refusal.refusal)).toContain(V4V_CLAIM_REFUSAL_NO_MATCHING_PROOFS)
		expect(v4vClaimOutcomeMessage(claim)).toBe('Nothing to claim yet: no settlement carrier holds a share locked to this wallet.')
		expect(ledger.tokens).toEqual([])
	})

	test('no legs: an auction with no bids passes v4vclaim.no_bids through', async () => {
		const ledger = spentLedgerReceive()
		const host = hostOver(await storeOf([]), ledger.receive)

		const result = await host.claim()

		expect(result.status).toBe('no-legs')
		if (result.status !== 'no-legs') return
		expect(result.refusals.map((refusal) => refusal.refusal)).toEqual([V4V_CLAIM_REFUSAL_NO_BIDS])
		expect(ledger.tokens).toEqual([])
	})

	test('a second claim of the same move is receive-refused with the mint reason, never double-spent', async () => {
		const bidEvent = bid()
		const carrierEvent = carrier(bidEvent.id, [RECIPIENT_PROOF, SELLER_PROOF])
		const ledger = spentLedgerReceive()
		const host = hostOver(await storeOf([bidEvent, carrierEvent]), ledger.receive)

		const first = await host.claim()
		const second = await host.claim()

		expect(first.status).toBe('claimed')
		expect(second.status).toBe('receive-refused')
		if (second.status !== 'receive-refused') return
		expect(second.reason).toContain('already spent')
		expect(second.mintUrl).toBe(MINT_URL)
		expect(second.moveKeys).toEqual([`${bidEvent.id}\u0000settle`])
		expect(v4vClaimOutcomeMessage(second)).toContain('The mint refused this claim:')
		// Both claims packed the same single proof; the mint, not a local ledger,
		// refused the second. No local record exists.
		expect(ledger.tokens).toHaveLength(2)
		expect(getDecodedToken(ledger.tokens[1], []).proofs[0].secret).toBe(RECIPIENT_PROOF.secret)
	})

	test('a network failure is mint-unreachable', async () => {
		const bidEvent = bid()
		const carrierEvent = carrier(bidEvent.id, [RECIPIENT_PROOF])
		const host = hostOver(await storeOf([bidEvent, carrierEvent]), async () => {
			throw new NetworkError('fetch failed')
		})

		const result = await host.claim()

		expect(result.status).toBe('mint-unreachable')
		if (result.status !== 'mint-unreachable') return
		expect(result.reason).toBe('fetch failed')
		expect(result.mintUrl).toBe(MINT_URL)
		expect(v4vClaimOutcomeMessage(result)).toContain('The mint could not be reached')
	})

	test('a relay that never answers is relay-unreadable, not no-legs', async () => {
		const host = createV4vClaimHost({
			auction: { createEventId: CREATE_ID, coordinate: COORDINATE, mintUrl: MINT_URL },
			recipientLockPubkey: RECIPIENT_XONLY,
			privkey: RECIPIENT_PRIVKEY,
			port: createV4vClaimPort({
				createEventId: CREATE_ID,
				read: {
					async fetch() {
						throw new Error('relay down')
					},
				},
			}),
			receive: async () => ({ amount: 0, mintUrl: MINT_URL }),
		})

		const discovered = await host.discover()
		const result = await host.claim()

		expect(discovered.status).toBe('relay-unreadable')
		expect(result.status).toBe('relay-unreadable')
		if (result.status !== 'relay-unreadable') return
		expect(result.refusal).toBe('v4vclaim.relay_unreadable')
		expect(result.detail).toContain('relay down')
		expect(v4vClaimOutcomeMessage(result)).toBe('The auction’s settlement carriers could not be read. Try again in a moment.')
	})

	test('a malformed lock key or missing spending key is invalid-input, never a throw', async () => {
		const bidEvent = bid()
		const carrierEvent = carrier(bidEvent.id, [RECIPIENT_PROOF])
		const store = await storeOf([bidEvent, carrierEvent])
		const wrongKey = createV4vClaimHost({
			auction: { createEventId: CREATE_ID, coordinate: COORDINATE, mintUrl: MINT_URL },
			recipientLockPubkey: 'zz',
			privkey: RECIPIENT_PRIVKEY,
			port: createV4vClaimPort({ createEventId: CREATE_ID, read: { fetch: (filters) => store.query(filters) } }),
			receive: async () => ({ amount: 0, mintUrl: MINT_URL }),
		})
		const noKey = createV4vClaimHost({
			auction: { createEventId: CREATE_ID, coordinate: COORDINATE, mintUrl: MINT_URL },
			recipientLockPubkey: RECIPIENT_XONLY,
			privkey: '',
			port: createV4vClaimPort({ createEventId: CREATE_ID, read: { fetch: (filters) => store.query(filters) } }),
			receive: async () => ({ amount: 0, mintUrl: MINT_URL }),
		})

		const badKey = await wrongKey.claim()
		const emptyKey = await noKey.discover()

		expect(badKey.status).toBe('invalid-input')
		expect(emptyKey.status).toBe('invalid-input')
		if (badKey.status !== 'invalid-input' || emptyKey.status !== 'invalid-input') return
		expect(badKey.reason).toContain('hex encoded')
		expect(emptyKey.reason).toBe('a P2PK spending key is required')
	})

	test('an injected receive that credits less than the legs is still the mint result', async () => {
		// The host reports what the receive answered; it never recomputes a credit
		// from the legs, so a mint-side split cannot silently read as "claimed 64".
		const bidEvent = bid()
		const carrierEvent = carrier(bidEvent.id, [RECIPIENT_PROOF])
		const host = hostOver(await storeOf([bidEvent, carrierEvent]), async () => ({
			amount: 0,
			mintUrl: MINT_URL,
		}))

		const result = await host.claim()

		expect(result.status).toBe('claimed')
		if (result.status !== 'claimed') return
		expect(result.amount).toBe(0)
	})
})
