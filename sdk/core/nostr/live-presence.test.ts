import { describe, test, expect } from 'bun:test'
import {
	LIVE_ACTIVITY_KIND,
	LIVE_ACTIVITY_DTAG_MAX_LENGTH,
	buildLiveActivityDTag,
} from '@sdk/core/nostr/nip53'
import {
	LIVE_PRESENCE_DTAG_PREFIX,
	LIVE_PRESENCE_HEARTBEAT_SECONDS,
	LIVE_PRESENCE_FRESHNESS_SECONDS,
	LIVE_PRESENCE_CLOCK_TOLERANCE_SECONDS,
	buildLivePresenceDTag,
	buildLivePresenceCoord,
	buildLivePresenceTags,
	parseLivePresence,
	isSellerAuthoredPresence,
	sellerOfAuctionCoord,
	isLivePresenceFresh,
	deriveLivePresenceView,
} from '@sdk/core/nostr/live-presence'

const SELLER = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)
const AUCTION_COORD = `1440:${SELLER}:my-auction-123`
const NOW = 1_800_000_000

const event = (overrides: Record<string, unknown> = {}): any => ({
	pubkey: SELLER,
	created_at: NOW,
	tags: [
		['d', buildLivePresenceDTag(AUCTION_COORD)],
		['a', AUCTION_COORD],
		['status', 'live'],
		['streaming', 'https://example.com/live.m3u8'],
	],
	...overrides,
})

describe('live-presence', () => {
	describe('addressing', () => {
		test('uses its own d prefix, distinct from the CVM series', () => {
			const presence = buildLivePresenceDTag(AUCTION_COORD)
			const cvm = buildLiveActivityDTag(AUCTION_COORD)
			expect(presence.startsWith(`${LIVE_PRESENCE_DTAG_PREFIX}:`)).toBe(true)
			expect(presence).not.toBe(cvm)
		})

		test('fits the relay tag-index budget', () => {
			expect(buildLivePresenceDTag(AUCTION_COORD).length).toBeLessThanOrEqual(LIVE_ACTIVITY_DTAG_MAX_LENGTH)
		})

		test('is deterministic from the auction coordinate', () => {
			expect(buildLivePresenceDTag(AUCTION_COORD)).toBe(buildLivePresenceDTag(AUCTION_COORD))
		})

		test('builds the addressable coordinate from the seller', () => {
			expect(buildLivePresenceCoord(SELLER, AUCTION_COORD)).toBe(
				`${LIVE_ACTIVITY_KIND}:${SELLER}:${buildLivePresenceDTag(AUCTION_COORD)}`,
			)
		})

		test('reads the seller segment of the auction coordinate', () => {
			expect(sellerOfAuctionCoord(AUCTION_COORD)).toBe(SELLER)
			expect(sellerOfAuctionCoord('not-a-coord')).toBeNull()
		})
	})

	describe('buildLivePresenceTags', () => {
		const base = {
			auctionCoord: AUCTION_COORD,
			sellerPubkey: SELLER,
			title: 'Live lot',
			summary: 'A lot',
			image: 'https://example.com/pic.png',
			status: 'live' as const,
			startsAt: 1_799_999_000,
			maxEndAt: 1_800_001_000,
			relays: ['wss://relay.example'],
			streamingUrl: 'https://example.com/live.m3u8',
			recordingUrl: null,
		}

		test('carries streaming while live', () => {
			const tags = buildLivePresenceTags(base)
			expect(tags.find((t) => t[0] === 'streaming')?.[1]).toBe('https://example.com/live.m3u8')
			expect(tags.find((t) => t[0] === 'recording')).toBeUndefined()
		})

		test('drops streaming and carries recording when kept', () => {
			const tags = buildLivePresenceTags({ ...base, streamingUrl: null, recordingUrl: 'https://example.com/index.m3u8' })
			expect(tags.find((t) => t[0] === 'streaming')).toBeUndefined()
			expect(tags.find((t) => t[0] === 'recording')?.[1]).toBe('https://example.com/index.m3u8')
		})

		test('keeps the lot window in status', () => {
			const tags = buildLivePresenceTags({ ...base, status: 'planned' })
			expect(tags.find((t) => t[0] === 'status')?.[1]).toBe('planned')
		})

		test('names the seller as Host', () => {
			const tags = buildLivePresenceTags(base)
			expect(tags.find((t) => t[0] === 'p')?.[1]).toBe(SELLER)
			expect(tags.find((t) => t[0] === 'p')?.[3]).toBe('Host')
		})
	})

	describe('parseLivePresence', () => {
		test('round-trips the streaming URL', () => {
			const parsed = parseLivePresence(event())
			expect(parsed.streaming).toBe('https://example.com/live.m3u8')
			expect(parsed.recording).toBeUndefined()
			expect(parsed.auctionCoord).toBe(AUCTION_COORD)
			expect(parsed.createdAt).toBe(NOW)
		})

		test('round-trips a recording', () => {
			const parsed = parseLivePresence(event({ tags: [['d', 'presence:x'], ['a', AUCTION_COORD], ['recording', 'https://example.com/index.m3u8']] }))
			expect(parsed.recording).toBe('https://example.com/index.m3u8')
			expect(parsed.streaming).toBeUndefined()
		})
	})

	describe('isSellerAuthoredPresence', () => {
		test('accepts the seller', () => {
			expect(isSellerAuthoredPresence(event(), AUCTION_COORD)).toBe(true)
		})

		test('rejects another author', () => {
			expect(isSellerAuthoredPresence(event({ pubkey: OTHER }), AUCTION_COORD)).toBe(false)
		})

		test('rejects an event whose a tag names a different lot', () => {
			const other = event({ tags: [['d', 'presence:x'], ['a', `1440:${SELLER}:another-lot`]] })
			expect(isSellerAuthoredPresence(other, AUCTION_COORD)).toBe(false)
		})

		test('rejects a malformed coordinate', () => {
			expect(isSellerAuthoredPresence(event(), 'nope')).toBe(false)
		})
	})

	describe('isLivePresenceFresh', () => {
		test('is fresh inside the window', () => {
			expect(isLivePresenceFresh(NOW - 30, NOW)).toBe(true)
		})

		test('is stale past freshness plus tolerance', () => {
			expect(isLivePresenceFresh(NOW - LIVE_PRESENCE_FRESHNESS_SECONDS - LIVE_PRESENCE_CLOCK_TOLERANCE_SECONDS - 1, NOW)).toBe(false)
		})

		test('tolerates a publisher clock slightly ahead', () => {
			expect(isLivePresenceFresh(NOW + LIVE_PRESENCE_CLOCK_TOLERANCE_SECONDS, NOW)).toBe(true)
			expect(isLivePresenceFresh(NOW + LIVE_PRESENCE_CLOCK_TOLERANCE_SECONDS + 1, NOW)).toBe(false)
		})

		test('treats a missing timestamp as stale', () => {
			expect(isLivePresenceFresh(0, NOW)).toBe(false)
		})
	})

	describe('deriveLivePresenceView', () => {
		const at = (createdAt: number, streaming = true, recording = false) =>
			parseLivePresence(
				event({
					created_at: createdAt,
					tags: [
						['d', 'presence:x'],
						['a', AUCTION_COORD],
						['status', 'live'],
						...(streaming ? [['streaming', 'https://example.com/live.m3u8']] : []),
						...(recording ? [['recording', 'https://example.com/index.m3u8']] : []),
					],
				}),
			)

		test('none when there is no presence', () => {
			expect(deriveLivePresenceView({ presence: null, windowEnded: false, now: NOW })).toBe('none')
		})

		test('live when streaming and fresh', () => {
			expect(deriveLivePresenceView({ presence: at(NOW - 10), windowEnded: false, now: NOW })).toBe('live')
		})

		test('offline when the heartbeat stopped', () => {
			const stale = NOW - LIVE_PRESENCE_FRESHNESS_SECONDS - LIVE_PRESENCE_CLOCK_TOLERANCE_SECONDS - 1
			expect(deriveLivePresenceView({ presence: at(stale), windowEnded: false, now: NOW })).toBe('offline')
		})

		test('announced when there is no streaming and no recording', () => {
			expect(deriveLivePresenceView({ presence: at(NOW - 3600, false), windowEnded: false, now: NOW })).toBe('announced')
		})

		test('recording when the stream ended and a recording was kept', () => {
			expect(deriveLivePresenceView({ presence: at(NOW - 3600, false, true), windowEnded: false, now: NOW })).toBe('recording')
		})

		test('ended when the window closed, even if a heartbeat looks fresh', () => {
			expect(deriveLivePresenceView({ presence: at(NOW - 5), windowEnded: true, now: NOW })).toBe('ended')
		})

		test('ended when the seller published status ended', () => {
			const p = parseLivePresence(event({ tags: [['d', 'presence:x'], ['a', AUCTION_COORD], ['status', 'ended']] }))
			expect(deriveLivePresenceView({ presence: p, windowEnded: false, now: NOW })).toBe('ended')
		})

		test('the heartbeat cadence is a third of the freshness window', () => {
			expect(LIVE_PRESENCE_HEARTBEAT_SECONDS * 3).toBe(LIVE_PRESENCE_FRESHNESS_SECONDS)
		})
	})
})
