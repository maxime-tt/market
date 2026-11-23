/**
 * `sellerRead.test.ts` — the seller-flag discovery read over a fake `EventReadContext` (store + fetch),
 * framework-free and offline, in the sdk test style used by `roles/rolesRead.test.ts`.
 *
 * Port semantics: exactly ONE fetch of the seller filter; the newest version wins; no event is `false`.
 * The predicate is INDEPENDENT of NIP-99 listings: the listing events a person holds are never read
 * here and never change the answer.
 */
import { describe, expect, test } from 'bun:test'
import type { EventFilter } from '../event-store/filter'
import { matchesFilter } from '../event-store/filter'
import { createMemoryEventStore } from '../event-store/memoryEventStore'
import { createEventReadContext, streamFromFetch, type EventReadContext } from '../event-store/read'
import type { NostrEventLike } from '../nostr/eventLike'
import { readSellerFlagWorkflow, sellerFlagDTag } from './sellerFlag'

const APP = 'a'.repeat(64)
const ALICE = 'b'.repeat(64)

let counter = 0
const flagEvent = (content: string, created_at = 100): NostrEventLike => ({
	id: `flag-${++counter}`,
	pubkey: ALICE,
	kind: 30078,
	created_at,
	content,
	tags: [
		['d', sellerFlagDTag(APP)],
		['l', 'seller_onboarding'],
	],
})

/** A kind-30402 listing authored by the same person — must never influence the predicate. */
const listingEvent = (created_at = 500): NostrEventLike => ({
	id: `listing-${++counter}`,
	pubkey: ALICE,
	kind: 30402,
	created_at,
	content: JSON.stringify({ name: 'Something for sale' }),
	tags: [['d', 'some-listing']],
})

/** Fake relay: answers every filter from a fixed event list and records the requests. */
function createContext(relayEvents: NostrEventLike[]): EventReadContext & { requests: EventFilter[][] } {
	const requests: EventFilter[][] = []
	const store = createMemoryEventStore()
	const stream = streamFromFetch(store, async (filters) => {
		requests.push([...filters])
		return relayEvents.filter((candidate) => filters.some((filter) => matchesFilter(candidate, filter)))
	})
	return { ...createEventReadContext({ store, stream }), requests }
}

describe('readSellerFlagWorkflow', () => {
	test('asks for the flag, then for the coordinate deletions of what came back', async () => {
		const context = createContext([flagEvent('{"seller":true}')])

		const isSeller = await readSellerFlagWorkflow(context, APP, ALICE)

		expect(context.requests[0]).toEqual([{ kinds: [30078], authors: [ALICE], '#d': [sellerFlagDTag(APP)], limit: 1 }])
		expect(context.requests[1]).toEqual([{ kinds: [5], authors: [ALICE], '#a': [`30078:${ALICE}:${sellerFlagDTag(APP)}`] }])
		expect(isSeller).toBe(true)
	})

	test('no flag is false, not an error', async () => {
		expect(await readSellerFlagWorkflow(createContext([]), APP, ALICE)).toBe(false)
	})

	test('a newer version wins (unset then set again reads true)', async () => {
		const context = createContext([
			flagEvent('{"seller":true}', 100),
			flagEvent('{"seller":false}', 200),
			flagEvent('{"seller":true}', 300),
		])

		expect(await readSellerFlagWorkflow(context, APP, ALICE)).toBe(true)
	})

	test('a malformed newest flag fails closed to false', async () => {
		const context = createContext([flagEvent('{"seller":true}', 100), flagEvent('{bad', 200)])

		expect(await readSellerFlagWorkflow(context, APP, ALICE)).toBe(false)
	})

	test('the predicate is independent of NIP-99 listings: a 30402 alone never makes a seller', async () => {
		const context = createContext([listingEvent()])

		expect(await readSellerFlagWorkflow(context, APP, ALICE)).toBe(false)
		// The listing kind is never even asked for: the one fetch is the seller flag.
		expect(context.requests).toEqual([[{ kinds: [30078], authors: [ALICE], '#d': [sellerFlagDTag(APP)], limit: 1 }]])
	})

	test('listings alongside the flag do not change the answer', async () => {
		const context = createContext([listingEvent(), flagEvent('{"seller":true}')])

		expect(await readSellerFlagWorkflow(context, APP, ALICE)).toBe(true)
	})

	test('the flag is namespaced by the instance app pubkey', async () => {
		const otherApp = 'c'.repeat(64)
		const otherContext = createContext([flagEvent('{"seller":true}')])

		expect(await readSellerFlagWorkflow(otherContext, otherApp, ALICE)).toBe(false)
		expect(otherContext.requests).toEqual([[{ kinds: [30078], authors: [ALICE], '#d': [sellerFlagDTag(otherApp)], limit: 1 }]])
	})
})
