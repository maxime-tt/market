import { describe, expect, test } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { configKeys, productKeys, profileKeys } from '@sdk/core/query/queryKeyFactory'
import type { PublicAppConfig } from '@sdk/config/instance-config'
import { productResolveKeys } from '@platform/web/products/productUrlResolve'
import {
	bindSeededEvents,
	readSsrPayload,
	seedQueryClient,
	serializeSsrPayload,
	ssrPayloadScript,
	ssrStreamSeedKey,
	ssrTilesKey,
	ssrAppBarKey,
	SSR_PAYLOAD_ID,
	type SsrPayload,
	type SsrRawEvent,
} from './ssrPayload'

const config = { name: 'M', appRelay: 'ws://x' } as unknown as PublicAppConfig
const PK = 'a'.repeat(64)

function raw(kind: number, content: string, tags: string[][] = []): SsrRawEvent {
	return { id: String(kind).padStart(64, '0'), pubkey: PK, created_at: 1, kind, tags, content, sig: 'b'.repeat(128) }
}

/** A stand-in for `document`, holding one element with the given text. */
function docWith(text: string | null): Document {
	return { getElementById: (id: string) => (id === SSR_PAYLOAD_ID && text !== null ? { textContent: text } : null) } as unknown as Document
}

describe('serializeSsrPayload', () => {
	test('no relay string can close the script or break the parse', () => {
		const hostile = '</script><script>alert(1)</script><!-- \u2028\u2029'
		const payload: SsrPayload = { v: 1, path: '/p', config, product: { code: 'c', event: raw(30402, hostile, [['title', hostile]]) } }
		const out = serializeSsrPayload(payload)
		expect(out).not.toContain('<')
		expect(out).not.toContain('\u2028')
		expect(out).not.toContain('\u2029')
		expect(JSON.parse(out)).toEqual(payload)
		expect(ssrPayloadScript(payload)).toBe(`<script type="application/json" id="${SSR_PAYLOAD_ID}">${out}</script>`)
	})
})

describe('readSsrPayload', () => {
	const payload: SsrPayload = { v: 1, path: '/products/bitcoin', config }
	const text = serializeSsrPayload(payload)

	test('reads the payload for the path it was rendered for, trailing slash or not', () => {
		expect(readSsrPayload(docWith(text), '/products/bitcoin')).toEqual(payload)
		expect(readSsrPayload(docWith(text), '/products/bitcoin/')).toEqual(payload)
	})

	test('another path, a missing or broken script, or another version gives null (createRoot, no hydration)', () => {
		expect(readSsrPayload(docWith(text), '/products/art')).toBeNull()
		expect(readSsrPayload(docWith(null), '/products/bitcoin')).toBeNull()
		expect(readSsrPayload(docWith('{not json'), '/products/bitcoin')).toBeNull()
		expect(readSsrPayload(docWith(JSON.stringify({ ...payload, v: 2 })), '/products/bitcoin')).toBeNull()
		expect(readSsrPayload(docWith(JSON.stringify({ v: 1, path: '/products/bitcoin' })), '/products/bitcoin')).toBeNull()
	})
})

describe('seedQueryClient', () => {
	test('the server and the browser seed the same queries from one payload', () => {
		const product = raw(30402, 'About', [['d', 'w']])
		const profile = raw(0, JSON.stringify({ name: 'Satoshi', picture: 'https://cdn.example/p.png' }))
		const payload: SsrPayload = {
			v: 1,
			path: '/products/bitcoin/w-abcd1234',
			config,
			tiles: [{ name: 'Bitcoin', count: 1 }],
			stream: { tag: 'Bitcoin', events: [product] },
			product: { code: 'abcd1234', event: product, sellerProfile: profile },
		}
		const qc = new QueryClient()
		seedQueryClient(qc, payload, 1)

		expect(qc.getQueryData<unknown>(configKeys.all)).toEqual(config)
		expect(qc.getQueryData<unknown>(ssrTilesKey)).toEqual(payload.tiles)
		expect((qc.getQueryData<unknown>(ssrStreamSeedKey('Bitcoin')) as Array<{ id: string }>).map((e) => e.id)).toEqual([product.id])
		expect((qc.getQueryData(productResolveKeys.code('abcd1234')) as { id: string }).id).toBe(product.id)
		expect((qc.getQueryData(productKeys.details(product.id)) as { id: string }).id).toBe(product.id)
		const seeded = qc.getQueryData(profileKeys.details(PK)) as { profile: { name?: string }; user: unknown }
		expect(seeded.profile.name).toBe('Satoshi')
		expect(seeded.user).toBeNull()
	})

	test("without the seller's kind 0 the seller resolves to no profile (the card shows the npub), stale so the browser still looks", () => {
		const product = raw(30402, 'About')
		const qc = new QueryClient()
		seedQueryClient(qc, {
			v: 1,
			path: '/p',
			config,
			product: { code: 'c', event: product, sellerProfile: { ...raw(0, '{}'), pubkey: 'c'.repeat(64) } },
		})
		expect(qc.getQueryData(profileKeys.details(PK)) as unknown).toEqual({ profile: null, user: null })
		expect(qc.getQueryState(profileKeys.details(PK))?.dataUpdatedAt).toBe(0)
		expect(qc.getQueryData(profileKeys.details('c'.repeat(64)))).toBeUndefined()

		const other = new QueryClient()
		seedQueryClient(other, { v: 1, path: '/p', config, product: { code: 'c', event: product, sellerProfile: raw(1, '{}') } })
		expect(other.getQueryData(profileKeys.details(PK)) as unknown).toEqual({ profile: null, user: null })
	})

	test('the app bar estimate is seeded under its key', () => {
		const qc = new QueryClient()
		const appBar = { brand: 'Plebeian Reckless', hasLogo: true, labels: ['Products', 'Auctions', 'Community'], minWidth: 1377 }
		seedQueryClient(qc, { v: 1, path: '/p', config, appBar })
		expect(qc.getQueryData(ssrAppBarKey) as unknown).toEqual(appBar)
	})
})

describe('bindSeededEvents', () => {
	const product = raw(30402, 'About', [['d', 'w']])
	const payload: SsrPayload = {
		v: 1,
		path: '/products/bitcoin/w-abcd1234',
		config,
		stream: { tag: 'Bitcoin', events: [product] },
		product: { code: 'abcd1234', event: product },
	}
	const ndk = { stand: 'in' } as unknown as Parameters<typeof bindSeededEvents>[2]
	const ndkOf = (value: unknown) => (value as { ndk?: unknown }).ndk

	test('seeded events have no NDK (the first render matches the server); after binding they carry the browser NDK, same timestamp', () => {
		const qc = new QueryClient()
		seedQueryClient(qc, payload, 7)
		expect(ndkOf(qc.getQueryData(productKeys.details(product.id)))).toBeUndefined()

		bindSeededEvents(qc, payload, ndk)

		expect(ndkOf(qc.getQueryData(productKeys.details(product.id)))).toBe(ndk)
		expect(ndkOf(qc.getQueryData(productResolveKeys.code('abcd1234')))).toBe(ndk)
		expect((qc.getQueryData(ssrStreamSeedKey('Bitcoin')) as unknown[]).map(ndkOf)).toEqual([ndk])
		expect(qc.getQueryState(productKeys.details(product.id))?.dataUpdatedAt).toBe(7)
		expect((qc.getQueryData(productKeys.details(product.id)) as { id: string }).id).toBe(product.id)
	})

	test('an entry a query already replaced, or no NDK yet, is left alone', () => {
		const qc = new QueryClient()
		seedQueryClient(qc, payload, 7)
		const fresh = { id: 'f'.repeat(64) }
		qc.setQueryData(productKeys.details(product.id), fresh)

		bindSeededEvents(qc, payload, undefined)
		expect(ndkOf(qc.getQueryData(productResolveKeys.code('abcd1234')))).toBeUndefined()

		bindSeededEvents(qc, payload, ndk)
		expect(qc.getQueryData<unknown>(productKeys.details(product.id))).toBe(fresh)
	})
})
