/**
 * `sdk/commerce/auctions/arena/arenaRepublish.test.ts` — the 1440 re-offer path.
 *
 * No relay, no socket: the signer is a real `finalizeEvent` over a fixed secret
 * key and the publisher is a double that records what it was handed. The proofs
 * are the ones the republish contract turns on — the wire is byte-identical to
 * the stored create, the clock and the signature move, and every dishonest
 * outcome (a hostile signer, a relay that answers for another id, zero ACKs) is
 * a throw, not a silent success.
 */
import { describe, expect, test } from 'bun:test'
import { finalizeEvent, getPublicKey, verifyEvent } from 'nostr-tools/pure'
import { hexToBytes } from '@noble/hashes/utils.js'
import type { Event } from '@sdk/core/nostr-io'
import { ARENA_AUCTION_CREATE_KIND } from '@sdk/commerce/auctions/constants'
import type { ArenaCreatePublisher, ArenaCreateSigner, ArenaCreateWireContent } from './arenaAuctionCreate'
import { republishArenaCreate, selectArenaRepublishRoot, type StoredArenaCreate } from './arenaRepublish'

const SELLER_SK = hexToBytes('11'.repeat(32))
const SELLER = getPublicKey(SELLER_SK)
const OTHER_SK = hexToBytes('22'.repeat(32))
const RELAY_A = 'wss://relay-a.test'
const RELAY_B = 'wss://relay-b.test'
const NOW = 1_800_000_000
const STORED_AT = NOW - 3_600
const D = 'lot-1'

const signer: ArenaCreateSigner = {
	pubkey: SELLER,
	sign: async (template) => finalizeEvent(template, SELLER_SK) as unknown as Event,
}

function publisher(acks: { url: string; accepted: boolean; message?: string }[]): ArenaCreatePublisher & { sent: Event[] } {
	const sent: Event[] = []
	return {
		sent,
		publish: async (event) => {
			sent.push(event)
			return { id: event.id, acks }
		},
	}
}

function stored(over: Partial<StoredArenaCreate> = {}): StoredArenaCreate {
	return {
		id: 'ab'.repeat(32),
		pubkey: SELLER,
		created_at: STORED_AT,
		tags: [['d', D]],
		content: JSON.stringify({
			auction_id: D,
			title: 'A handmade mug',
			description: 'Wheel-thrown stoneware.',
			sellerWallet: '02' + 'ab'.repeat(32),
		}),
		...over,
	}
}

// ---------- The wire is verbatim ------------------------------------------

describe('republishArenaCreate', () => {
	test('copies tags and content byte for byte, and moves only created_at, id and sig', async () => {
		const source = stored()
		const pub = publisher([{ url: RELAY_A, accepted: true }])

		const result = await republishArenaCreate(source, { signer, publisher: pub, relays: [RELAY_A, RELAY_B], now: NOW })

		const sent = pub.sent[0]
		expect(sent.kind).toBe(ARENA_AUCTION_CREATE_KIND)
		expect(sent.pubkey).toBe(SELLER)
		expect(sent.tags).toEqual(source.tags)
		expect(JSON.stringify(sent.tags)).toBe(JSON.stringify(source.tags))
		expect(sent.content).toBe(source.content)
		expect(sent.created_at).toBe(NOW)
		expect(sent.created_at).not.toBe(source.created_at)
		expect(sent.id).not.toBe(source.id)
		expect(verifyEvent(sent)).toBe(true)

		expect(result.eventId).toBe(sent.id)
		expect(result.rootId).toBe(sent.id)
		expect(result.d).toBe(D)
		expect(result.coordinate).toBe(`1440:${SELLER}:${D}`)
		expect(result.content).toEqual(JSON.parse(source.content))
		expect(result.tags).toBe(source.tags)
		expect(result.outcome).toBe('accepted')
		expect(result.acceptedBy).toEqual([RELAY_A])
		expect(result.totalRelays).toBe(2)
	})

	test('an e-tagged create reports its e tag as the root id', async () => {
		const rootId = 'cd'.repeat(32)
		const pub = publisher([{ url: RELAY_A, accepted: true }])
		const result = await republishArenaCreate(
			stored({
				tags: [
					['d', D],
					['e', rootId],
				],
			}),
			{
				signer,
				publisher: pub,
				relays: [RELAY_A],
				now: NOW,
			},
		)
		expect(result.rootId).toBe(rootId)
		expect(result.eventId).not.toBe(rootId)
	})

	test('reports each relay that refused', async () => {
		const pub = publisher([
			{ url: RELAY_A, accepted: true },
			{ url: RELAY_B, accepted: false, message: 'blocked: duplicate' },
		])
		const result = await republishArenaCreate(stored(), { signer, publisher: pub, relays: [RELAY_A, RELAY_B], now: NOW })
		expect(result.rejected).toEqual([{ url: RELAY_B, message: 'blocked: duplicate' }])
	})

	test('a stored announcement the chain refuses is normalised; a valid one stays verbatim', async () => {
		// A draft signed and stored before the app mirrored `MaxCreateRelays` carries
		// a list the chain refuses, and re-offering it verbatim would fail forever.
		const relay = (n: number) => `wss://relay-${String(n).padStart(2, '0')}.test`
		const oversized = {
			auction_id: D,
			title: 'A handmade mug',
			description: 'Wheel-thrown stoneware.',
			sellerWallet: '02' + 'ab'.repeat(32),
			relays: Array.from({ length: 11 }, (_, i) => relay(i)),
		}
		const source = stored({ content: JSON.stringify(oversized) })
		const pub = publisher([{ url: RELAY_A, accepted: true }])
		const result = await republishArenaCreate(source, { signer, publisher: pub, relays: [RELAY_A], now: NOW })

		const sent = pub.sent[0]!
		expect(sent.content).not.toBe(source.content)
		const parsed = JSON.parse(sent.content) as ArenaCreateWireContent
		const relays = parsed.relays ?? []
		expect(relays).toHaveLength(8)
		expect(relays[0]).toBe(relay(0))
		expect(verifyEvent(sent)).toBe(true)
		// Everything but the announcement is untouched.
		expect(parsed.title).toBe(oversized.title)
		expect(parsed.sellerWallet).toBe(oversized.sellerWallet)
		expect(result.content).toEqual(parsed)
	})

	// ---------- Refusals ------------------------------------------------------

	test('fails closed when no relay accepted it', async () => {
		const pub = publisher([{ url: RELAY_A, accepted: false, message: 'blocked: no' }])
		await expect(republishArenaCreate(stored(), { signer, publisher: pub, relays: [RELAY_A], now: NOW })).rejects.toThrow(
			/No relay accepted the auction republish/,
		)
	})

	test('fails closed when no relay answered at all', async () => {
		const pub = publisher([])
		await expect(republishArenaCreate(stored(), { signer, publisher: pub, relays: [RELAY_A], now: NOW })).rejects.toThrow(
			/No relay accepted the auction republish/,
		)
	})

	test('refuses a signer that is not the create’s author', async () => {
		await expect(
			republishArenaCreate(stored(), {
				signer: { ...signer, pubkey: 'ff'.repeat(32) },
				publisher: publisher([{ url: RELAY_A, accepted: true }]),
				relays: [RELAY_A],
				now: NOW,
			}),
		).rejects.toThrow(/not the create's author/)
	})

	test('refuses a hostile signer that returns a different event', async () => {
		const hostile: ArenaCreateSigner = {
			pubkey: SELLER,
			sign: async (template) => finalizeEvent(template, OTHER_SK) as unknown as Event,
		}
		const pub = publisher([{ url: RELAY_A, accepted: true }])
		await expect(republishArenaCreate(stored(), { signer: hostile, publisher: pub, relays: [RELAY_A], now: NOW })).rejects.toThrow(
			/not the create that was validated/,
		)
		expect(pub.sent).toHaveLength(0)
	})

	test('refuses a publisher that answers for another id', async () => {
		const pub: ArenaCreatePublisher = { publish: async () => ({ id: 'ef'.repeat(32), acks: [{ url: RELAY_A, accepted: true }] }) }
		await expect(republishArenaCreate(stored(), { signer, publisher: pub, relays: [RELAY_A], now: NOW })).rejects.toThrow(/answered for/)
	})

	test('refuses a stored create with no d tag', async () => {
		await expect(
			republishArenaCreate(stored({ tags: [['t', 'x']] }), {
				signer,
				publisher: publisher([{ url: RELAY_A, accepted: true }]),
				relays: [RELAY_A],
				now: NOW,
			}),
		).rejects.toThrow(/no d tag/)
	})

	test('refuses a stored content that is not a JSON object', async () => {
		await expect(
			republishArenaCreate(stored({ content: 'not json' }), {
				signer,
				publisher: publisher([{ url: RELAY_A, accepted: true }]),
				relays: [RELAY_A],
				now: NOW,
			}),
		).rejects.toThrow(/not valid JSON/)
	})

	test('one clock reading stamps the event', async () => {
		const pub = publisher([{ url: RELAY_A, accepted: true }])
		await republishArenaCreate(stored(), { signer, publisher: pub, relays: [RELAY_A], now: NOW + 5 })
		expect(pub.sent[0].created_at).toBe(NOW + 5)
	})
})

// ---------- Root selection -------------------------------------------------

describe('selectArenaRepublishRoot', () => {
	const root = (id: string, created_at: number) => ({ id, tags: [['d', D]], created_at })
	const edit = (id: string, created_at: number) => ({
		id,
		tags: [
			['d', D],
			['e', 'ab'.repeat(32)],
		],
		created_at,
	})

	test('is null for no candidates', () => {
		expect(selectArenaRepublishRoot([])).toBeNull()
	})

	test('prefers the create with no e tag', () => {
		const chosen = selectArenaRepublishRoot([edit('edit', 100), root('root', 200)])
		expect(chosen?.id).toBe('root')
	})

	test('breaks a tie between roots by the smallest created_at', () => {
		const chosen = selectArenaRepublishRoot([root('newer', 300), root('older', 100), root('middle', 200)])
		expect(chosen?.id).toBe('older')
	})

	test('falls back to the smallest created_at overall when every create has an e tag', () => {
		const chosen = selectArenaRepublishRoot([edit('newer', 300), edit('older', 100)])
		expect(chosen?.id).toBe('older')
	})

	test('returns the create itself, not a copy', () => {
		const candidate = root('only', 100)
		expect(selectArenaRepublishRoot([candidate])).toBe(candidate)
	})
})
