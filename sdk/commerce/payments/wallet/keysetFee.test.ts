/**
 * `sdk/commerce/payments/wallet/keysetFee.test.ts` — the NUT-02 dust floor and
 * the mint's keyset fee read.
 *
 * The fetch is stubbed: no mint is contacted. The read itself is proven against
 * a real mint in the e2e walkthrough; here the arithmetic and the read's
 * tolerance/refusal behavior are pinned.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { clearKeysetCache } from '@sdk/commerce/auctions/validation'
import { keysetDustFloor, readKeysetInputFeePpk } from './keysetFee'

const MINT = 'https://mint.test'

describe('keysetDustFloor', () => {
	test('is ceil(ppk / 1000) + 1', () => {
		expect(keysetDustFloor(0)).toBe(1)
		expect(keysetDustFloor(1)).toBe(2)
		expect(keysetDustFloor(100)).toBe(2)
		expect(keysetDustFloor(999)).toBe(2)
		expect(keysetDustFloor(1000)).toBe(2)
		expect(keysetDustFloor(1001)).toBe(3)
	})

	test('refuses a ppk that is not a non-negative integer', () => {
		expect(() => keysetDustFloor(-1)).toThrow()
		expect(() => keysetDustFloor(1.5)).toThrow()
		expect(() => keysetDustFloor(Number.NaN)).toThrow()
	})
})

describe('readKeysetInputFeePpk', () => {
	const realFetch = globalThis.fetch

	afterEach(() => {
		globalThis.fetch = realFetch
		clearKeysetCache()
	})

	/** Serve a fixed keyset list from the mint. */
	const serve = (keysets: unknown[]): void => {
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ keysets }), { status: 200 })) as unknown as typeof globalThis.fetch
	}

	test('reads the fee of the keyset the id names', async () => {
		serve([{ id: '00aa', unit: 'sat', active: true, input_fee_ppk: 100 }])
		expect(await readKeysetInputFeePpk(MINT, '00aa')).toBe(100)
	})

	test('a keyset that omits the fee reads as 0', async () => {
		serve([{ id: '00aa', unit: 'sat', active: true }])
		expect(await readKeysetInputFeePpk(MINT, '00aa')).toBe(0)
	})

	test('an empty id reads the active keyset', async () => {
		serve([
			{ id: '00aa', unit: 'sat', active: false, input_fee_ppk: 5 },
			{ id: '00bb', unit: 'sat', active: true, input_fee_ppk: 100 },
		])
		expect(await readKeysetInputFeePpk(MINT, '')).toBe(100)
	})

	test('a short id matches the full form', async () => {
		serve([{ id: '00aabbccddeeff00', unit: 'sat', active: true, input_fee_ppk: 100 }])
		expect(await readKeysetInputFeePpk(MINT, '00aa')).toBe(100)
	})

	test('an unreadable mint is null, not a made-up fee', async () => {
		globalThis.fetch = (async () => {
			throw new Error('down')
		}) as unknown as typeof globalThis.fetch
		expect(await readKeysetInputFeePpk(MINT, '00aa')).toBeNull()
	})

	test('no keyset matches the committed id — null', async () => {
		serve([{ id: '00aa', unit: 'sat', active: true, input_fee_ppk: 100 }])
		expect(await readKeysetInputFeePpk(MINT, '00zz')).toBeNull()
	})
})
