import { describe, expect, test } from 'bun:test'
import { getProductCoordinates, getProductId, getProductImages, getProductTitle, isNSFWProduct } from './productReadModel'

const seller = 'a'.repeat(64)

describe('product read model', () => {
	test('uses addressable d-tag identity and standard title fallback', () => {
		const product = { pubkey: seller, tags: [['d', 'coat']] }
		expect(getProductId(product)).toBe('coat')
		expect(getProductCoordinates(product)).toBe(`30402:${seller}:coat`)
		expect(getProductTitle(product)).toBe('Untitled Product')
	})

	test('orders images by the published order tag and recognizes NSFW warning', () => {
		const product = {
			tags: [
				['image', 'second.jpg', '', '2'],
				['image', 'first.jpg', '', '1'],
				['content-warning', 'nsfw'],
			],
		}
		expect(getProductImages(product).map((tag) => tag[1])).toEqual(['first.jpg', 'second.jpg'])
		expect(isNSFWProduct(product)).toBe(true)
	})

	test('drops loopback and private-LAN image URLs before a browser can request them', () => {
		const product = {
			tags: [
				['image', 'http://127.0.0.1:8099/coffee.jpg', '', '1'],
				['image', 'http://localhost:8099/dates.jpg', '', '2'],
				['image', 'http://192.168.1.10/tea.jpg', '', '3'],
				['image', 'https://cdn.example.com/real.jpg', '', '4'],
			],
		}
		expect(getProductImages(product).map((tag) => tag[1])).toEqual(['https://cdn.example.com/real.jpg'])
	})
})
