import { describe, expect, test } from 'bun:test'
import { storefrontCmsConfig, storefrontCmsConfigFor } from './storefrontCms'

describe('storefrontCmsConfigFor (ADR-0040)', () => {
	test('the drawer leads with identity and products', () => {
		expect(Object.keys(storefrontCmsConfig.categories ?? {}).slice(0, 3)).toEqual(['identity', 'commerce', 'content'])
	})

	test('Magazine and Zine groups are offered on the home page only', () => {
		const home = storefrontCmsConfigFor({ isHomePage: true }).categories ?? {}
		const own = storefrontCmsConfigFor({ isHomePage: false }).categories ?? {}
		expect(home.magazine?.visible).not.toBe(false)
		expect(home.zine?.visible).not.toBe(false)
		expect(own.magazine?.visible).toBe(false)
		expect(own.zine?.visible).toBe(false)
		expect(own.identity?.visible).not.toBe(false)
	})

	test('hidden groups keep their components registered, so existing blocks still render', () => {
		const own = storefrontCmsConfigFor({ isHomePage: false })
		expect(own.components).toBe(storefrontCmsConfig.components)
		expect(Object.keys(own.components)).toContain('Ticker')
		expect(Object.keys(own.components)).toContain('AuctionBento')
	})
})
