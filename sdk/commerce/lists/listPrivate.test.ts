import { describe, expect, test } from 'bun:test'
import { decodePrivatePayload, encodePrivatePayload } from './listPrivate'

describe('private list payload codec', () => {
	test('encodes metadata and items as a JSON array of tag arrays (NIP-51 shape)', () => {
		const encoded = encodePrivatePayload({ title: 'Wishlist', description: 'later', image: 'https://img/x.png' }, [
			'30402:aa:x',
			'1440:bb:y',
		])
		expect(JSON.parse(encoded)).toEqual([
			['title', 'Wishlist'],
			['description', 'later'],
			['image', 'https://img/x.png'],
			['a', '30402:aa:x'],
			['a', '1440:bb:y'],
		])
	})

	test('omits empty optional metadata but keeps the title and items', () => {
		expect(JSON.parse(encodePrivatePayload({ title: '' }, []))).toEqual([])
		expect(decodePrivatePayload(encodePrivatePayload({ title: 'Only' }, ['30402:aa:x']))).toEqual({
			meta: { title: 'Only', description: undefined, image: undefined },
			items: ['30402:aa:x'],
		})
	})

	test('round-trips through decode', () => {
		const payload = { title: 'Mugs', description: 'ceramic', image: 'https://img/m.png' }
		const decoded = decodePrivatePayload(encodePrivatePayload(payload, ['30402:aa:mug-1']))
		expect(decoded).toEqual({ meta: payload, items: ['30402:aa:mug-1'] })
	})

	test('a malformed or foreign plaintext decodes to null, never throws', () => {
		expect(decodePrivatePayload('not json')).toBeNull()
		expect(decodePrivatePayload('{"a":1}')).toBeNull()
		expect(decodePrivatePayload('[["title",1]]')).toBeNull()
		expect(decodePrivatePayload('[["title","ok"],"nope"]')).toBeNull()
		expect(decodePrivatePayload('[]')).toEqual({ meta: { title: '', description: undefined, image: undefined }, items: [] })
	})
})
