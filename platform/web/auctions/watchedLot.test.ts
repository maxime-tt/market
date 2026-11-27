/**
 * `watchedLot.test.ts` — the watched-lot seam's verdict filter, without a relay.
 *
 * It pins the scoping that keeps the watched lane honest: the subscription it
 * opens is a kind-1445 tagged with **exactly** the watched coordinate, so a
 * verdict for any other lot is never delivered to it.
 */
import { describe, expect, test } from 'bun:test'
import { ARENA_VERDICT_KIND } from '@sdk/commerce/auctions/constants'
import { watchedLotVerdictFilter } from './watchedLot'

describe('watchedLotVerdictFilter', () => {
	test('scopes the verdict subscription to exactly the watched coordinate', () => {
		expect(watchedLotVerdictFilter('1440:seller-one:lot-1')).toEqual({
			kinds: [ARENA_VERDICT_KIND],
			'#auction': ['1440:seller-one:lot-1'],
		})
	})

	test('a verdict for another coordinate is a different filter, so it never reaches the lane', () => {
		expect(watchedLotVerdictFilter('1440:seller-one:lot-1')).not.toEqual(watchedLotVerdictFilter('1440:seller-one:lot-2'))
	})
})
