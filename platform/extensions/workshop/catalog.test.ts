import { describe, expect, test } from 'bun:test'
import {
	buildManifest,
	INSTALLED_PLUGINS,
	searchWorkshop,
	slugifyId,
	validateManifestInput,
	WORKSHOP_ITEMS,
	type WorkshopManifestInput,
} from './catalog'
import { clankerAuditExtension } from '../clanker-audit/manifest'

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
		expect(INSTALLED_PLUGINS.map((p) => p.id)).toEqual([clankerAuditExtension.manifest.id])
		expect(INSTALLED_PLUGINS[0].version).toBe(clankerAuditExtension.manifest.version)
		for (const item of WORKSHOP_ITEMS.filter((i) => i.status === 'wanted')) expect(item.by).toBeUndefined()
	})
	test('every app links to its public code', () => {
		for (const app of WORKSHOP_ITEMS.filter((i) => i.kind === 'app')) expect(app.code).toMatch(/^https:\/\//)
	})
	test('search matches name, category and tagline', () => {
		expect(searchWorkshop(WORKSHOP_ITEMS, 'security').map((i) => i.name)).toContain('Clanker Audit')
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
