/**
 * `sellerFlag.test.ts` — the pure half of the seller predicate: d-tag shape, event template,
 * the fail-closed parser, the filter, the newest-wins rule and the query keys. The workflow
 * read over a fake `EventReadContext` is pinned separately in `sellerRead.test.ts`.
 */
import { describe, expect, test } from 'bun:test'
import {
	buildSellerFlagEventData,
	buildSellerFlagFilter,
	DEFAULT_SELLER_ONBOARDING_SETTINGS,
	parseSellerFlagContent,
	parseSellerFlagEvents,
	SELLER_FLAG_KIND,
	SELLER_FLAG_LABEL,
	sellerFlagDTag,
	sellerFlagKeys,
} from './sellerFlag'

const APP = 'a'.repeat(64)
const ALICE = 'b'.repeat(64)

describe('sellerFlagDTag', () => {
	test('namespaces the flag by the instance app pubkey', () => {
		expect(sellerFlagDTag(APP)).toBe(`plebeian:seller:${APP}`)
	})

	test('throws when the app pubkey is not 64 hex chars', () => {
		expect(() => sellerFlagDTag('not-a-pubkey')).toThrow()
		expect(() => sellerFlagDTag('A'.repeat(64))).toThrow() // uppercase is not hex here
		expect(() => sellerFlagDTag('a'.repeat(63))).toThrow()
	})
})

describe('buildSellerFlagEventData', () => {
	test('is a kind-30078 event whose content is the settings JSON and whose tags carry d + l', () => {
		expect(buildSellerFlagEventData(APP)).toEqual({
			kind: SELLER_FLAG_KIND,
			content: JSON.stringify({ seller: true }),
			tags: [
				['d', `plebeian:seller:${APP}`],
				['l', SELLER_FLAG_LABEL],
			],
		})
	})

	test('defaults to seller:true and accepts an explicit setting', () => {
		expect(buildSellerFlagEventData(APP).content).toBe('{"seller":true}')
		expect(buildSellerFlagEventData(APP, { seller: false }).content).toBe('{"seller":false}')
	})
})

describe('parseSellerFlagContent', () => {
	test('true only for the exact boolean true', () => {
		expect(parseSellerFlagContent('{"seller":true}')).toEqual({ seller: true })
		expect(parseSellerFlagContent('{"seller":false}')).toEqual({ seller: false })
	})

	test('fails closed on every other value, shape or content', () => {
		expect(parseSellerFlagContent('{"seller":1}')).toEqual({ seller: false })
		expect(parseSellerFlagContent('{"seller":"true"}')).toEqual({ seller: false })
		expect(parseSellerFlagContent('{}')).toEqual({ seller: false })
		expect(parseSellerFlagContent('null')).toEqual({ seller: false })
		expect(parseSellerFlagContent('')).toEqual({ seller: false })
		expect(parseSellerFlagContent('{bad json')).toEqual({ seller: false })
	})

	test('never throws', () => {
		expect(() => parseSellerFlagContent('{bad json')).not.toThrow()
	})
})

describe('buildSellerFlagFilter', () => {
	test('is kind 30078 for the author with the instance d-tag, limit 1', () => {
		expect(buildSellerFlagFilter(APP, ALICE)).toEqual({
			kinds: [30078],
			authors: [ALICE],
			'#d': [`plebeian:seller:${APP}`],
			limit: 1,
		})
	})
})

describe('parseSellerFlagEvents', () => {
	test('no events reads as false', () => {
		expect(parseSellerFlagEvents([])).toBe(false)
	})

	test('picks the newest version when both are present', () => {
		expect(
			parseSellerFlagEvents([
				{ content: '{"seller":false}', created_at: 100 },
				{ content: '{"seller":true}', created_at: 200 },
			]),
		).toBe(true)
		expect(
			parseSellerFlagEvents([
				{ content: '{"seller":true}', created_at: 200 },
				{ content: '{"seller":false}', created_at: 100 },
			]),
		).toBe(true)
	})

	test('events without a positive timestamp never win', () => {
		expect(parseSellerFlagEvents([{ content: '{"seller":true}' }])).toBe(false)
		expect(parseSellerFlagEvents([{ content: '{"seller":true}', created_at: 0 }])).toBe(false)
	})
})

describe('sellerFlagKeys', () => {
	test('shares one literal key across the SDK and the binding', () => {
		expect(sellerFlagKeys.all).toEqual(['seller-flag'])
		expect(sellerFlagKeys.user(APP, ALICE)).toEqual(['seller-flag', APP, ALICE])
	})

	test('the default settings are the closed value', () => {
		expect(DEFAULT_SELLER_ONBOARDING_SETTINGS).toEqual({ seller: false })
	})
})
