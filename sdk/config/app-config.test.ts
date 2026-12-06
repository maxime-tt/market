import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
	configActions,
	getArenaParamsHeldVersion,
	getArenaParamsVersion,
	setArenaParamsHeldVersion,
	validateArenaParamsVersion,
} from './app-config'

/** A well-formed 64-character lowercase hex value (the shape of a chain `params_version`). */
const VERSION = 'a'.repeat(64)

describe('getArenaParamsVersion', () => {
	test('returns the configured pin', () => {
		configActions.setConfig({ appSettings: { arenaParamsVersion: VERSION } } as never)
		expect(getArenaParamsVersion()).toBe(VERSION)
	})

	test('returns null when app-settings carries no pin', () => {
		configActions.setConfig({ appSettings: {} } as never)
		expect(getArenaParamsVersion()).toBeNull()
	})

	test('returns null when there is no app-settings at all', () => {
		configActions.setConfig({} as never)
		expect(getArenaParamsVersion()).toBeNull()
	})
})

describe('validateArenaParamsVersion', () => {
	test('accepts a 64-character lowercase hex value', () => {
		expect(validateArenaParamsVersion(VERSION)).toEqual({ ok: true, value: VERSION })
	})

	test('accepts empty (and whitespace) as unset', () => {
		expect(validateArenaParamsVersion('')).toEqual({ ok: true, value: undefined })
		expect(validateArenaParamsVersion('   ')).toEqual({ ok: true, value: undefined })
	})

	test('trims a valid value around whitespace', () => {
		expect(validateArenaParamsVersion(`  ${VERSION}  `)).toEqual({ ok: true, value: VERSION })
	})

	test('refuses a malformed value WITH a message', () => {
		const result = validateArenaParamsVersion('not-a-params-version')
		expect(result.ok).toBe(false)
		if (!result.ok) expect(result.error.length).toBeGreaterThan(0)
	})

	test('refuses upper-case hex and a short value', () => {
		expect(validateArenaParamsVersion('A'.repeat(64)).ok).toBe(false)
		expect(validateArenaParamsVersion('a'.repeat(63)).ok).toBe(false)
		expect(validateArenaParamsVersion(`${'a'.repeat(64)}b`).ok).toBe(false)
	})
})

// ==========================================================================
// The held generation — the app's own record of the chain it follows
// ==========================================================================

const SEED = 'b'.repeat(64)
const ADOPTED = 'c'.repeat(64)
const NEXT = 'd'.repeat(64)

/**
 * Bun has no `localStorage`, so the test supplies the browser's: a Map plus the
 * two switches that matter — a failed write (quota/denied) and a failed read.
 */
function installStorage(options: { failWrites?: boolean; failReads?: boolean } = {}) {
	let writes = 0
	const data = new Map<string, string>()
	const storage = {
		get length() {
			return data.size
		},
		key: () => null,
		clear: () => data.clear(),
		getItem: (key: string): string | null => {
			if (options.failReads) throw new Error('storage denied')
			return data.get(key) ?? null
		},
		setItem: (key: string, value: string) => {
			writes += 1
			if (options.failWrites) throw new Error('quota exceeded')
			data.set(key, value)
		},
		removeItem: (key: string) => {
			data.delete(key)
		},
	}
	;(globalThis as { localStorage?: Storage }).localStorage = storage as unknown as Storage
	return { data, writes: () => writes }
}

beforeEach(() => {
	delete (globalThis as { localStorage?: Storage }).localStorage
	configActions.setConfig({} as never)
})

afterEach(() => {
	delete (globalThis as { localStorage?: Storage }).localStorage
	configActions.setConfig({} as never)
})

describe('getArenaParamsHeldVersion / setArenaParamsHeldVersion', () => {
	test('records an adopted generation, so the next read follows it', () => {
		installStorage()
		configActions.setConfig({ appSettings: {} } as never)
		setArenaParamsHeldVersion(ADOPTED)
		expect(getArenaParamsHeldVersion()).toBe(ADOPTED)
	})

	test('a device record survives a config refresh — the published settings do not carry it', () => {
		installStorage()
		configActions.setConfig({ appSettings: {} } as never)
		setArenaParamsHeldVersion(ADOPTED)
		// The config query resolves again from `/api/config` and replaces the state.
		configActions.setConfig({ appSettings: {} } as never)
		expect(getArenaParamsHeldVersion()).toBe(ADOPTED)
	})

	test('idempotent: recording the generation already held writes nothing', () => {
		const { writes } = installStorage()
		configActions.setConfig({ appSettings: {} } as never)
		setArenaParamsHeldVersion(ADOPTED)
		const afterFirst = writes()
		setArenaParamsHeldVersion(ADOPTED)
		expect(writes()).toBe(afterFirst)
	})

	test('never records a value that is not a 64-hex generation', () => {
		const { data } = installStorage()
		configActions.setConfig({ appSettings: {} } as never)
		setArenaParamsHeldVersion('not-a-generation')
		expect(getArenaParamsHeldVersion()).toBeNull()
		expect(data.size).toBe(0)
	})

	test('a failed write does not lose the held generation in this session', () => {
		const { writes } = installStorage({ failWrites: true })
		configActions.setConfig({ appSettings: {} } as never)
		setArenaParamsHeldVersion(ADOPTED)
		// The in-memory app-settings state still answers: the next read follows.
		expect(getArenaParamsHeldVersion()).toBe(ADOPTED)
		// And the write is retried next time rather than short-circuited as "already recorded".
		const before = writes()
		setArenaParamsHeldVersion(ADOPTED)
		expect(writes()).toBe(before + 1)
		expect(getArenaParamsHeldVersion()).toBe(ADOPTED)
	})

	test('a failed read does not lose the held generation in this session', () => {
		installStorage({ failReads: true })
		configActions.setConfig({ appSettings: {} } as never)
		setArenaParamsHeldVersion(ADOPTED)
		expect(getArenaParamsHeldVersion()).toBe(ADOPTED)
	})

	test('a fresh device uses the published seed when it holds nothing itself', () => {
		const { data } = installStorage()
		configActions.setConfig({ appSettings: { arenaParamsHeldVersion: SEED } } as never)
		expect(getArenaParamsHeldVersion()).toBe(SEED)
		expect(data.size).toBe(0)
	})

	test('a device that has followed a link uses its own newer record, not the older seed', () => {
		installStorage()
		configActions.setConfig({ appSettings: { arenaParamsHeldVersion: SEED } } as never)
		setArenaParamsHeldVersion(ADOPTED)
		setArenaParamsHeldVersion(NEXT)
		// The seed arrives again with the next `/api/config`.
		configActions.setConfig({ appSettings: { arenaParamsHeldVersion: SEED } } as never)
		expect(getArenaParamsHeldVersion()).toBe(NEXT)
	})
})
