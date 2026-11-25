/**
 * platform/web/profiles/profileQueryResolve.test.ts — the index-first profile read
 * (ADR-0054 D8).
 *
 * `fetchProfileByIdentifier` asks `/resolve` for a pubkey or npub first: a `found`
 * kind-0 answer is the whole read (no relay traffic), while every other verdict or a
 * transport failure falls through to `readProfileWorkflow` unchanged. The workflow is
 * mocked here so "was the relay read called?" is a plain counter, and the service is a
 * stubbed `globalThis.fetch` (ADR-0005: no network, no real relay).
 */
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { nip19 } from 'nostr-tools'

const VALID_HEX = 'a'.repeat(64)
const OTHER_HEX = 'c'.repeat(64)

/** The relay read, replaced with an observable stub (the port itself is never reached). */
const actualSdkProfile = await import('@sdk/core/profile')
const workflowCalls: string[] = []
let workflowResult: { profile: unknown; user: unknown } = {
	profile: { name: 'from-relay' },
	user: { pubkey: VALID_HEX },
}
mock.module('@sdk/core/profile', () => ({
	...actualSdkProfile,
	readProfileWorkflow: async (_port: unknown, identifier: string) => {
		workflowCalls.push(identifier)
		return workflowResult
	},
}))

/** A stub NDK handle so `createProfileReadPort` does not throw before the mocked workflow runs. */
const actualPublishContext = await import('@platform/web/ndkPublishContext')
mock.module('@platform/web/ndkPublishContext', () => ({
	...actualPublishContext,
	getAppNdk: () => ({ fetchUser: async () => null }),
}))

const { fetchProfileByIdentifier } = await import('@platform/web/profiles/profileQuery')

const realFetch = globalThis.fetch
const serviceCalls: Array<{ url: string; body: unknown }> = []

function stubService(answer: unknown) {
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		serviceCalls.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) })
		return Response.json(answer)
	}) as unknown as typeof fetch
}

/** A complete `/resolve` envelope for a seller. */
const serviceAnswer = (overrides: Record<string, unknown>) => ({
	status: 'found',
	coordinate: `0:${VALID_HEX}:`,
	relaysQueried: ['wss://relay.example.com'],
	relaysAnswered: ['wss://relay.example.com'],
	relaysFailed: [],
	elapsedMs: 2,
	...overrides,
})

const metadataEvent = (overrides: Record<string, unknown> = {}) => ({
	id: 'd'.repeat(64),
	kind: 0,
	pubkey: VALID_HEX,
	created_at: 1795014469,
	content: JSON.stringify({ name: 'alice', about: 'indexed' }),
	tags: [],
	...overrides,
})

beforeEach(() => {
	workflowCalls.length = 0
	workflowResult = { profile: { name: 'from-relay' }, user: { pubkey: VALID_HEX } }
	serviceCalls.length = 0
	globalThis.fetch = realFetch
})

afterEach(() => {
	globalThis.fetch = realFetch
})

describe('fetchProfileByIdentifier asks the index first for a pubkey or npub', () => {
	test('found returns the parsed profile with no relay read', async () => {
		stubService(serviceAnswer({ event: metadataEvent() }))

		const result = await fetchProfileByIdentifier(VALID_HEX)

		expect(result.profile?.name).toBe('alice')
		expect(result.profile?.about).toBe('indexed')
		expect(result.user?.pubkey).toBe(VALID_HEX)
		expect(workflowCalls).toEqual([])
		expect(serviceCalls).toHaveLength(1)
		expect(serviceCalls[0].url).toBe('/api/resolve')
		expect(serviceCalls[0].body).toEqual({ profile: { pubkey: VALID_HEX } })
	})

	test('an npub is decoded to the hex pubkey the service indexes', async () => {
		stubService(serviceAnswer({ event: metadataEvent() }))

		const result = await fetchProfileByIdentifier(nip19.npubEncode(VALID_HEX))

		expect(result.profile?.name).toBe('alice')
		expect(workflowCalls).toEqual([])
		expect(serviceCalls[0].body).toEqual({ profile: { pubkey: VALID_HEX } })
	})

	test('malformed metadata content yields a null profile and still skips the relay read', async () => {
		stubService(serviceAnswer({ event: metadataEvent({ content: 'not json' }) }))

		const result = await fetchProfileByIdentifier(VALID_HEX)

		expect(result.profile).toBeNull()
		expect(result.user?.pubkey).toBe(VALID_HEX)
		expect(workflowCalls).toEqual([])
	})

	test('not_indexed falls through to the workflow', async () => {
		stubService(serviceAnswer({ status: 'not_indexed', coordinate: null, event: undefined }))

		const result = await fetchProfileByIdentifier(VALID_HEX)

		expect(result.profile?.name).toBe('from-relay')
		expect(workflowCalls).toEqual([VALID_HEX])
		expect(serviceCalls).toHaveLength(1)
	})

	test('a transport failure falls through to the workflow', async () => {
		globalThis.fetch = (async () => {
			throw new TypeError('fetch failed')
		}) as unknown as typeof fetch

		const result = await fetchProfileByIdentifier(VALID_HEX)

		expect(result.profile?.name).toBe('from-relay')
		expect(workflowCalls).toEqual([VALID_HEX])
	})

	test('a found event for another author or the wrong kind is not returned', async () => {
		stubService(serviceAnswer({ event: metadataEvent({ pubkey: OTHER_HEX }) }))
		expect((await fetchProfileByIdentifier(VALID_HEX)).profile?.name).toBe('from-relay')
		expect(workflowCalls).toEqual([VALID_HEX])

		workflowCalls.length = 0
		stubService(serviceAnswer({ event: metadataEvent({ kind: 1 }) }))
		expect((await fetchProfileByIdentifier(VALID_HEX)).profile?.name).toBe('from-relay')
		expect(workflowCalls).toEqual([VALID_HEX])
	})

	test('nip05 and nprofile identifiers keep the relay read with no service request', async () => {
		stubService(serviceAnswer({ event: metadataEvent() }))

		await fetchProfileByIdentifier('alice@example.com')

		expect(serviceCalls).toEqual([])
		expect(workflowCalls).toEqual(['alice@example.com'])
	})
})