/**
 * platform/web/config/auctionSearchBinding.test.ts — the config → switch seam.
 *
 * The payload the host publishes is the ONLY input; the contract under test is
 * that a payload with no `auctionsSearch` block does not touch the switch at
 * all (so a host deployed before this increment keeps the client's off default
 * untouched), that a published block moves both the provider and the base, and
 * that the browse-search block never moves this switch — the two features have
 * separate switches by design.
 *
 * The query path is exercised here too: it stays disabled while the provider is
 * off (nothing is mounted to answer it) and is keyed by the provider, so
 * switching the index on cannot hand a reader the other provider's rows.
 */

import { afterEach, describe, expect, test } from 'bun:test'
import { DEFAULT_INSTANCE_CONFIG, type PublicAppConfig } from '@sdk/config/instance-config'
import type { PublicAppConfigWithAuctionSearch } from '@platform/auctionSearchConfig'
import type { PublicAppConfigWithBrowseSearch } from '@platform/browseSearchConfig'
import { auctionKeys } from '@sdk/core/query/queryKeyFactory'
import { applyAuctionSearchConfig } from './auctionSearchBinding'
import {
	auctionSearchQueryOptions,
	configureAuctionSearch,
	getAuctionSearchBaseUrl,
	getAuctionSearchProvider,
	resetAuctionSearchConfig,
} from '@platform/web/browse/auctionSearchQuery'

const BASE_CONFIG: PublicAppConfig = {
	...DEFAULT_INSTANCE_CONFIG,
	appRelay: 'wss://relay.test',
	stage: 'development',
	nip46Relay: 'wss://relay.nsec.app',
	appSettings: null,
	appPublicKey: 'a'.repeat(64),
	needsSetup: false,
	serverReady: false,
	externalZapRelaysEnabled: false,
}

afterEach(() => {
	resetAuctionSearchConfig()
})

describe('applyAuctionSearchConfig', () => {
	test('a payload without an auctionsSearch block does not touch the switch', () => {
		configureAuctionSearch({ provider: 'rabbithole', baseUrl: '/api/auction-search' })

		applyAuctionSearchConfig(BASE_CONFIG)

		expect(getAuctionSearchProvider()).toBe('rabbithole')
		expect(getAuctionSearchBaseUrl()).toBe('/api/auction-search')
	})

	test('a published block moves the provider and the base', () => {
		expect(getAuctionSearchProvider()).toBe('local')

		applyAuctionSearchConfig({ ...BASE_CONFIG, auctionsSearch: { provider: 'rabbithole', baseUrl: '/api/auction-search' } })

		expect(getAuctionSearchProvider()).toBe('rabbithole')
		expect(getAuctionSearchBaseUrl()).toBe('/api/auction-search')
	})

	test('a host that publishes the default provider keeps the switch off', () => {
		configureAuctionSearch({ provider: 'rabbithole', baseUrl: '/api/auction-search' })

		applyAuctionSearchConfig({ ...BASE_CONFIG, auctionsSearch: { provider: 'local' } })

		expect(getAuctionSearchProvider()).toBe('local')
		// With the index off there is no base at all — a browser must never fall
		// back to the service's loopback default.
		expect(getAuctionSearchBaseUrl()).toBeUndefined()
	})

	test('the browse-search block never moves the auction switch', () => {
		// Both blocks ride the same payload; this one answers for itself only.
		const payload: PublicAppConfigWithAuctionSearch & PublicAppConfigWithBrowseSearch = {
			...BASE_CONFIG,
			browseSearch: { provider: 'rabbithole', baseUrl: '/api/browse-search' },
		}

		applyAuctionSearchConfig(payload)

		expect(getAuctionSearchProvider()).toBe('local')
	})
})

describe('auctionSearchQueryOptions', () => {
	test('while the index is off the query is disabled and keyed off', () => {
		const options = auctionSearchQueryOptions({ q: 'card' })

		expect(options.enabled).toBe(false)
		expect([...options.queryKey]).toEqual([...auctionKeys.indexSearch({ query: 'card', provider: 'local' })])
	})

	test('the key carries the whole read signature and the provider', () => {
		configureAuctionSearch({ provider: 'rabbithole' })

		const options = auctionSearchQueryOptions({ q: 'card', limit: 20, filters: ['verdict = null'], sort: ['endsAt:asc'] })

		expect(options.enabled).toBe(true)
		expect([...options.queryKey]).toEqual([
			...auctionKeys.indexSearch({ query: 'card', limit: 20, filters: ['verdict = null'], sort: ['endsAt:asc'], provider: 'rabbithole' }),
		])
	})

	test('a fired query with the index off reports the missing provider', async () => {
		const options = auctionSearchQueryOptions({ q: 'card' })

		await expect(
			options.queryFn!({ signal: new AbortController().signal, queryKey: options.queryKey } as never),
		).rejects.toMatchObject({ code: 'bad-request' })
	})
})
