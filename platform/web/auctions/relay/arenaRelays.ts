/**
 * platform/web/auctions/relay/arenaRelays.ts — where a lot page reads and
 * publishes arena traffic (ADR-0065).
 *
 * This instance's validators read bids from, and publish their facts to, the
 * instance relay. Public relays do not store arena kinds (measured 2026-11-30:
 * every bid was acknowledged by 1 of 4 relays, the instance relay), so asking
 * them costs three sockets, three REQs per filter and a slower caught-up
 * marker for nothing. The rule is the one the kind-1448 terms read already
 * uses: the instance relay alone when there is one, the query relays
 * otherwise.
 */
import { arenaParamsRelays } from '@sdk/commerce/auctions/arena'
import { getAppRelayUrl } from '@platform/web/readContext'
import { webRelayPolicy } from '@platform/web/sdkNostrIo'
import { configStore } from '@sdk/config/app-config'

export function webArenaRelays(): string[] {
	const appRelay = getAppRelayUrl() ?? configStore.get().config.appRelay
	return arenaParamsRelays(appRelay, webRelayPolicy('query'))
}
