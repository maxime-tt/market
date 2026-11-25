import { describe, expect, test } from 'bun:test'
import { ARENA_AUCTION_CREATE_KIND } from '../auctions/constants'
import {
	LIST_AUCTION_KIND,
	LIST_ITEM_KINDS,
	LIST_KIND,
	LIST_MARKER,
	LIST_PRIVATE_MARKER,
	LIST_PRODUCT_KIND,
	createListId,
	listMarkerFor,
	listVisibilityForMarker,
} from './listConstants'

describe('list constants', () => {
	test('the list kind and markers are the NIP-51 bookmark set with our labels (D1, D9)', () => {
		expect(LIST_KIND).toBe(30003)
		expect(LIST_MARKER).toBe('market_list')
		expect(LIST_PRIVATE_MARKER).toBe('market_list_private')
	})

	test('the auction item kind is sourced from the arena series, never a literal (D3, R5)', () => {
		expect(LIST_AUCTION_KIND).toBe(ARENA_AUCTION_CREATE_KIND)
		expect(LIST_AUCTION_KIND).toBe(1440)
		expect(LIST_ITEM_KINDS).toEqual([LIST_PRODUCT_KIND, LIST_AUCTION_KIND])
	})

	test('the marker and the visibility are inverse', () => {
		expect(listMarkerFor('public')).toBe(LIST_MARKER)
		expect(listMarkerFor('private')).toBe(LIST_PRIVATE_MARKER)
		expect(listVisibilityForMarker(LIST_MARKER)).toBe('public')
		expect(listVisibilityForMarker(LIST_PRIVATE_MARKER)).toBe('private')
		expect(listVisibilityForMarker('market_user_nwc_wallets')).toBeNull()
		expect(listVisibilityForMarker(undefined)).toBeNull()
	})

	test('the generated id is random and opaque (D2)', () => {
		const first = createListId()
		const second = createListId()
		expect(first).not.toBe(second)
		expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
	})
})
