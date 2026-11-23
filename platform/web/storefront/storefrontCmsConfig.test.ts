import { describe, expect, test } from 'bun:test'
import { storefrontCmsConfig, storefrontCmsConfigFor } from './storefrontCms'

describe('storefrontCmsConfigFor (ADR-0040)', () => {
	test('the drawer leads with identity and products', () => {
		expect(Object.keys(storefrontCmsConfig.categories ?? {}).slice(0, 3)).toEqual(['identity', 'commerce', 'content'])
	})

	// The drawer used to hide these two groups off the home page (ADR-0040) and
	// the rule keyed off `dTag === 'home'`, which hid them on the home page too —
	// the bug this pins shut. Nothing else in the system enforced the
	// restriction, so it only hid capability.
	test('Magazine and Zine groups are offered on every page', () => {
		const home = storefrontCmsConfigFor({ isHomePage: true }).categories ?? {}
		const own = storefrontCmsConfigFor({ isHomePage: false }).categories ?? {}
		for (const groups of [home, own]) {
			expect(groups.magazine?.visible).not.toBe(false)
			expect(groups.zine?.visible).not.toBe(false)
			expect(groups.identity?.visible).not.toBe(false)
		}
	})

	test('no group is hidden on any page', () => {
		const own = storefrontCmsConfigFor({ isHomePage: false }).categories ?? {}
		const hidden = Object.entries(own)
			.filter(([, group]) => group?.visible === false)
			.map(([key]) => key)
		expect(hidden).toEqual([])
	})

	test('hidden groups keep their components registered, so existing blocks still render', () => {
		const own = storefrontCmsConfigFor({ isHomePage: false })
		expect(own.components).toBe(storefrontCmsConfig.components)
		expect(Object.keys(own.components)).toContain('Ticker')
		expect(Object.keys(own.components)).toContain('AuctionBento')
	})
})
