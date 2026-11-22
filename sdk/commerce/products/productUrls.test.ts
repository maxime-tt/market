import { describe, expect, test } from 'bun:test'
import { nip19 } from 'nostr-tools'
import {
	FALLBACK_CATEGORY_SLUG,
	MAX_TITLE_SLUG_LENGTH,
	PRODUCT_CODE_LENGTH,
	categoryNameFromSlug,
	categoryPath,
	categorySlug,
	categoryTagFromSlug,
	chooseAmongCodeMatches,
	fullProductCode,
	isCanonicalPath,
	isProductCode,
	legacyProductPath,
	mainCategory,
	parseLegacyProductRef,
	parseProductAddress,
	parseProductSlug,
	parseProductsPath,
	pickProductForCode,
	productAddress,
	productCode,
	productCodeMatches,
	productPath,
	productPathFromParts,
	slugify,
	titleSlug,
} from './productUrls'

const SELLER = 'a'.repeat(64)
const OTHER_SELLER = 'b'.repeat(64)

function listing(overrides: { pubkey?: string; d?: string; title?: string; t?: string[]; created_at?: number; kind?: number } = {}) {
	return {
		kind: overrides.kind ?? 30402,
		pubkey: overrides.pubkey ?? SELLER,
		created_at: overrides.created_at ?? 1,
		tags: [
			['d', overrides.d ?? 'miner-1'],
			['title', overrides.title ?? 'Bitcoin Miner'],
			...(overrides.t ?? ['Bitcoin']).map((t) => ['t', t]),
		],
	}
}

describe('slugify', () => {
	test('lowercases, reads & as "and" and collapses other characters to single dashes', () => {
		expect(slugify('Food & Drink')).toBe('food-and-drink')
		expect(slugify('Home & Technology')).toBe('home-and-technology')
		expect(slugify('  Sports & Outside!! ')).toBe('sports-and-outside')
		expect(slugify('Bitcoin')).toBe('bitcoin')
	})

	test('drops accents and leaves nothing for symbol-only input', () => {
		expect(slugify('Crème Brûlée')).toBe('creme-brulee')
		expect(slugify('⚡🧡')).toBe('')
	})
})

describe('category slugs', () => {
	test('every PRODUCT_CATEGORIES name round-trips through its slug', () => {
		for (const name of [
			'Bitcoin',
			'Art',
			'Clothing',
			'Food & Drink',
			'Home & Technology',
			'Health & Beauty',
			'Sports & Outside',
			'Services',
			'Other',
		]) {
			expect(categoryNameFromSlug(categorySlug(name))).toBe(name as never)
		}
		expect(categoryPath('Bitcoin')).toBe('/products/bitcoin')
		expect(categoryPath('Food & Drink')).toBe('/products/food-and-drink')
	})

	test('a known category matches whatever its case', () => {
		expect(categorySlug('bitcoin')).toBe('bitcoin')
		expect(categorySlug('FOOD & DRINK')).toBe('food-and-drink')
	})

	test('other tags are slugified; empty or missing tags fall back to "other"', () => {
		expect(categorySlug('3D Printing')).toBe('3d-printing')
		expect(categorySlug('')).toBe(FALLBACK_CATEGORY_SLUG)
		expect(categorySlug(undefined)).toBe(FALLBACK_CATEGORY_SLUG)
		expect(categorySlug('⚡')).toBe(FALLBACK_CATEGORY_SLUG)
	})

	test('the #t value for a slug is the category name, or the slug itself', () => {
		expect(categoryTagFromSlug('food-and-drink')).toBe('Food & Drink')
		expect(categoryTagFromSlug('Bitcoin')).toBe('Bitcoin')
		expect(categoryTagFromSlug('electronics')).toBe('electronics')
	})
})

describe('title slugs', () => {
	test('long titles are cut at a dash boundary', () => {
		const slug = titleSlug('A very long title about a hand made Bitcoin miner with extra fans and a wooden case and more')
		expect(slug.length).toBeLessThanOrEqual(MAX_TITLE_SLUG_LENGTH)
		expect(slug.endsWith('-')).toBe(false)
		expect(slug.startsWith('a-very-long-title-about')).toBe(true)
	})

	test('an empty title becomes "product"', () => {
		expect(titleSlug('')).toBe('product')
		expect(titleSlug('🧡')).toBe('product')
	})
})

describe('product code', () => {
	test('is 8 lowercase base32 characters derived from pubkey and d tag only', () => {
		const code = productCode(SELLER, 'miner-1')
		expect(code).toHaveLength(PRODUCT_CODE_LENGTH)
		expect(isProductCode(code)).toBe(true)
		expect(code).toMatch(/^[0-9a-hjkmnp-tv-z]+$/)
		expect(fullProductCode(SELLER, 'miner-1')).toHaveLength(52)
		// Deterministic, and different for another d tag or seller.
		expect(productCode(SELLER, 'miner-1')).toBe(code)
		expect(productCode(SELLER, 'miner-2')).not.toBe(code)
		expect(productCode(OTHER_SELLER, 'miner-1')).not.toBe(code)
	})

	test('survives an edit: title, category and created_at do not change it', () => {
		const before = productPath(listing({ title: 'Bitcoin Miner', t: ['Bitcoin'], created_at: 1 }))
		const after = productPath(listing({ title: 'Bitcoin Miner K7', t: ['Home & Technology'], created_at: 2 }))
		expect(before.split('-').pop()).toBe(after.split('-').pop()!)
	})

	test('matches by prefix, so longer codes keep working and short ones are refused', () => {
		const full = fullProductCode(SELLER, 'miner-1')
		expect(productCodeMatches(full.slice(0, 8), SELLER, 'miner-1')).toBe(true)
		expect(productCodeMatches(full.slice(0, 12), SELLER, 'miner-1')).toBe(true)
		expect(productCodeMatches(full.slice(0, 12).toUpperCase(), SELLER, 'miner-1')).toBe(true)
		expect(productCodeMatches(full.slice(0, 7), SELLER, 'miner-1')).toBe(false)
		expect(productCodeMatches(productCode(SELLER, 'other'), SELLER, 'miner-1')).toBe(false)
	})
})

describe('productPath', () => {
	test('is /products/<main category>/<title>-<code>', () => {
		const code = productCode(SELLER, 'miner-1')
		expect(productPath(listing())).toBe(`/products/bitcoin/bitcoin-miner-${code}`)
		expect(productPath(listing({ title: 'Coffee & Cake', t: ['Food & Drink', 'Bitcoin'] }))).toBe(
			`/products/food-and-drink/coffee-and-cake-${code}`,
		)
	})

	test('uses the first t tag even when it is not a known category', () => {
		const event = listing({ t: ['3D Printing', 'Bitcoin'] })
		expect(mainCategory(event)).toBe('3D Printing')
		expect(productPath(event)).toStartWith('/products/3d-printing/')
	})

	test('a listing with no t tag goes under "other"', () => {
		expect(productPath(listing({ t: [] }))).toStartWith('/products/other/bitcoin-miner-')
	})

	test('productPathFromParts agrees with productPath', () => {
		expect(productPathFromParts({ pubkey: SELLER, d: 'miner-1', title: 'Bitcoin Miner', categories: ['Bitcoin'] })).toBe(
			productPath(listing()),
		)
	})

	test('legacyProductPath keeps the old shape', () => {
		expect(legacyProductPath('f'.repeat(64))).toBe(`/products/${'f'.repeat(64)}`)
	})
})

describe('parsing', () => {
	test('splits a slug segment at its last dash', () => {
		expect(parseProductSlug('bitcoin-miner-k7f3q2ab')).toEqual({ titleSlug: 'bitcoin-miner', code: 'k7f3q2ab' })
		expect(parseProductSlug('k7f3q2ab')).toEqual({ titleSlug: '', code: 'k7f3q2ab' })
		expect(parseProductSlug('bitcoin-miner')).toBeNull()
		// i, l, o and u are not in the alphabet.
		expect(parseProductSlug('x-k7f3q2ai')).toBeNull()
	})

	test('recognises legacy event ids and kind 30402 naddrs', () => {
		const id = 'C'.repeat(64)
		expect(parseLegacyProductRef(id)).toEqual({ type: 'event-id', id: id.toLowerCase() })
		const naddr = nip19.naddrEncode({ kind: 30402, pubkey: SELLER, identifier: 'miner-1' })
		expect(parseLegacyProductRef(naddr)).toEqual({ type: 'address', pubkey: SELLER, d: 'miner-1' })
		expect(parseLegacyProductRef(nip19.naddrEncode({ kind: 30023, pubkey: SELLER, identifier: 'x' }))).toBeNull()
		expect(parseLegacyProductRef('bitcoin')).toBeNull()
		expect(parseLegacyProductRef('naddr1broken')).toBeNull()
	})

	test('classifies whole /products paths', () => {
		expect(parseProductsPath('/products')).toEqual({ type: 'index' })
		expect(parseProductsPath('/products/bitcoin')).toEqual({ type: 'category', slug: 'bitcoin' })
		expect(parseProductsPath(`/products/${'a'.repeat(64)}`)).toEqual({ type: 'legacy', ref: { type: 'event-id', id: 'a'.repeat(64) } })
		expect(parseProductsPath('/products/bitcoin/bitcoin-miner-k7f3q2ab')).toEqual({
			type: 'product',
			categorySlug: 'bitcoin',
			titleSlug: 'bitcoin-miner',
			code: 'k7f3q2ab',
		})
		expect(parseProductsPath('/products/bitcoin/no-code')).toEqual({ type: 'unknown' })
		expect(parseProductsPath('/auctions/x')).toEqual({ type: 'unknown' })
	})

	test('addresses round-trip', () => {
		expect(parseProductAddress(productAddress(SELLER, 'a:b'))).toEqual({ pubkey: SELLER, d: 'a:b' })
		expect(parseProductAddress('30023:x:y')).toBeNull()
	})

	test('canonical comparison ignores case, trailing slashes and the query string', () => {
		expect(isCanonicalPath('/products/Bitcoin/Bitcoin-Miner-K7F3Q2AB/', '/products/bitcoin/bitcoin-miner-k7f3q2ab')).toBe(true)
		expect(isCanonicalPath('/products/art/bitcoin-miner-k7f3q2ab', '/products/bitcoin/bitcoin-miner-k7f3q2ab')).toBe(false)
	})
})

describe('pickProductForCode', () => {
	test('finds the listing for a code and ignores the rest', () => {
		const wanted = listing({ d: 'miner-1' })
		const others = [listing({ d: 'miner-2' }), listing({ pubkey: OTHER_SELLER, d: 'miner-1' })]
		expect(pickProductForCode(productCode(SELLER, 'miner-1'), [...others, wanted])).toBe(wanted)
		expect(pickProductForCode(productCode(SELLER, 'nope'), [...others, wanted])).toBeNull()
	})

	test('uses the newest version of an address and skips other kinds', () => {
		const old = listing({ created_at: 1, title: 'Old' })
		const fresh = listing({ created_at: 5, title: 'New' })
		const wrongKind = { ...listing({ created_at: 9 }), kind: 1 }
		expect(pickProductForCode(productCode(SELLER, 'miner-1'), [old, wrongKind, fresh])).toBe(fresh)
	})

	test('when several addresses share a short code, the URL slugs then the address decide', () => {
		const inArt = listing({ pubkey: OTHER_SELLER, d: 'x', title: 'Bitcoin Miner', t: ['Art'] })
		const inBitcoin = listing({ pubkey: SELLER, d: 'y', title: 'Other Thing', t: ['Bitcoin'] })
		const exact = listing({ pubkey: SELLER, d: 'z', title: 'Bitcoin Miner', t: ['Bitcoin'] })
		const all = new Map([
			[productAddress(OTHER_SELLER, 'x'), inArt],
			[productAddress(SELLER, 'y'), inBitcoin],
			[productAddress(SELLER, 'z'), exact],
		])
		expect(chooseAmongCodeMatches(all, { categorySlug: 'bitcoin', titleSlug: 'bitcoin-miner' })).toBe(exact)
		// Category outweighs title.
		expect(chooseAmongCodeMatches(all, { categorySlug: 'bitcoin', titleSlug: 'nothing' })).toBe(inBitcoin)
		expect(chooseAmongCodeMatches(all, { categorySlug: 'art' })).toBe(inArt)
		// No hints: the lexically smallest address, the same on every client.
		expect(chooseAmongCodeMatches(all)).toBe(inBitcoin)
		expect(chooseAmongCodeMatches(new Map())).toBeNull()
	})
})
