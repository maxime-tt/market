/** Surprise me for colours and the tune mini-previews (ADR-0056). */
import { describe, expect, test } from 'bun:test'
import {
	STOREFRONT_TUNE_AXES,
	getStorefrontTheme,
	isStorefrontColourwayOffered,
	normalizeStorefrontTune,
} from '@sdk/config/storefront/storefrontThemes'
import { storefrontColourGroups, surpriseColourway, tuneMiniStyle } from './ThemePickerField'

describe('surpriseColourway', () => {
	const options = storefrontColourGroups().flatMap((group) => group.options)

	test('never returns the current colourway', () => {
		for (const option of options) {
			for (const r of [0, 0.37, 0.999]) {
				const pick = surpriseColourway({ themeId: option.themeId, paletteKey: option.paletteKey }, () => r)
				expect(pick.themeId === option.themeId && pick.paletteKey === option.paletteKey).toBe(false)
			}
		}
	})

	test('only picks offered colourways, with an in-range tune for that look', () => {
		for (const r of [0, 0.1, 0.5, 0.9, 0.9999]) {
			const pick = surpriseColourway({ themeId: 'default', paletteKey: '' }, () => r)
			expect(isStorefrontColourwayOffered(pick.themeId, pick.paletteKey)).toBe(true)
			const theme = getStorefrontTheme(pick.themeId)
			expect(normalizeStorefrontTune(pick.tune, theme.tune)).toEqual(pick.tune)
			expect(pick.label.length).toBeGreaterThan(0)
		}
	})
})

describe('tuneMiniStyle', () => {
	const axis = (key: string) => STOREFRONT_TUNE_AXES.find((a) => a.key === key)!

	test('corners round as the value rises', () => {
		expect(tuneMiniStyle(axis('radiusPx'), 0).borderRadius).toBe(0)
		expect(tuneMiniStyle(axis('radiusPx'), 32).borderRadius).toBe(13)
	})

	test('flat shadow has no visible shadow, deep shadow does', () => {
		expect(tuneMiniStyle(axis('shadow'), 0).boxShadow).toContain('/ 0.00')
		expect(tuneMiniStyle(axis('shadow'), 1).boxShadow).toContain('/ 0.45')
	})

	test('hand-made tilts; precise does not', () => {
		expect(tuneMiniStyle(axis('handmade'), 0).transform).toBe('rotate(0.0deg)')
		expect(tuneMiniStyle(axis('handmade'), 1).transform).toBe('rotate(-12.0deg)')
	})

	test('every axis produces a style and clamps out-of-range values', () => {
		for (const a of STOREFRONT_TUNE_AXES) {
			expect(tuneMiniStyle(a, a.max + 100)).toEqual(tuneMiniStyle(a, a.max))
			expect(tuneMiniStyle(a, a.min - 100)).toEqual(tuneMiniStyle(a, a.min))
		}
	})
})
