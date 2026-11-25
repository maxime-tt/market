import { describe, expect, test } from 'bun:test'
import { LIST_KIND, LIST_MARKER, LIST_PRIVATE_MARKER } from './listConstants'
import { buildListEventData, metadataTags, readListId, readListMarker, readListMeta, readPublicListItems } from './listEvent'

const PRODUCT = '30402:bbbb:widget'
const LOT = '1440:cccc:lot-1'

describe('buildListEventData', () => {
	test('a public list carries its metadata and items as tags with empty content', async () => {
		const data = await buildListEventData({
			id: 'd-1',
			visibility: 'public',
			title: 'Mugs',
			description: 'All the mugs',
			image: 'https://img/m.png',
			items: [PRODUCT, LOT],
		})

		expect(data).toEqual({
			kind: LIST_KIND,
			content: '',
			tags: [
				['d', 'd-1'],
				['l', LIST_MARKER],
				['title', 'Mugs'],
				['description', 'All the mugs'],
				['image', 'https://img/m.png'],
				['a', PRODUCT],
				['a', LOT],
			],
		})
	})

	test('a zero-item public list is valid', async () => {
		const data = await buildListEventData({ id: 'd-1', visibility: 'public', title: 'Empty', items: [] })
		expect(readPublicListItems(data.tags)).toEqual([])
	})

	test('the client tag is appended last', async () => {
		const data = await buildListEventData({
			id: 'd-1',
			visibility: 'public',
			title: 'Mugs',
			items: [],
			clientTag: ['client', 'Plebeian Market'],
		})
		expect(data.tags.at(-1)).toEqual(['client', 'Plebeian Market'])
	})

	test('a private list keeps only the marker public and encrypts metadata + items (D2)', async () => {
		let plaintext = ''
		const data = await buildListEventData({
			id: 'd-2',
			visibility: 'private',
			title: 'My Secret List ⚡',
			description: 'hidden',
			items: [PRODUCT],
			encryptToSelf: async (value) => {
				plaintext = value
				return 'ciphertext'
			},
		})

		expect(data.kind).toBe(LIST_KIND)
		expect(data.tags).toEqual([
			['d', 'd-2'],
			['l', LIST_PRIVATE_MARKER],
		])
		expect(data.content).toBe('ciphertext')
		expect(JSON.parse(plaintext)).toContainEqual(['title', 'My Secret List ⚡'])
		expect(JSON.parse(plaintext)).toContainEqual(['a', PRODUCT])
	})

	test('a private list without encryptToSelf throws before it can leak plaintext', async () => {
		await expect(buildListEventData({ id: 'd-2', visibility: 'private', title: 'x', items: [] })).rejects.toThrow('requires encryptToSelf')
	})
})

describe('list event readers', () => {
	test('reads public item coordinates in order', () => {
		expect(
			readPublicListItems([
				['a', PRODUCT],
				['title', 'x'],
				['a', LOT],
				['a', ''],
			]),
		).toEqual([PRODUCT, LOT])
		expect(readPublicListItems(undefined)).toEqual([])
	})

	test('reads public metadata, omitting absent fields', () => {
		expect(
			readListMeta([
				['title', 'Mugs'],
				['description', 'd'],
			]),
		).toEqual({ title: 'Mugs', description: 'd', image: undefined })
		expect(metadataTags({ title: 'Mugs' })).toEqual([['title', 'Mugs']])
	})

	test('reads the id and the marker', () => {
		expect(
			readListId([
				['d', 'd-1'],
				['l', LIST_MARKER],
			]),
		).toBe('d-1')
		expect(
			readListMarker([
				['d', 'd-1'],
				['l', LIST_MARKER],
			]),
		).toBe(LIST_MARKER)
		expect(readListId(undefined)).toBe('')
		expect(readListMarker([['d', 'd-1']])).toBeUndefined()
	})
})
