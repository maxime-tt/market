/**
 * `auctionPublishMintGate.test.ts` — the §6.2 fix: the create gate.
 *
 * The chain commits its mint in the anchored kind-1448 terms and REQUIRES the root
 * create to name that committed `mint_url`. When that URL is a genesis-bound loopback
 * address (`http://127.0.0.1:3338`) a public-origin page cannot reach it, so a lot
 * naming it would be unfundable. The create therefore keeps naming the committed URL
 * but REFUSES to publish at all when no browser-reachable, keyset-verified mint exists
 * for the generation — the chain's own advertised `mint_origin`, else a configured
 * substitute. The substitute is never written into the create; it is only checked.
 *
 * The publish wiring composes its reads directly, so the auth capability, the wallet
 * signer, the kind-1448 read and the mint resolver are mocked; the REAL
 * `publishArenaCreate` runs, so the published event's content is what the create path
 * actually produces (ADR-0005: no relay, no mint, no socket).
 */
import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { finalizeEvent, getPublicKey } from 'nostr-tools/pure'
import type { Event } from '@sdk/core/nostr-io'
import type { ChainMintResolution } from '@sdk/commerce/payments/chainMint'
import type { AuctionFormData } from '@sdk/commerce/auctions/auctionForm'

const SELLER_SK = new Uint8Array(32).fill(7)
const SELLER = getPublicKey(SELLER_SK)
const WALLET = '02' + 'ab'.repeat(32)
const KEYSET = '0102b930f4dc2d6a8cb29b56e30d3e16436337859f54b77849ad1a1297be2880a1'
const COMMITTED_MINT = 'http://127.0.0.1:3338'
const ADVERTISED = 'https://mint.example'
const RELAY = 'wss://relay.test'

const FORM: AuctionFormData = {
	auctionId: 'lot-1',
	title: 'Title',
	description: 'Description',
	imageUrl: 'https://img.example/1.png',
	media: [],
	category: 'Collectibles',
	name: 'Studio',
	startPrice: '1000',
	minIncrement: '100',
	mode: 'fixed',
	windowSec: '',
	durationSec: 3600,
	v4vSplit: [],
}

// =============================================================================
// The state the mocks read
// =============================================================================

let params: { terms: { mint_url: string | null; keyset_id: string | null; mint_origin: string | null } } | null = null
let resolution: ChainMintResolution = { ok: true, mintUrl: ADVERTISED, keysetId: KEYSET }
let resolutionArgs: unknown = null
const published: Event[] = []

const resolveEscrowMintUrlMock = mock(async (terms: unknown) => {
	resolutionArgs = terms
	return resolution
})

// =============================================================================
// Mocks — registered before the module under test is imported
//
// The real namespaces are imported dynamically (not statically) so their values can
// be spread into `mock.module`: a static import is bound before the mock registers.
// =============================================================================

const realAuthStore = await import('@platform/web/auth/authStore')
mock.module('@platform/web/auth/authStore', () => ({
	...realAuthStore,
	getActiveSignerCapability: () => ({
		getPublicKey: async () => SELLER,
		signEvent: async (template: Event) => finalizeEvent(template, SELLER_SK),
	}),
}))

const realWalletOps = await import('@platform/web/wallet/walletOps')
mock.module('@platform/web/wallet/walletOps', () => ({
	...realWalletOps,
	walletOps: {
		...realWalletOps.walletOps,
		ensureAuctionWalletKey: async () => {},
		getAuctionBidWalletSigner: () => ({ pubkey: WALLET }),
	},
}))

const realChainMint = await import('@platform/web/chainMint')
mock.module('@platform/web/chainMint', () => ({ ...realChainMint, resolveEscrowMintUrl: resolveEscrowMintUrlMock }))

const realArenaParamsRead = await import('@platform/web/auctions/relay/arenaParamsRead')
mock.module('@platform/web/auctions/relay/arenaParamsRead', () => ({
	...realArenaParamsRead,
	createWebArenaParamsRead: () => async () => ({ params, refusals: [] }),
}))

const realSdkNostrIo = await import('@platform/web/sdkNostrIo')
mock.module('@platform/web/sdkNostrIo', () => ({
	...realSdkNostrIo,
	webRelayPolicy: () => [RELAY],
	createWebNostrIo: () => ({
		publish: async (event: Event) => {
			published.push(event)
			return { id: event.id, acks: [{ url: RELAY, accepted: true }] }
		},
	}),
}))

const realReadContext = await import('@platform/web/readContext')
mock.module('@platform/web/readContext', () => ({ ...realReadContext, getReadContext: () => ({ store: {} }) }))

import { publishAuctionCreate } from '@platform/web/auctions/auctionPublish'
import { ArenaCreateRefusalError } from '@sdk/commerce/auctions/auctionPublishValidation'

// =============================================================================
// The gate
// =============================================================================

describe('the create mint gate', () => {
	beforeEach(() => {
		published.length = 0
		resolutionArgs = null
		resolution = { ok: true, mintUrl: ADVERTISED, keysetId: KEYSET }
		params = { terms: { mint_url: COMMITTED_MINT, keyset_id: KEYSET, mint_origin: null } }
	})

	test('refuses to publish when no browser-reachable mint exists for the generation', async () => {
		resolution = { ok: false, refusal: 'chain.mint.no-reachable-origin', message: 'no reachable origin' }

		const error = await publishAuctionCreate(FORM).then(
			() => null,
			(e) => e,
		)

		expect(error).toBeInstanceOf(ArenaCreateRefusalError)
		expect((error as ArenaCreateRefusalError).refusal).toBe('create.mint-unreachable')
		// Nothing was offered to any relay: the lot is refused, not published broken.
		expect(published).toHaveLength(0)
		// The gate hands the resolver the committed URL, its keyset and the chain's
		// advertised origin — never a substituted one.
		expect(resolutionArgs).toEqual({ mintUrl: COMMITTED_MINT, keysetId: KEYSET, advertisedOrigin: null })
	})

	test('publishes the committed mint_url — not the reachable substitute — when a mint resolves', async () => {
		params = { terms: { mint_url: COMMITTED_MINT, keyset_id: KEYSET, mint_origin: ADVERTISED } }
		resolution = { ok: true, mintUrl: ADVERTISED, keysetId: KEYSET }

		const result = await publishAuctionCreate(FORM)

		expect(published).toHaveLength(1)
		const content = JSON.parse(published[0].content) as { mintUrl?: string }
		// The chain refuses a create naming anything but its committed mint, so the
		// resolved substitute is only verified, never written down.
		expect(content.mintUrl).toBe(COMMITTED_MINT)
		expect(content.mintUrl).not.toBe(ADVERTISED)
		expect(result.eventId).toBe(published[0].id)
	})
})
