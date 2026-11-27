/**
 * `platform/web/auctions/auctionPublishRepublish.test.ts` — the web republish
 * wiring's refusals and root selection.
 *
 * No socket: the read seam and the publisher are the injected doubles
 * (`republishStoredAuctionCreate` takes both), while the **real** signer
 * (`finalizeEvent`) signs what is offered, so the re-offer itself is proven to be
 * the create that was read. The target is the frozen `RepublishAuctionTarget`.
 */
import { describe, expect, test } from 'bun:test'
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure'
import { hexToBytes } from '@noble/hashes/utils.js'
import type { Event } from '@sdk/core/nostr-io'
import type { ArenaCreatePublisher, ArenaCreateSigner } from '@sdk/commerce/auctions/arena'
import type { StoredArenaCreate } from '@sdk/commerce/auctions/arena/arenaRepublish'
import { republishStoredAuctionCreate, type RepublishAuctionTarget } from '@platform/web/auctions/auctionPublish'

const SELLER_SK = hexToBytes('11'.repeat(32))
const SELLER = getPublicKey(SELLER_SK)
const RELAY_A = 'wss://relay-a.test'
const RELAY_B = 'wss://relay-b.test'
const D = 'lot-1'
const TARGET: RepublishAuctionTarget = { seller: SELLER, d: D }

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
		created_at: 1_800_000_000,
		tags: [['d', D]],
		content: JSON.stringify({ auction_id: D, title: 'A handmade mug' }),
		...over,
	}
}

function deps(creates: StoredArenaCreate[], pub: ArenaCreatePublisher) {
	return { read: async () => creates, signer, publisher: pub, relays: [RELAY_A, RELAY_B], now: 1_800_000_500 }
}

describe('republishStoredAuctionCreate', () => {
	test('re-offers the root form — the no-e create, then the smallest created_at', async () => {
		const pub = publisher([{ url: RELAY_A, accepted: true }])
		const creates = [
			stored({
				id: 'edit',
				tags: [
					['d', D],
					['e', 'cd'.repeat(32)],
				],
				created_at: 100,
				content: JSON.stringify({ auction_id: D, title: 'edit' }),
			}),
			stored({ id: 'newer-root', created_at: 300, content: JSON.stringify({ auction_id: D, title: 'newer root' }) }),
			stored({ id: 'older-root', created_at: 200, content: JSON.stringify({ auction_id: D, title: 'older root' }) }),
		]
		const result = await republishStoredAuctionCreate(TARGET, deps(creates, pub))

		const sent = pub.sent[0]
		expect(sent.content).toBe(JSON.stringify({ auction_id: D, title: 'older root' }))
		expect(result.content.title).toBe('older root')
		expect(result.coordinate).toBe(`1440:${SELLER}:${D}`)
		expect(result.acceptedBy).toEqual([RELAY_A])
		expect(result.totalRelays).toBe(2)
	})

	test('throws when no stored create was read', async () => {
		const pub = publisher([{ url: RELAY_A, accepted: true }])
		await expect(republishStoredAuctionCreate(TARGET, deps([], pub))).rejects.toThrow(
			/No stored auction create for .*there is nothing to republish/,
		)
		expect(pub.sent).toHaveLength(0)
	})

	test('fails closed when no relay accepted the re-offer', async () => {
		const pub = publisher([{ url: RELAY_A, accepted: false, message: 'blocked: duplicate' }])
		await expect(republishStoredAuctionCreate(TARGET, deps([stored()], pub))).rejects.toThrow(/No relay accepted the auction republish/)
	})

	test('stamps the injected clock and leaves tags/content untouched', async () => {
		const pub = publisher([{ url: RELAY_A, accepted: true }])
		const source = stored({ tags: [['d', D]], content: JSON.stringify({ auction_id: D, title: 'A handmade mug' }) })
		await republishStoredAuctionCreate(TARGET, deps([source], pub))
		expect(pub.sent[0].created_at).toBe(1_800_000_500)
		expect(pub.sent[0].tags).toEqual(source.tags)
		expect(pub.sent[0].content).toBe(source.content)
	})
})
