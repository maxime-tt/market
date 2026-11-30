/**
 * platform/web/browse/auctionSearchQuery.ts — the data host for the auction-lots
 * index: the provider switch, and the one query path over it.
 *
 * The switch mirrors `browseQuery.ts`'s ({@link configureBrowseSearch}):
 * a module-level config point, read at query time, defaulting to `local` so
 * nothing changes until the host selects the index. What differs is what the
 * two providers mean. Browse search has a LOCAL fallback (the SDK event-store
 * stream) and the switch chooses between two data sources of equal standing;
 * the lots index has no local counterpart — the auction events on relays are
 * read by the auction screens' own streams — so `local` here means "no index",
 * the query does not fire at all, and its failure is reported rather than
 * papered over with another source's answer.
 *
 * The switch is one config point ({@link configureAuctionSearch}); the default
 * is `local`, i.e. off.
 */

import { queryOptions } from '@tanstack/react-query'
import { auctionKeys, type AuctionIndexProvider } from '@sdk/core/query/queryKeyFactory'
import {
	RabbitHoleAuctionsError,
	rabbitholeAuctionsSearch,
	RABBITHOLE_AUCTIONS_DEFAULT_BASE,
	type AuctionSearchRequest,
	type AuctionSearchResult,
} from './rabbitholeAuctionsClient'

// ---------------------------------------------------------------------------
// Provider switch — one config point, defaulting to off
// ---------------------------------------------------------------------------

export interface AuctionSearchConfig {
	/** The index provider. Omitting it keeps the current value (default `local`, i.e. no index). */
	provider?: AuctionIndexProvider
	/**
	 * The API base the client POSTs to, e.g. `/api/auction-search` on the app's
	 * own origin. Omitting it keeps the current value — and a browser must never
	 * dial the service's loopback default, so a deployed instance always sets it
	 * (the host publishes it in `/api/config`).
	 */
	baseUrl?: string
}

interface ResolvedAuctionSearchConfig {
	provider: AuctionIndexProvider
	baseUrl?: string
}

let auctionSearchConfig: ResolvedAuctionSearchConfig = { provider: 'local' }

/**
 * Choose the lots-index provider as configuration rather than import. Merges
 * into the current config. The default is `local`, so nothing changes until
 * this is called with `rabbithole`.
 */
export function configureAuctionSearch(config: AuctionSearchConfig): void {
	auctionSearchConfig = {
		provider: config.provider ?? auctionSearchConfig.provider,
		baseUrl: config.baseUrl ?? auctionSearchConfig.baseUrl,
	}
}

/** The configured lots-index provider (read at query time, per request). */
export function getAuctionSearchProvider(): AuctionIndexProvider {
	return auctionSearchConfig.provider
}

/**
 * The configured API base for the browser, with a same-origin fallback.
 *
 * `undefined` while the provider is `local`: with the index off there is no
 * route mounted, so there is nothing to post to — and a base left over from a
 * previous provider must never be dialled.
 *
 * A public page must never dial the service's loopback default: `127.0.0.1` in
 * a visitor's browser is the visitor's own machine, and Chrome raises its
 * local-network permission prompt for it. When the host selected the index but
 * published no base URL, the proxy under the app's own origin is the only base
 * the browser may use.
 */
export function getAuctionSearchBaseUrl(): string | undefined {
	if (auctionSearchConfig.provider !== 'rabbithole') return undefined
	return auctionSearchConfig.baseUrl ?? RABBITHOLE_AUCTIONS_DEFAULT_BASE
}

/** Reset the switch to its default (`local`, no base override), primarily for tests. */
export function resetAuctionSearchConfig(): void {
	auctionSearchConfig = { provider: 'local' }
}

// ---------------------------------------------------------------------------
// The index read
// ---------------------------------------------------------------------------

/**
 * Query options for the lots-index read.
 *
 * The key carries the whole read signature. `filters` and `sort` ride along
 * only when the caller states them, so a caller that sends neither keys the
 * same as one that sends empty arrays — the request they produce is identical.
 *
 * Enabled only for `rabbithole`: with the provider off there is no route
 * mounted and no source to read, so the query stays disabled instead of
 * firing a request that can only 404. If it is fired anyway (a caller that
 * builds the options before the switch is applied, or a signal-triggered
 * refetch after the switch flipped), `queryFn` re-reads the provider and
 * throws rather than reaching for a base that is not there.
 */
export function auctionSearchQueryOptions(request: AuctionSearchRequest) {
	const provider = getAuctionSearchProvider()
	const queryKey = auctionKeys.indexSearch({
		query: request.q ?? '',
		limit: request.limit,
		...(request.filters && request.filters.length > 0 ? { filters: request.filters } : {}),
		...(request.sort && request.sort.length > 0 ? { sort: request.sort } : {}),
		provider,
	})
	return queryOptions({
		queryKey,
		enabled: provider === 'rabbithole',
		queryFn: async (context): Promise<AuctionSearchResult> => {
			if (getAuctionSearchProvider() !== 'rabbithole') {
				throw new RabbitHoleAuctionsError('bad-request', 'Auction index: no provider is configured for this instance')
			}
			return rabbitholeAuctionsSearch(request, { signal: context.signal, baseUrl: getAuctionSearchBaseUrl() })
		},
	})
}
