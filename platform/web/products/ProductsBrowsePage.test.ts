import { describe, expect, test } from 'bun:test'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { visitorCategoryTiles } from './ProductsBrowsePage'

function listing(d: string, extra: string[][] = []): NostrEventLike {
	return {
		id: d.padEnd(64, '0'),
		kind: 30402,
		pubkey: 'a'.repeat(64),
		created_at: 1_700_000_000,
		content: '',
		sig: '',
		tags: [['d', d], ['t', 'Bitcoin'], ...extra],
	} as NostrEventLike
}

const countOf = (tiles: ReturnType<typeof visitorCategoryTiles>, name: string) => tiles.find((tile) => tile.name === name)?.count

describe('visitorCategoryTiles (ADR-0048 §6b)', () => {
	const products = [listing('plain'), listing('nsfw', [['content-warning', 'nsfw']])]

	test('an NSFW listing does not count for a visitor who has not turned NSFW on, as on the server', () => {
		expect(countOf(visitorCategoryTiles(products, false), 'Bitcoin')).toBe(1)
	})

	test('it counts once the visitor shows NSFW, because the list below shows it too', () => {
		expect(countOf(visitorCategoryTiles(products, true), 'Bitcoin')).toBe(2)
	})
})
