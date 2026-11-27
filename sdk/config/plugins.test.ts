import { describe, expect, test } from 'bun:test'
import { AppSettingsSchema } from './schemas/app'
import { addedPluginIds, isPluginAdded, setPluginAdded } from './plugins'

const ID = 'plebeian.clanker-audit'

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
