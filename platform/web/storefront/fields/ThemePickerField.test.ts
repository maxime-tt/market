import { describe, expect, test } from 'bun:test'
import { HIDDEN_STOREFRONT_COLOURWAYS, STOREFRONT_THEME_LIST, isStorefrontColourwayOffered } from '@sdk/config/storefront/storefrontThemes'
import { storefrontColourGroups } from './ThemePickerField'

describe('storefrontColourGroups', () => {
	const groups = storefrontColourGroups()
	const options = groups.flatMap((group) => group.options)

	test('lists every offered look and colourway exactly once', () => {
		const expected = STOREFRONT_THEME_LIST.flatMap((theme) =>
			theme.palettes
				.filter((palette) => isStorefrontColourwayOffered(theme.id, palette.key))
				.map((palette) => `${theme.id}/${palette.key}`),
		)
		const listed = options.map((option) => `${option.themeId}/${option.paletteKey}`)
		expect(listed.sort()).toEqual(expected.sort())
		expect(new Set(listed).size).toBe(listed.length)
	})

	test('single-colourway looks share the Classic group, named by the look', () => {
		const classic = groups[0]
		expect(classic.label).toBe('Classic')
		for (const option of classic.options) {
			const theme = STOREFRONT_THEME_LIST.find((t) => t.id === option.themeId)!
			expect(theme.palettes).toHaveLength(1)
			expect(option.label).toBe(theme.label)
		}
	})

	test('every option carries swatches to show', () => {
		for (const option of options) expect(option.swatch.length).toBeGreaterThan(0)
	})

	test('near-duplicate colourways are left out (ADR-0040)', () => {
		expect(options).toHaveLength(21)
		for (const hidden of Object.keys(HIDDEN_STOREFRONT_COLOURWAYS)) {
			expect(options.map((option) => `${option.themeId}:${option.paletteKey}`)).not.toContain(hidden)
		}
	})

	test('each hidden colourway names an offered replacement', () => {
		for (const [hidden, replacement] of Object.entries(HIDDEN_STOREFRONT_COLOURWAYS)) {
			const [themeId, paletteKey] = replacement.split(':')
			expect(isStorefrontColourwayOffered(themeId, paletteKey), `${hidden} → ${replacement}`).toBe(true)
			expect(
				options.some((option) => option.themeId === themeId && option.paletteKey === paletteKey),
				replacement,
			).toBe(true)
		}
	})

	test('a page already using a hidden colourway still sees it selected', () => {
		const withCurrent = storefrontColourGroups({ themeId: 'pleb', paletteKey: 'night-market' }).flatMap((group) => group.options)
		expect(withCurrent.some((option) => option.themeId === 'pleb' && option.paletteKey === 'night-market')).toBe(true)
		expect(withCurrent).toHaveLength(22)
	})

	test('Arena keeps its own colourway, the one the live home page uses', () => {
		expect(isStorefrontColourwayOffered('arena', 'arena')).toBe(true)
		expect(options.some((option) => option.themeId === 'arena' && option.paletteKey === 'arena')).toBe(true)
	})
})
