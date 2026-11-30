import { describe, expect, test } from 'bun:test'
import type { NostrEventLike } from '@sdk/core/nostr/eventLike'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import type { CategoryTile } from '@ui/products/category-tiles'
import { categoryTilesFor, indexCategoryTiles, visitorCategoryTiles } from './ProductsBrowsePage'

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

describe('indexCategoryTiles (the index → tile mapping)', () => {
	const tiles = indexCategoryTiles({
		counts: [
			{ tag: 'bitcoin', count: 438 },
			{ tag: 'art', count: 307 },
			{ tag: 'cocot', count: 99 },
		],
		images: { bitcoin: 'https://example.test/b.png', art: 'https://example.test/a.png', cocot: 'https://example.test/c.png' },
	})

	test('one tile per app category, ordered by the index’s own count', () => {
		expect(tiles).toHaveLength(PRODUCT_CATEGORIES.length)
		expect(tiles.slice(0, 2)).toEqual([
			{ name: 'Bitcoin', count: 438, imageUrl: 'https://example.test/b.png' },
			{ name: 'Art', count: 307, imageUrl: 'https://example.test/a.png' },
		])
	})

	test('a tag that names no app category counts for nothing and brings no picture', () => {
		expect(tiles.some((tile) => tile.imageUrl === 'https://example.test/c.png')).toBe(false)
		expect(tiles.find((tile) => tile.name === 'Other')).toEqual({ name: 'Other', count: 0 })
	})

	test('a multi-word category matches through its slug, because the index lowercases its tags', () => {
		const food = indexCategoryTiles({
			counts: [{ tag: 'food & drink', count: 12 }],
			images: { 'food & drink': 'https://example.test/f.png' },
		}).find((tile) => tile.name === 'Food & Drink')
		expect(food).toEqual({ name: 'Food & Drink', count: 12, imageUrl: 'https://example.test/f.png' })
	})

	test('a tile whose category the index counted nothing for states no picture', () => {
		const art = indexCategoryTiles({ counts: [], images: { art: 'https://example.test/a.png' } }).find((tile) => tile.name === 'Art')
		expect(art).toEqual({ name: 'Art', count: 0 })
	})
})

describe('categoryTilesFor (the provider gate)', () => {
	const relayTiles: CategoryTile[] = [{ name: 'Bitcoin', count: 1 }]
	const indexTiles: CategoryTile[] = [{ name: 'Bitcoin', count: 438 }]

	test('the index provider states the index tiles, never the relay scan they replace', () => {
		expect(
			categoryTilesFor({ provider: 'rabbithole', indexTiles, seedTiles: relayTiles, products: [listing('plain')], showNSFWContent: false }),
		).toEqual(indexTiles)
	})

	test('the index provider keeps the server snapshot until the index answers', () => {
		expect(categoryTilesFor({ provider: 'rabbithole', seedTiles: relayTiles, showNSFWContent: false })).toEqual(relayTiles)
		expect(categoryTilesFor({ provider: 'rabbithole', showNSFWContent: false })).toEqual([])
	})

	test('the local provider is unchanged: the snapshot, else this page’s own read', () => {
		expect(categoryTilesFor({ provider: 'local', indexTiles, seedTiles: relayTiles, showNSFWContent: false })).toEqual(relayTiles)
		const tiles = categoryTilesFor({ provider: 'local', products: [listing('plain')], showNSFWContent: false })
		expect(countOf(tiles, 'Bitcoin')).toBe(1)
	})
})
