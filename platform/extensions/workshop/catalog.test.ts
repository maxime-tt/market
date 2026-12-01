import { describe, expect, test } from 'bun:test'
import {
	buildListingEvent,
	buildManifest,
	BUILT_IN_PLUGINS,
	isAddable,
	mergeWorkshopItems,
	parseListingEvents,
	WORKSHOP_LISTING_KIND,
	searchWorkshop,
	slugifyId,
	validateManifestInput,
	WORKSHOP_ITEMS,
	type WorkshopManifestInput,
} from './catalog'
import { securityAuditExtension } from '../security-audit/manifest'
import { tipJarExtension } from '../tip-jar/manifest'
import { fakeAuctionsExtension } from '../fake-auctions/manifest'

const good: WorkshopManifestInput = {
	kind: 'plugin',
	name: 'Order alerts',
	id: 'order-alerts',
	version: '0.1.0',
	description: 'Pings you for every new order.',
	code: 'https://example.org/order-alerts',
	capabilities: ['relays:read', 'dashboard:page', 'relays:read'],
	price: 'free',
}

describe('workshop catalogue', () => {
	test('ids are unique', () => {
		const ids = WORKSHOP_ITEMS.map((i) => i.id)
		expect(new Set(ids).size).toBe(ids.length)
	})
	test('only real plugins are installable, and they match their extension manifest', () => {
		expect(BUILT_IN_PLUGINS.map((p) => p.id)).toEqual([
			securityAuditExtension.manifest.id,
			tipJarExtension.manifest.id,
			fakeAuctionsExtension.manifest.id,
		])
		expect(BUILT_IN_PLUGINS[0].version).toBe(securityAuditExtension.manifest.version)
		expect(BUILT_IN_PLUGINS[1].version).toBe(tipJarExtension.manifest.version)
		expect(BUILT_IN_PLUGINS[2].version).toBe(fakeAuctionsExtension.manifest.version)
		for (const item of WORKSHOP_ITEMS.filter((i) => i.status === 'wanted')) expect(item.by).toBeUndefined()
	})
	test('every app links to its public code', () => {
		for (const app of WORKSHOP_ITEMS.filter((i) => i.kind === 'app')) expect(app.code).toMatch(/^https:\/\//)
	})
	test('search matches name, category and tagline', () => {
		expect(searchWorkshop(WORKSHOP_ITEMS, 'security').map((i) => i.name)).toContain('Security Audit')
		expect(searchWorkshop(WORKSHOP_ITEMS, 'ecash').map((i) => i.name)).toEqual(['Cashu mint picker'])
		expect(searchWorkshop(WORKSHOP_ITEMS, '  ').length).toBe(WORKSHOP_ITEMS.length)
	})
})

describe('plebeian.plugin.json', () => {
	test('builds a sorted, de-duplicated manifest', () => {
		expect(validateManifestInput(good)).toEqual({})
		expect(buildManifest(good)).toEqual({
			$schema: 'plebeian.workshop/1',
			kind: 'plugin',
			id: 'order-alerts',
			name: 'Order alerts',
			version: '0.1.0',
			description: 'Pings you for every new order.',
			code: 'https://example.org/order-alerts',
			capabilities: ['dashboard:page', 'relays:read'],
			price: { model: 'free' },
		})
	})
	test('apps carry no capabilities; sats pricing needs an amount', () => {
		const app = buildManifest({ ...good, kind: 'app', price: 'sats', priceSats: 2100 })
		expect(app.capabilities).toBeUndefined()
		expect(app.price).toEqual({ model: 'sats', amount: 2100 })
		expect(validateManifestInput({ ...good, price: 'sats' }).price).toBeDefined()
	})
	test('flags bad fields', () => {
		const errors = validateManifestInput({ ...good, name: ' ', id: 'Bad Id', version: '1', code: 'http://x', capabilities: ['root'] })
		expect(Object.keys(errors).sort()).toEqual(['capabilities', 'code', 'id', 'name', 'version'])
	})
	test('slugifies names', () => {
		expect(slugifyId('  BTC Map pins! ')).toBe('btc-map-pins')
	})
})

describe('community listings on Nostr', () => {
	const maker = 'b'.repeat(64)
	const copycat = 'c'.repeat(64)
	const manifest = buildManifest({
		kind: 'plugin',
		name: 'BTC Map pins',
		id: 'btc-map-pins',
		version: '0.1.0',
		description: 'Shows your shop on BTC Map.',
		code: 'https://example.com/btc-map-pins',
		capabilities: ['storefront:block'],
		price: 'free',
	})
	const signed = (pubkey: string, at: number, content = manifest) => ({ ...buildListingEvent(content, at), pubkey })

	test('round-trips a listing into a community item that is not one-click addable', () => {
		const event = signed(maker, 10)
		expect(event.kind).toBe(WORKSHOP_LISTING_KIND)
		expect(event.tags).toContainEqual(['d', 'plebeian.workshop/btc-map-pins'])
		const [item] = parseListingEvents([event])
		expect(item).toMatchObject({
			id: 'btc-map-pins',
			kind: 'plugin',
			source: 'community',
			pubkey: maker,
			code: 'https://example.com/btc-map-pins',
		})
		expect(item.permissions?.[0].label).toBe('Add a block to the page editor')
		expect(isAddable(item)).toBe(false)
		expect(isAddable(BUILT_IN_PLUGINS[0])).toBe(true)
	})

	test('keeps the newest version from a maker, and the first maker to claim an id', () => {
		const items = parseListingEvents([
			signed(maker, 10),
			signed(maker, 20, { ...manifest, version: '0.2.0' }),
			signed(copycat, 30, { ...manifest, version: '9.9.9' }),
		])
		expect(items).toHaveLength(1)
		expect(items[0]).toMatchObject({ pubkey: maker, version: '0.2.0' })
	})

	test('drops bad listings and never lets one replace a built-in', () => {
		const bad = [
			{ ...signed(maker, 1), content: 'not json' },
			{ ...signed(maker, 1), tags: [['d', 'plebeian.workshop/btc-map-pins']] },
			signed(maker, 1, { ...manifest, code: 'javascript:alert(1)' }),
			{
				...signed(maker, 1),
				tags: [
					['d', 'plebeian.workshop/other'],
					['t', 'plebeian-workshop'],
				],
			},
		]
		expect(parseListingEvents(bad)).toEqual([])
		const squat = parseListingEvents([signed(maker, 1, { ...manifest, id: 'plebeian.security-audit' })])
		const merged = mergeWorkshopItems(squat)
		expect(merged.filter((item) => item.id === 'plebeian.security-audit')).toHaveLength(1)
		expect(merged.find((item) => item.id === 'plebeian.security-audit')?.source).not.toBe('community')
	})
})
