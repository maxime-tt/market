/**
 * platform/web/ssr/renderAppPage.fixture.tsx — renders a product page and a
 * category page with `renderAppPage` from fixture events and prints them as
 * JSON. `renderAppPage.test.tsx` runs it in its own `bun` process: other test
 * files replace app stores with `mock.module`, which lasts for the whole test
 * process, and a server render must see the real ones.
 */
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { PublicAppConfig } from '@sdk/config/instance-config'
import { productCode, productPath } from '@sdk/commerce/products/productUrls'
import { renderAppPage } from './renderAppPage'
import type { SsrPayload, SsrRawEvent } from './ssrPayload'

const ORIGIN = 'https://market.example'
const seller = generateSecretKey()
const sellerPk = getPublicKey(seller)

const config = {
	schemaVersion: 'public-config-v1',
	name: 'Test Market',
	displayName: 'Test Market',
	picture: '/images/logo.svg',
	banner: '/images/market-background.jpg',
	allowRegister: true,
	defaultCurrency: 'USD',
	showNostrLink: false,
	handlerId: 'plebeian-market-handler',
	siteUrl: ORIGIN,
	publicRelays: [],
	trustedMints: [],
	socialLinks: {},
	ownerPk: sellerPk,
	appRelay: 'ws://localhost:1',
	stage: 'production',
	nip46Relay: 'ws://localhost:1',
	appSettings: null,
	appPublicKey: sellerPk,
	needsSetup: false,
	serverReady: true,
	externalZapRelaysEnabled: false,
} as unknown as PublicAppConfig

let clock = 1_700_000_000
function listing(d: string, title: string, category: string): SsrRawEvent {
	return finalizeEvent(
		{
			kind: 30402,
			created_at: clock++,
			content: `About ${title}`,
			tags: [
				['d', d],
				['title', title],
				['price', '21000', 'SATS'],
				['t', category],
				['stock', '3'],
				['image', 'https://cdn.example/item.png'],
			],
		},
		seller,
	) as unknown as SsrRawEvent
}

const profile = finalizeEvent(
	{ kind: 0, created_at: clock++, content: JSON.stringify({ name: 'Satoshi Stall' }), tags: [] },
	seller,
) as unknown as SsrRawEvent

const wallet = listing('wallet', 'Hardware Wallet', 'Bitcoin')
const miner = listing('miner', 'Home Miner', 'Bitcoin')
const painting = listing('painting', 'Orange Painting', 'Art')

const product = await renderAppPage({
	v: 1,
	path: productPath(wallet),
	config,
	product: { code: productCode(sellerPk, 'wallet'), event: wallet, sellerProfile: profile },
})
const category = await renderAppPage({
	v: 1,
	path: '/products/bitcoin',
	config,
	products: [wallet, miner, painting],
	stream: { tag: 'Bitcoin', events: [miner, wallet] },
} satisfies SsrPayload)

// The live instance's name, and a seller with no kind 0 on the app relay.
const live = await renderAppPage({
	v: 1,
	path: productPath(wallet),
	config: { ...config, name: 'Plebeian Reckless', displayName: 'Plebeian Reckless' },
	product: { code: productCode(sellerPk, 'wallet'), event: wallet },
})

process.stdout.write(JSON.stringify({ sellerPk, events: { wallet, miner, painting }, product, category, live }))
process.exit(0)
