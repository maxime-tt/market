import { describe, expect, test } from 'bun:test'
import { getPublicKey, nip44 } from 'nostr-tools'
import { createTestPublishContext } from '../../core/testing/publishContext'
import { LIST_MARKER, LIST_PRIVATE_MARKER } from './listConstants'
import { decodePrivatePayload } from './listPrivate'
import { ListPublishError, deleteListWorkflow, detectListConflict, publishListWorkflow } from './listPublish'

const SELLER_SK = new Uint8Array(32).fill(7)
const SELLER_PK = getPublicKey(SELLER_SK)
const PRODUCT = `30402:${'b'.repeat(64)}:mug-1`
const LOT = `1440:${'c'.repeat(64)}:lot-1`
const TITLE = 'My Secret List ⚡'

/** Real NIP-44 to self, so the "no plaintext on the wire" proof is cryptographic, not a stub. */
const encryptToSelf = async (plaintext: string): Promise<string> =>
	nip44.v2.encrypt(plaintext, nip44.v2.utils.getConversationKey(SELLER_SK, SELLER_PK))

const decryptToSelf = (ciphertext: string): string => nip44.v2.decrypt(ciphertext, nip44.v2.utils.getConversationKey(SELLER_SK, SELLER_PK))

describe('publishListWorkflow', () => {
	test('creates a public list with a fresh id and returns the coordinate', async () => {
		const { context, published } = createTestPublishContext(SELLER_PK)
		const outcome = await publishListWorkflow(
			{ ...context, createListId: () => 'list-new' },
			{
				visibility: 'public',
				title: 'Mugs',
				description: 'All the mugs',
				items: [PRODUCT, LOT],
			},
		)

		expect(outcome.listId).toBe('list-new')
		expect(outcome.coordinate).toBe(`30003:${SELLER_PK}:list-new`)
		expect(published[0].kind).toBe(30003)
		expect(published[0].tags).toEqual([
			['d', 'list-new'],
			['l', LIST_MARKER],
			['title', 'Mugs'],
			['description', 'All the mugs'],
			['a', PRODUCT],
			['a', LOT],
		])
		expect(published[0].content).toBe('')
	})

	test('an update reuses the given id', async () => {
		const { context, published } = createTestPublishContext(SELLER_PK)
		const outcome = await publishListWorkflow(
			{ ...context, createListId: () => 'unused' },
			{ visibility: 'public', title: 'x', items: [] },
			'list-old',
		)
		expect(outcome.listId).toBe('list-old')
		expect(published[0].tags).toContainEqual(['d', 'list-old'])
	})

	test('a private list publishes ciphertext that contains no plaintext title or coordinate', async () => {
		const { context, published } = createTestPublishContext(SELLER_PK)
		await publishListWorkflow(
			{ ...context, createListId: () => 'list-priv', encryptToSelf },
			{ visibility: 'private', title: TITLE, description: 'hidden', items: [PRODUCT, LOT] },
		)

		const publishedContent = published[0].content
		expect(published[0].tags).toEqual([
			['d', 'list-priv'],
			['l', LIST_PRIVATE_MARKER],
		])
		expect(publishedContent).not.toBe('')
		expect(publishedContent).not.toContain(TITLE)
		expect(publishedContent).not.toContain(PRODUCT)
		expect(publishedContent).not.toContain(LOT)
		expect(publishedContent).not.toContain('hidden')

		// The ciphertext round-trips to the payload only the owner can read.
		expect(decodePrivatePayload(decryptToSelf(publishedContent))).toEqual({
			meta: { title: TITLE, description: 'hidden', image: undefined },
			items: [PRODUCT, LOT],
		})
	})

	test('a private list without a NIP-44 capability refuses (R3)', async () => {
		const { context } = createTestPublishContext(SELLER_PK)
		await expect(publishListWorkflow(context, { visibility: 'private', title: 'x', items: [] })).rejects.toBeInstanceOf(ListPublishError)
	})

	test('a public list publishes with no NIP-44 capability at all (R3)', async () => {
		const { context, published } = createTestPublishContext(SELLER_PK)
		await publishListWorkflow({ ...context, createListId: () => 'list-pub' }, { visibility: 'public', title: 'Public', items: [PRODUCT] })
		expect(published[0].tags).toContainEqual(['l', LIST_MARKER])
	})
})

describe('deleteListWorkflow', () => {
	test('targets the author list coordinate with a NIP-09 request', async () => {
		const { context, published } = createTestPublishContext(SELLER_PK)
		await deleteListWorkflow(context, 'list-1')
		expect(published[0]).toMatchObject({ kind: 5, content: 'List deleted', tags: [['a', `30003:${SELLER_PK}:list-1`]] })
	})
})

describe('detectListConflict', () => {
	test('a newer relay version than the editor loaded is a conflict (R2)', () => {
		expect(detectListConflict(200, 100)).toBe(true)
		expect(detectListConflict(100, 100)).toBe(false)
		expect(detectListConflict(50, 100)).toBe(false)
		expect(detectListConflict(200, undefined)).toBe(false)
		expect(detectListConflict(undefined, 100)).toBe(false)
	})
})
