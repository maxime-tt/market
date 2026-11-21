import { describe, expect, test } from 'bun:test'
import { ownRelayFirst } from './arenaAuctionRead'

const OWN = 'wss://relay.example/'
const PUB = 'wss://public.example/'
const isOwn = (url: string) => url === OWN

describe('ownRelayFirst (ADR-0038)', () => {
	test('no gate without our relay, or with only our relay', () => {
		expect(ownRelayFirst([PUB], isOwn)).toBeNull()
		expect(ownRelayFirst([OWN], isOwn)).toBeNull()
	})

	test('public relays wait until our relay opens the gate', async () => {
		const order = ownRelayFirst([OWN, PUB], isOwn, 60_000)!
		let opened = false
		void order.opened.then(() => (opened = true))
		await Bun.sleep(5)
		expect(opened).toBe(false)
		order.open()
		await order.opened
		expect(opened).toBe(true)
	})

	test('the gate opens by itself after the hold', async () => {
		const order = ownRelayFirst([OWN, PUB], isOwn, 10)!
		const t0 = Date.now()
		await order.opened
		expect(Date.now() - t0).toBeGreaterThanOrEqual(8)
	})
})
