import { describe, test, expect, afterEach, mock, spyOn } from 'bun:test'

const originalWarn = console.warn
const originalError = console.error
console.warn = () => {}
console.error = () => {}

// The client moved to the SDK (store drain D1 slice 4); the binding imports
// `@sdk/commerce/payments/ctxcnClient`, so the mock must name that module. It stands in for the
// ContextVM price service: no real relay connections in tests. There is no HTTP fallback any more
// (ADR-0039), so each test sets what ContextVM answers.
const cvm: { answer: () => unknown; calls: number } = { answer: () => null, calls: 0 }
mock.module('@sdk/commerce/payments/ctxcnClient', () => ({
	PlebianCurrencyClient: class {
		async callTool() {
			cvm.calls++
			return cvm.answer()
		}
	},
}))
const answerRates = (rates: Record<string, number>) => {
	cvm.answer = () => ({ rates })
}
const answerError = () => {
	cvm.answer = () => ({ error: 'price service down' })
}

import { convertCurrencyToSats, fetchBtcExchangeRates } from '@platform/web/payments/exchangeRatesQuery'

const ORIGINAL_FETCH = globalThis.fetch

const MOCK_RATES: Record<string, number> = {
	SATS: 1,
	BTC: 1,
	USD: 100000,
	EUR: 92000,
	GBP: 78000,
	JPY: 15000000,
}

describe('external.tsx - fetchBtcExchangeRates', () => {
	afterEach(() => {
		globalThis.fetch = ORIGINAL_FETCH
	})

	test('reads rates from ContextVM', async () => {
		answerRates({ USD: 102000, EUR: 94000, GBP: 80000 })

		const result = await fetchBtcExchangeRates()

		expect(result.USD).toBe(102000)
		expect(result.EUR).toBe(94000)
		expect(result.GBP).toBe(80000)
	})

	test('throws when ContextVM fails', async () => {
		answerError()

		await expect(fetchBtcExchangeRates()).rejects.toThrow('Failed to fetch BTC exchange rates')
	})

	test('never calls a third-party price API (ADR-0039)', async () => {
		let fetched = 0
		globalThis.fetch = mock(async () => {
			fetched++
			return new Response('{}')
		}) as unknown as typeof fetch
		answerError()

		await expect(fetchBtcExchangeRates()).rejects.toThrow('Failed to fetch BTC exchange rates')
		expect(fetched).toBe(0)
	})

	test('does not cache rates in localStorage', async () => {
		answerRates({ USD: 103000 })

		await fetchBtcExchangeRates()

		// `getItem` returns `null` for a missing key per the Web Storage
		// spec; the optional chain yields `undefined` only when
		// localStorage itself doesn't exist. We accept both — the
		// invariant is "no entry written for this key", regardless of
		// whether another test polyfilled localStorage globally
		// (bidderPathRelease.test.ts and bidderChainRecords.test.ts
		// install a Map-backed shim that leaks across files in the same
		// Bun process).
		const stored = globalThis.localStorage?.getItem('btc_exchange_rates')
		expect(stored == null).toBe(true)
	})

	test('always fetches fresh rates on every call', async () => {
		cvm.calls = 0
		cvm.answer = () => ({ rates: { USD: 100000 + cvm.calls * 1000 } })

		const result1 = await fetchBtcExchangeRates()
		const result2 = await fetchBtcExchangeRates()
		const result3 = await fetchBtcExchangeRates()

		expect(result1.USD).toBe(101000)
		expect(result2.USD).toBe(102000)
		expect(result3.USD).toBe(103000)
		expect(cvm.calls).toBe(3)
	})
})

describe('external.tsx - convertCurrencyToSats', () => {
	afterEach(() => {
		globalThis.fetch = ORIGINAL_FETCH
	})

	test('returns amount directly for sats currency', async () => {
		const result = await convertCurrencyToSats('sats', 5000)
		expect(result).toBe(5000)
	})

	test('returns amount directly for SATS currency (uppercase)', async () => {
		const result = await convertCurrencyToSats('SATS', 5000)
		expect(result).toBe(5000)
	})

	test('returns amount directly for sat currency', async () => {
		const result = await convertCurrencyToSats('sat', 1000)
		expect(result).toBe(1000)
	})

	test('returns null for empty currency', async () => {
		const result = await convertCurrencyToSats('', 100)
		expect(result).toBeNull()
	})

	test('returns null for zero amount', async () => {
		const result = await convertCurrencyToSats('USD', 0)
		expect(result).toBeNull()
	})

	test('returns null for negative amount', async () => {
		const result = await convertCurrencyToSats('USD', -50)
		expect(result).toBeNull()
	})

	test('returns null for very small amount', async () => {
		const result = await convertCurrencyToSats('USD', 0.00001)
		expect(result).toBeNull()
	})

	test('returns null for unsupported currency', async () => {
		const result = await convertCurrencyToSats('XYZ', 100)
		expect(result).toBeNull()
	})

	test('converts USD to sats correctly', async () => {
		answerRates(MOCK_RATES)

		const result = await convertCurrencyToSats('USD', 100)

		expect(result).not.toBeNull()
		const sats = result!
		const expectedSats = (100 / 100000) * 100000000
		expect(sats).toBe(expectedSats)
	})

	test('converts EUR to sats correctly', async () => {
		answerRates(MOCK_RATES)

		const result = await convertCurrencyToSats('EUR', 92)

		expect(result).not.toBeNull()
		const sats = result!
		const expectedSats = (92 / 92000) * 100000000
		expect(sats).toBe(expectedSats)
	})

	test('handles currency case insensitively', async () => {
		answerRates(MOCK_RATES)

		const result = await convertCurrencyToSats('usd', 50)

		expect(result).not.toBeNull()
		const sats = result!
		const expectedSats = (50 / 100000) * 100000000
		expect(sats).toBe(expectedSats)
	})

	test('returns null when exchange rate fetch fails', async () => {
		answerError()

		const result = await convertCurrencyToSats('USD', 100)
		expect(result).toBeNull()
	})
})
