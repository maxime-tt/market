import { describe, expect, test } from 'bun:test'
import { matchesFilter, type EventFilter } from '../../core/event-store/filter'
import { createMemoryEventStore } from '../../core/event-store/memoryEventStore'
import { createEventReadContext, streamFromFetch } from '../../core/event-store/read'
import type { NostrEventLike } from '../../core/nostr/eventLike'
import { encodePrivatePayload } from './listPrivate'
import { LIST_MARKER, LIST_PRIVATE_MARKER } from './listConstants'
import { buildListFilterByCoordinate, buildListsFilter, readListWorkflow, readListsWorkflow, type ListReadContext } from './listRead'

const ALICE = 'a'.repeat(64)
const BOB = 'b'.repeat(64)
const PRODUCT = `30402:${BOB}:mug-1`
const LOT = `1440:${BOB}:lot-1`
const OTHER = `30402:${BOB}:other-1`

let counter = 0
const event = (overrides: Partial<NostrEventLike>): NostrEventLike => ({
	id: `id-${++counter}`,
	pubkey: ALICE,
	kind: 30003,
	created_at: 100,
	content: '',
	tags: [],
	...overrides,
})

const publicList = (id: string, items: string[], createdAt = 100) =>
	event({ created_at: createdAt, tags: [['d', id], ['l', LIST_MARKER], ['title', `List ${id}`], ...items.map((item) => ['a', item])] })

const privateList = (id: string, plaintext: string, createdAt = 100) =>
	event({
		created_at: createdAt,
		content: plaintext,
		tags: [
			['d', id],
			['l', LIST_PRIVATE_MARKER],
		],
	})

/** Fake relay + store, extended with a NIP-44-to-self decrypt for private lists. */
function createContext(
	relayEvents: NostrEventLike[],
	decryptToSelf?: (content: string) => Promise<string>,
): ListReadContext & { requests: EventFilter[][] } {
	const requests: EventFilter[][] = []
	const store = createMemoryEventStore()
	const stream = streamFromFetch(store, async (filters) => {
		requests.push([...filters])
		return relayEvents.filter((candidate) => filters.some((filter) => matchesFilter(candidate, filter)))
	})
	return { ...createEventReadContext({ store, stream }), decryptToSelf, requests }
}

describe('list filters', () => {
	test('both markers by default, one when scoped', () => {
		expect(buildListsFilter(ALICE)).toEqual({ kinds: [30003], authors: [ALICE], '#l': [LIST_MARKER, LIST_PRIVATE_MARKER] })
		expect(buildListsFilter(ALICE, 'public')).toEqual({ kinds: [30003], authors: [ALICE], '#l': [LIST_MARKER] })
		expect(buildListsFilter(ALICE, 'private')).toEqual({ kinds: [30003], authors: [ALICE], '#l': [LIST_PRIVATE_MARKER] })
	})

	test('a single list adds #d', () => {
		expect(buildListFilterByCoordinate(ALICE, 'list-one')).toEqual({
			kinds: [30003],
			authors: [ALICE],
			'#l': [LIST_MARKER, LIST_PRIVATE_MARKER],
			'#d': ['list-one'],
		})
	})
})

describe('readListsWorkflow', () => {
	test('reads a public list with its admitted items', async () => {
		const context = createContext([publicList('list-one', [PRODUCT, LOT])])
		const lists = await readListsWorkflow(context, ALICE)

		expect(lists).toHaveLength(1)
		expect(lists[0]).toMatchObject({
			id: 'list-one',
			visibility: 'public',
			title: 'List list-one',
			items: [PRODUCT, LOT],
			rejectedItems: [],
			contentReadable: true,
		})
	})

	test('a foreign 30003 bookmark set never enters the read (R4)', async () => {
		const foreign = event({
			tags: [
				['d', 'bookmarks'],
				['a', PRODUCT],
			],
		})
		const lists = await readListsWorkflow(createContext([foreign, publicList('list-one', [PRODUCT])]), ALICE)
		expect(lists.map((list) => list.id)).toEqual(['list-one'])
	})

	test('newest version per d wins', async () => {
		const older = publicList('list-one', [PRODUCT], 100)
		const newer = publicList('list-one', [LOT], 200)
		const lists = await readListsWorkflow(createContext([older, newer]), ALICE)
		expect(lists).toHaveLength(1)
		expect(lists[0].items).toEqual([LOT])
		expect(lists[0].createdAt).toBe(200)
	})

	test('a NIP-09 deletion of the list coordinate hides it', async () => {
		const list = publicList('list-one', [PRODUCT])
		const deletion = event({
			id: 'del-1',
			kind: 5,
			created_at: 150,
			tags: [['a', `30003:${ALICE}:list-one`]],
		})
		expect(await readListsWorkflow(createContext([list, deletion]), ALICE)).toEqual([])
	})

	test('decrypts a private list to self and drops malformed items (R9)', async () => {
		const plaintext = encodePrivatePayload({ title: 'My Private' }, [PRODUCT, 'broken'])
		const context = createContext([privateList('list-one', plaintext)], async () => plaintext)
		const lists = await readListsWorkflow(context, ALICE)

		expect(lists[0]).toMatchObject({
			id: 'list-one',
			visibility: 'private',
			title: 'My Private',
			items: [PRODUCT],
			rejectedItems: [{ item: 'broken', reason: 'malformed-coordinate' }],
			contentReadable: true,
		})
	})

	test('a private list surfaces unreadable when there is no decrypt', async () => {
		const context = createContext([privateList('list-one', 'ciphertext')])
		const lists = await readListsWorkflow(context, ALICE)
		expect(lists[0]).toMatchObject({ id: 'list-one', visibility: 'private', items: [], contentReadable: false })
	})
})

describe('readListWorkflow', () => {
	test('reads one list by d and returns the newest version', async () => {
		const context = createContext([
			publicList('list-one', [PRODUCT], 100),
			publicList('list-one', [LOT], 300),
			publicList('other-id', [OTHER]),
		])
		expect(await readListWorkflow(context, ALICE, 'list-one')).toMatchObject({ id: 'list-one', items: [LOT] })
	})

	test('no d is no read', async () => {
		expect(await readListWorkflow(createContext([publicList('list-one', [PRODUCT])]), ALICE, '')).toBeNull()
	})
})
