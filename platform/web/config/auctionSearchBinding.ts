/**
 * platform/web/config/auctionSearchBinding.ts — apply the host's published
 * auction-index settings to the client switch.
 *
 * The one place the `/api/config` payload meets
 * {@link configureAuctionSearch}: both config consumers call it — `boot.ts`,
 * which is how the SPA loads its config, and `publicConfigQuery.ts`, which
 * serves the query-side read of the same payload.
 *
 * When the payload carries no `auctionsSearch` block (a host deployed before
 * this increment), the switch is NOT touched at all: the client keeps its
 * `local` default, i.e. no index. That is the default-off guarantee — an old
 * host and a new one behave identically.
 */

import type { PublicAppConfigWithAuctionSearch } from '@platform/auctionSearchConfig'
import { configureAuctionSearch } from '@platform/web/browse/auctionSearchQuery'

/** Point the lots-index client at the provider and base this host publishes, if it publishes any. */
export function applyAuctionSearchConfig(config: PublicAppConfigWithAuctionSearch): void {
	const auctionsSearch = config.auctionsSearch
	if (!auctionsSearch) return
	configureAuctionSearch({ provider: auctionsSearch.provider, baseUrl: auctionsSearch.baseUrl })
}
