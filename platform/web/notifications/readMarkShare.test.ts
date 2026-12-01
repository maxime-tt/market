import { describe, expect, test } from 'bun:test'
import { capMarks, decodeMarks, encodeMarks, mergeMarks, raisesAny, readMarksTemplate, READ_MARKS_D_TAG } from './readMarkShare'

describe('shared read marks (ADR-0073)', () => {
	test('merge takes the max per stream and drops junk', () => {
		expect(mergeMarks({ orders: 10, 'messages:a': 5 }, { orders: 7, 'messages:a': 9, bad: -1 } as never, null)).toEqual({
			orders: 10,
			'messages:a': 9,
		})
	})
	test('merging is order-free, so a stale copy cannot un-read', () => {
		const a = { orders: 10 }
		const b = { orders: 3, purchases: 4 }
		expect(mergeMarks(a, b)).toEqual(mergeMarks(b, a))
	})
	test('round trip, and malformed content reads as no marks', () => {
		expect(decodeMarks(encodeMarks({ 'bid-updates': 1700000000 }))).toEqual({ 'bid-updates': 1700000000 })
		expect(decodeMarks('not json')).toEqual({})
		expect(decodeMarks('{"v":2,"marks":{"orders":1}}')).toEqual({})
	})
	test('the cap keeps family marks and the newest subjects', () => {
		const marks: Record<string, number> = { orders: 1, purchases: 1 }
		for (let i = 0; i < 10; i++) marks[`messages:${i}`] = 100 + i
		const capped = capMarks(marks, 5)
		expect(Object.keys(capped).sort()).toEqual(['messages:7', 'messages:8', 'messages:9', 'orders', 'purchases'])
	})
	test('raisesAny only when something goes up', () => {
		expect(raisesAny({ orders: 5 }, { orders: 5 })).toBe(false)
		expect(raisesAny({ orders: 6 }, { orders: 5 })).toBe(true)
		expect(raisesAny({ 'messages:x': 1 }, {})).toBe(true)
	})
	test('the event carries only the d tag', () => {
		expect(readMarksTemplate('c', 1).tags).toEqual([['d', READ_MARKS_D_TAG]])
	})
})
