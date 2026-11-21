import { describe, expect, test } from 'bun:test'
import { COLLAPSED_NAV_SECTIONS_KEY, readCollapsedNavSections, toggleCollapsedNavSection } from './collapsedNavSections'

const storageWith = (value: string | null) => ({ getItem: (key: string) => (key === COLLAPSED_NAV_SECTIONS_KEY ? value : null) })

describe('collapsedNavSections (ADR-0041)', () => {
	test('reads the folded section titles back', () => {
		expect([...readCollapsedNavSections(storageWith('["SALES","PRODUCTS"]'))]).toEqual(['SALES', 'PRODUCTS'])
	})

	test('treats missing, corrupt or wrong-shaped storage as nothing folded', () => {
		expect(readCollapsedNavSections(undefined).size).toBe(0)
		expect(readCollapsedNavSections(storageWith(null)).size).toBe(0)
		expect(readCollapsedNavSections(storageWith('{not json')).size).toBe(0)
		expect(readCollapsedNavSections(storageWith('{"SALES":true}')).size).toBe(0)
		expect([...readCollapsedNavSections(storageWith('["SALES",3,null]'))]).toEqual(['SALES'])
	})

	test('toggling folds then unfolds, without mutating the input', () => {
		const start = new Set(['SALES'])
		const folded = toggleCollapsedNavSection(start, 'ACCOUNT')
		expect([...folded].sort()).toEqual(['ACCOUNT', 'SALES'])
		expect([...toggleCollapsedNavSection(folded, 'SALES')]).toEqual(['ACCOUNT'])
		expect([...start]).toEqual(['SALES'])
	})
})
