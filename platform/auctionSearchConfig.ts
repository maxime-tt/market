/**
 * platform/auctionSearchConfig.ts — the auction-lots index settings the host
 * publishes to the browser, shared by the server route that emits them and the
 * web switch that applies them.
 *
 * It sits at the platform root for the same reason `browseSearchConfig.ts`
 * does: BOTH trees need the shape. The server (`platform/server/http/**`) reads
 * it from the environment and puts it into the `/api/config` payload; the web
 * host (`platform/web/**`) reads it back at boot and switches the index client.
 * Neither may import the other — server code must not pull `@platform/web` into
 * itself and web code must not pull `@platform/server` into the browser bundle
 * (`platform/boundary.test.ts`) — so the shared shape lives here.
 *
 * Why the browser gets a `baseUrl` at all: the client runs in the browser, and
 * the RabbitHole service binds loopback on the SERVER's box — for a visitor,
 * `http://127.0.0.1:7711` is their own machine. The host therefore publishes
 * the same-origin proxy path the browser posts to, never the loopback address.
 *
 * Default-off, and independently of browse search: an unset environment
 * resolves to `local`, the proxy is not mounted, and no client dials anything —
 * the lots index changes nothing until its provider is selected.
 */

import type { PublicAppConfig } from '@sdk/config/instance-config'
import type { AuctionIndexProvider } from '@sdk/core/query/queryKeyFactory'

/** The auction-lots block of the public config. */
export interface AuctionSearchPublicConfig {
	/** Always present. `local` means "no index": nothing is mounted and no client dials one. */
	provider: AuctionIndexProvider
	/** What the BROWSER posts to for the index — the app's own origin (`/api/auction-search`). Present only for `rabbithole`. */
	baseUrl?: string
	/** The server-side base the proxy forwards to, published so a deployment's placement is self-describing. No client code reads it. */
	upstream?: string
}

/** The `/api/config` payload as this block extends it. */
export type PublicAppConfigWithAuctionSearch = PublicAppConfig & { auctionsSearch?: AuctionSearchPublicConfig }
