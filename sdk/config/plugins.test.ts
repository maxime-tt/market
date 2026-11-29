import { describe, expect, test } from 'bun:test'
import { AppSettingsSchema } from './schemas/app'
import { addedPluginIds, canonicalPluginId, isPluginAdded, PLUGIN_ID_ALIASES, setPluginAdded } from './plugins'

const ID = 'plebeian.security-audit'

describe('plugin settings', () => {
	test('nothing is added by default', () => {
		expect(isPluginAdded(undefined, ID)).toBe(false)
		expect(isPluginAdded({ plugins: undefined }, ID)).toBe(false)
		expect(addedPluginIds(null).size).toBe(0)
	})

	test('add, then remove', () => {
		const added = setPluginAdded(undefined, ID, true, { now: 100, version: '1.1.0' })
		expect(added).toEqual([{ id: ID, enabled: true, addedAt: 100, version: '1.1.0' }])
		expect(isPluginAdded({ plugins: added }, ID)).toBe(true)
		const removed = setPluginAdded(added, ID, false)
		expect(removed).toEqual([])
		expect(isPluginAdded({ plugins: removed }, ID)).toBe(false)
	})

	test('re-adding keeps the first addedAt and does not duplicate', () => {
		const once = setPluginAdded(undefined, ID, true, { now: 100 })
		const twice = setPluginAdded(once, ID, true, { now: 200 })
		expect(twice).toHaveLength(1)
		expect(twice[0].addedAt).toBe(100)
	})

	test('a switched-off entry does not count', () => {
		expect(isPluginAdded({ plugins: [{ id: ID, enabled: false }] }, ID)).toBe(false)
	})

	test('a site that added it under its old id keeps it', () => {
		const OLD = Object.keys(PLUGIN_ID_ALIASES).find((old) => PLUGIN_ID_ALIASES[old] === ID)!
		expect(canonicalPluginId(OLD)).toBe(ID)
		expect(canonicalPluginId('other.plugin')).toBe('other.plugin')
		const settings = { plugins: [{ id: OLD, enabled: true, addedAt: 50, version: '1.3.3' }] }
		expect(isPluginAdded(settings, ID)).toBe(true)
		expect(isPluginAdded(settings, OLD)).toBe(true)
		expect([...addedPluginIds(settings)]).toEqual([ID])
		expect(isPluginAdded({ plugins: [{ id: OLD, enabled: false }] }, ID)).toBe(false)
	})

	test('saving rewrites the old id to the new one, keeping addedAt, with no duplicates', () => {
		const OLD = Object.keys(PLUGIN_ID_ALIASES).find((old) => PLUGIN_ID_ALIASES[old] === ID)!
		const other = { id: 'other.plugin', enabled: true }
		const current = [{ id: OLD, enabled: true, addedAt: 50, version: '1.3.3' }, other, { id: ID, enabled: true, addedAt: 90 }]
		expect(setPluginAdded(current, ID, true, { now: 200, version: '1.4.0' })).toEqual([
			{ id: ID, enabled: true, addedAt: 50, version: '1.4.0' },
			other,
		])
		expect(setPluginAdded(current, ID, false)).toEqual([other])
		expect(setPluginAdded([{ id: OLD, enabled: true, addedAt: 50 }], OLD, true)[0].id).toBe(ID)
	})

	test('app settings accept the list and refuse a bad id', () => {
		const base = {
			name: 'x',
			displayName: 'x',
			picture: '/a.png',
			banner: '/b.png',
			ownerPk: 'a'.repeat(64),
			allowRegister: true,
			defaultCurrency: 'SATS',
		}
		expect(AppSettingsSchema.safeParse({ ...base, plugins: [{ id: ID, enabled: true }] }).success).toBe(true)
		expect(AppSettingsSchema.safeParse({ ...base, plugins: [{ id: '../etc', enabled: true }] }).success).toBe(false)
		expect(AppSettingsSchema.safeParse(base).success).toBe(true)
	})
})
