/**
 * `arenaParamsReadHeldWiring.test.ts` — the HELD generation, end to end through
 * the production factory (`createWebArenaParamsRead`), over a relay seam the test
 * supplies itself.
 *
 * This is the acceptance the previous round could not meet: the selector knew
 * how to follow a link, but nothing read `AppSettings.arenaParamsHeldVersion`
 * into it and nothing recorded the generation it adopted, so every app instance
 * behaved as a permanent cold start. Here the factory is called exactly as the
 * call sites call it — `heldVersion: getArenaParamsHeldVersion()` — and the read
 * it returns ADOPTS a linked successor and records it, with no pin.
 *
 * The relay seam is mocked by module, not dialled (ADR-0005): the assertions are
 * about the wiring and the record, not about sockets.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mock } from 'bun:test'
import { finalizeEvent, getPublicKey } from 'nostr-tools'
import type { EventReadContext, NostrEventLike } from '@sdk/core'
import { ARENA_PARAMS_REFUSAL_PREV_MISMATCH, ARENA_PARAMS_REFUSAL_UNSEEDED } from '@sdk/commerce/auctions/arena'
import { configActions, getArenaParamsHeldVersion, getArenaParamsVersion, setArenaParamsHeldVersion } from '@sdk/config/app-config'
import type { ArenaParamsEventLike } from '@sdk/commerce/auctions/arena'

const SIGNER_SK = new Uint8Array(32).fill(9)
const SIGNER = getPublicKey(SIGNER_SK)

/** The generation the app holds, its successor, and a foreign generation. */
const HELD = '11'.repeat(32)
const SUCCESSOR = '22'.repeat(32)
const NEXT = '33'.repeat(32)
const FOREIGN = '44'.repeat(32)
const STRANGER_PREV = '55'.repeat(32)

/** Every read in a test sees this array; a test reassigns it to change the feed. */
let feed: ArenaParamsEventLike[] = []

function paramsEvent(paramsVersion: string, prevParamsVersion: string | null, height: number): ArenaParamsEventLike {
	const content: Record<string, unknown> = {
		schema: 'arena.params.v1',
		height,
		app_hash: 'ab'.repeat(32),
		params_version: paramsVersion,
		validators: [{ pubkey: SIGNER, name: 'Validator 1', index: 1 }],
		...(prevParamsVersion === null ? {} : { prev_params_version: prevParamsVersion }),
	}
	return finalizeEvent(
		{
			kind: 1448,
			created_at: 1_794_941_149 + height,
			tags: [
				['height', String(height)],
				['hash', 'ab'.repeat(32)],
				['p', SIGNER],
			],
			content: JSON.stringify(content),
		},
		SIGNER_SK,
	) as unknown as ArenaParamsEventLike
}

const context = (): EventReadContext<NostrEventLike> => ({
	store: {} as EventReadContext<NostrEventLike>['store'],
	stream: async function* () {
		for (const event of feed) yield { type: 'event', event: event as unknown as NostrEventLike }
		yield { type: 'caught-up', info: { eose: [], pending: [], complete: true } }
	},
	fetch: async () => feed as unknown as NostrEventLike[],
})

// The seam is replaced BEFORE the module under test is imported, so its
// `createWebRelayReadContext` call resolves to this fake.
mock.module('@platform/web/sdkNostrIo', () => ({ createWebRelayReadContext: () => context() }))
const { createWebArenaParamsRead } = await import('./arenaParamsRead')

/** The production call, exactly as the eight call sites make it. */
function readTerms() {
	return createWebArenaParamsRead({
		relays: ['wss://relay.test'],
		store: {} as never,
		expectVersion: getArenaParamsVersion(),
		heldVersion: getArenaParamsHeldVersion(),
	})()
}

function installStorage() {
	const data = new Map<string, string>()
	;(globalThis as { localStorage?: Storage }).localStorage = {
		get length() {
			return data.size
		},
		key: () => null,
		clear: () => data.clear(),
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => {
			data.set(key, value)
		},
		removeItem: (key: string) => {
			data.delete(key)
		},
	} as unknown as Storage
	return data
}

let storage: Map<string, string>

beforeEach(() => {
	storage = installStorage()
	configActions.setConfig({ appSettings: {} } as never)
	feed = []
})

afterEach(() => {
	delete (globalThis as { localStorage?: Storage }).localStorage
	configActions.setConfig({} as never)
})

describe('createWebArenaParamsRead — held generation wiring', () => {
	// ACCEPTANCE 1 — the impossible case: no pin, a held generation, a linked
	// successor. Adopt AND record; the next read then follows the next link.
	test('auto-follows a linked successor and records it, with no pin', async () => {
		configActions.setConfig({ appSettings: { arenaParamsHeldVersion: HELD } } as never)
		feed = [paramsEvent(HELD, null, 400), paramsEvent(SUCCESSOR, HELD, 900)]

		const selection = await readTerms()

		expect(selection.params?.paramsVersion).toBe(SUCCESSOR)
		expect(selection.refusal).toBeUndefined()
		// The record moved: the next read starts from the successor, not the seed.
		expect(getArenaParamsHeldVersion()).toBe(SUCCESSOR)
		expect(storage.get('arena_params_held_version_v1')).toBe(SUCCESSOR)
	})

	test('follows a second link with no further config edit or restart', async () => {
		configActions.setConfig({ appSettings: { arenaParamsHeldVersion: HELD } } as never)
		feed = [paramsEvent(HELD, null, 400), paramsEvent(SUCCESSOR, HELD, 900)]
		expect((await readTerms()).params?.paramsVersion).toBe(SUCCESSOR)

		feed = [paramsEvent(SUCCESSOR, HELD, 900), paramsEvent(NEXT, SUCCESSOR, 1200)]
		const second = await readTerms()
		expect(second.params?.paramsVersion).toBe(NEXT)
		expect(getArenaParamsHeldVersion()).toBe(NEXT)
	})

	// ACCEPTANCE 2 — the held terms are kept AND the held version is untouched.
	test('refuses a foreign generation and does not overwrite the held version', async () => {
		configActions.setConfig({ appSettings: { arenaParamsHeldVersion: HELD } } as never)
		setArenaParamsHeldVersion(HELD)
		feed = [paramsEvent(FOREIGN, STRANGER_PREV, 99_999)]

		const selection = await readTerms()

		expect(selection.params).toBeNull() // the held reading is not on this feed
		expect(selection.refusal).toBe(ARENA_PARAMS_REFUSAL_PREV_MISMATCH)
		expect(getArenaParamsHeldVersion()).toBe(HELD)
		expect(storage.get('arena_params_held_version_v1')).toBe(HELD)
	})

	// ACCEPTANCE 3a — a cold start (nothing recorded, no seed) on a linked chain.
	test('a cold start with no held version refuses a linked chain as unseeded', async () => {
		feed = [paramsEvent(SUCCESSOR, HELD, 900)]

		const selection = await readTerms()

		expect(selection.params).toBeNull()
		expect(selection.refusal).toBe(ARENA_PARAMS_REFUSAL_UNSEEDED)
		expect(getArenaParamsHeldVersion()).toBeNull()
		expect(storage.size).toBe(0)
	})

	// ACCEPTANCE 3b — a cold start on a chain from before lineage adopts.
	test('a cold start on a chain with no predecessor links adopts the newest', async () => {
		feed = [paramsEvent(HELD, null, 400), paramsEvent(SUCCESSOR, null, 900)]

		const selection = await readTerms()

		expect(selection.params?.paramsVersion).toBe(SUCCESSOR)
		expect(selection.refusal).toBeUndefined()
		// Adopting on a cold start also establishes the hold for the next repoint.
		expect(getArenaParamsHeldVersion()).toBe(SUCCESSOR)
	})

	// ACCEPTANCE 5 — one generation reads exactly as before; the record is a no-op
	// on the second read.
	test('a single-generation chain is unchanged', async () => {
		configActions.setConfig({ appSettings: { arenaParamsHeldVersion: HELD } } as never)
		setArenaParamsHeldVersion(HELD)
		feed = [paramsEvent(HELD, null, 400)]

		const selection = await readTerms()
		expect(selection.params?.paramsVersion).toBe(HELD)
		expect(selection.refusal).toBeUndefined()
		expect(selection.refusals).toEqual([])
		expect(storage.get('arena_params_held_version_v1')).toBe(HELD)
	})

	// ACCEPTANCE 4 — a durable write that fails does not lose the hold: the session
	// keeps the adopted generation (in the app-settings state), so the NEXT read
	// still follows the next link. Storage that cannot be read answers `null`,
	// which is a cold start — it can never invent a generation.
	test('a failed durable write keeps the hold in session, and the next read follows', async () => {
		configActions.setConfig({ appSettings: { arenaParamsHeldVersion: HELD } } as never)
		const denied = {
			get length() {
				return 0
			},
			key: () => null,
			clear: () => {},
			getItem: () => {
				throw new Error('storage denied')
			},
			setItem: () => {
				throw new Error('quota exceeded')
			},
			removeItem: () => {},
		}
		;(globalThis as { localStorage?: Storage }).localStorage = denied as unknown as Storage

		feed = [paramsEvent(HELD, null, 400), paramsEvent(SUCCESSOR, HELD, 900)]
		expect((await readTerms()).params?.paramsVersion).toBe(SUCCESSOR)
		expect(getArenaParamsHeldVersion()).toBe(SUCCESSOR)

		// The next decision starts from the successor recorded in memory.
		feed = [paramsEvent(SUCCESSOR, HELD, 900), paramsEvent(NEXT, SUCCESSOR, 1200)]
		expect((await readTerms()).params?.paramsVersion).toBe(NEXT)
		expect(getArenaParamsHeldVersion()).toBe(NEXT)
	})

	// THE PIN WINS LAST — a matching pin adopts a generation lineage would refuse,
	// and that adoption becomes the hold.
	test('a matching pin still adopts outright, after the lineage rule', async () => {
		configActions.setConfig({
			appSettings: { arenaParamsHeldVersion: HELD, arenaParamsVersion: FOREIGN },
		} as never)
		setArenaParamsHeldVersion(HELD)
		feed = [paramsEvent(HELD, null, 400), paramsEvent(FOREIGN, STRANGER_PREV, 99_999)]

		const selection = await readTerms()

		expect(selection.params?.paramsVersion).toBe(FOREIGN)
		expect(selection.refusal).toBeUndefined()
		expect(getArenaParamsHeldVersion()).toBe(FOREIGN)
	})
})