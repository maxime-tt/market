import { describe, expect, test } from 'bun:test'
import { builtInMenuNames, DEFAULT_MENU_BUILT_INS, isMenuBuiltInName, setBuiltInInMenu } from './siteMenu'

describe('siteMenu (ADR-0061)', () => {
	test('a site that never changed the menu shows the default three', () => {
		expect(builtInMenuNames(undefined)).toEqual([...DEFAULT_MENU_BUILT_INS])
		expect(builtInMenuNames({})).toEqual(['products', 'auctions', 'community'])
	})

	test('a stored list keeps its order, drops unknown names and repeats', () => {
		expect(builtInMenuNames({ menuBuiltIns: ['faqs', 'nostr', 'products', 'faqs', 'nope'] })).toEqual(['faqs', 'products'])
		expect(builtInMenuNames({ menuBuiltIns: [] })).toEqual([])
	})

	test('switching on appends, switching off removes, others keep their place', () => {
		expect(setBuiltInInMenu(undefined, 'faqs', true)).toEqual(['products', 'auctions', 'community', 'faqs'])
		expect(setBuiltInInMenu(undefined, 'auctions', false)).toEqual(['products', 'community'])
		expect(setBuiltInInMenu({ menuBuiltIns: ['workshop', 'products'] }, 'products', true)).toEqual(['workshop', 'products'])
	})

	test('Nostr is not a menu built-in name; showNostrLink owns it', () => {
		expect(isMenuBuiltInName('nostr')).toBe(false)
		expect(isMenuBuiltInName('workshop')).toBe(true)
	})
})
