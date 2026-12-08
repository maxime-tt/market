/**
 * `platform/web/routes/-adminChainGenerations.test.tsx` — the generation picker on
 * `/admin/chain`.
 *
 * Every `arena init` rotates the chain's escrow terms and the relay accumulates one
 * kind-1448 reading per generation, so the page must list the distinct generations
 * (not just the newest event) and show, per generation, whether a browser may reach
 * a keyset-verified mint for it — the chain's advertised `mint_origin` first, the
 * committed `mint_url` when reachable, then the configured substitutes. Selecting a
 * row is the pin: the existing Save publishes that generation's `params_version`.
 *
 * A real DOM (`happy-dom`, installed before `react-dom` is evaluated) is required:
 * the assertions are about rendered rows and a click. The route component is read
 * through `routeTree.gen` (the route-composition guard forbids importing a route
 * module directly), the generations read is pre-seeded into the query cache, and the
 * keyset read, the settings publish and the relay are stubbed — so the test exercises
 * the page's rendering and its pin publish, not a relay.
 *
 * The `-` prefix keeps TanStack Router's generator from reading this file as a route.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter } from '@tanstack/react-router'
import { Store } from '@tanstack/store'
import { createElement, type ComponentType } from 'react'
import type * as ReactModule from 'react'
import type * as ReactDomClientModule from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { configKeys } from '@sdk/core/query/queryKeyFactory'
import type { ArenaParamsRefusal, ArenaParamsTerms, ParsedArenaParams } from '@sdk/commerce/auctions/arena'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { origin: string; pathname: string; href: string }
}

/**
 * happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct
 * dependency, and it must be evaluated before `react-dom` — so the import is
 * dynamic on purpose (a static import would be hoisted above this install).
 */
const HAPPY_DOM = 'happy-dom'

const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }

/** A public origin, so a loopback mint is correctly judged unreachable (see `pageOrigin`). */
const happyWindow = new Window({ url: 'https://market.example/' })
const globals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []

globals.IS_REACT_ACT_ENVIRONMENT = true

for (const key of Object.getOwnPropertyNames(happyWindow)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, {
			value: Reflect.get(happyWindow, key),
			configurable: true,
			writable: true,
		})
		installedGlobals.push(key)
	} catch {
		// A window property Bun already owns (timers, fetch, …) stays Bun's.
	}
}

// ---------------------------------------------------------------------------
// Fixtures — two chain generations: one loopback-committing, one public
// ---------------------------------------------------------------------------

const APP_PUBKEY = 'app'.padEnd(64, '0')
const OWNER_PUBKEY = 'owner'.padEnd(64, '1')

const LOOPBACK_VERSION = 'a'.repeat(64)
const PUBLIC_VERSION = 'b'.repeat(64)
const LOOPBACK_KEYSET = 'loopback-keyset'
const PUBLIC_KEYSET = 'public-keyset'
const LOOPBACK_MINT = 'http://127.0.0.1:3338'
const PUBLIC_MINT = 'https://mint.playday.it'

const BASE_TERMS: ArenaParamsTerms = {
	group_key: 'g'.repeat(64),
	mint_url: null,
	mint_origin: null,
	keyset_id: null,
	keys: null,
	settlement_safety_sec: null,
	bid_to_consensus_latency_sec: null,
	min_window_sec: null,
	max_window_sec: null,
	min_increment_bps: 200,
	min_duration_sec: null,
	max_duration_sec: null,
	max_proofs: null,
	threshold: 2,
	validators: null,
	max_title_chars: null,
	max_description_chars: null,
	max_image_chars: null,
	max_category_chars: null,
	max_name_chars: null,
	image_rule: null,
	start_price_min: null,
	start_price_max: null,
	increment_min: null,
	increment_max: null,
}

/**
 * The loopback generation anchors HIGHER, so a height-only ordering would list it
 * first — which is exactly the trap the picker's per-row verdict exposes.
 */
const READINGS: ParsedArenaParams[] = [
	{
		eventId: 'evt-loopback',
		signerPubkey: 'v'.padEnd(64, '1'),
		height: 900,
		appHash: 'h'.repeat(64),
		prevParamsVersion: null,
		paramsVersion: LOOPBACK_VERSION,
		terms: { ...BASE_TERMS, mint_url: LOOPBACK_MINT, keyset_id: LOOPBACK_KEYSET },
	},
	{
		eventId: 'evt-public',
		signerPubkey: 'v'.padEnd(64, '1'),
		height: 800,
		appHash: 'h'.repeat(64),
		prevParamsVersion: LOOPBACK_VERSION,
		paramsVersion: PUBLIC_VERSION,
		terms: { ...BASE_TERMS, mint_url: PUBLIC_MINT, mint_origin: PUBLIC_MINT, keyset_id: PUBLIC_KEYSET },
	},
]

const REFUSALS: ArenaParamsRefusal[] = []

const TEST_CONFIG = {
	appPublicKey: APP_PUBKEY,
	appRelay: 'wss://relay.example',
	handlerId: 'plebeian-market-handler',
	appSettings: {
		ownerPk: OWNER_PUBKEY,
		siteUrl: 'https://market.example',
		trustedMints: [],
		arenaParamsVersion: null,
	},
}

/** The signed settings events `submitAppSettings` received, in order. */
const submitted: Array<{ content: string }> = []

// ---------------------------------------------------------------------------
// Module boundaries — the reads and writes, stubbed; the REAL page runs
// ---------------------------------------------------------------------------

// Every import below is dynamic on purpose: `mock.module` must run before the
// module graph is built, and a static import would be hoisted above it (the same
// reason `appSettingsQuery.render.test.tsx` cannot statically import its subject).

const realValidation = await import('@sdk/commerce/auctions/validation')
mock.module('@sdk/commerce/auctions/validation', () => ({
	...realValidation,
	// Only the public generation's mint serves its keyset; the loopback mint is
	// never even asked (no candidate is reachable from a public-origin page).
	fetchMintKeysets: async (mintUrl: string) => (mintUrl === PUBLIC_MINT ? [{ id: PUBLIC_KEYSET }] : []),
}))

const realNdkPublishContext = await import('@platform/web/ndkPublishContext')
mock.module('@platform/web/ndkPublishContext', () => ({
	...realNdkPublishContext,
	signNostrEvent: async (event: Record<string, unknown>) => ({ ...event, id: 'signed-id', sig: 'sig' }),
}))

const realNip89 = await import('@platform/web/nip89')
mock.module('@platform/web/nip89', () => ({
	...realNip89,
	createHandlerInfoEventData: (ownerPk: string, settings: unknown) => ({
		kind: 30078,
		pubkey: ownerPk,
		created_at: 0,
		tags: [],
		content: JSON.stringify(settings),
	}),
}))

const realAppSettingsSubmit = await import('@platform/web/app-settings/appSettingsSubmit')
mock.module('@platform/web/app-settings/appSettingsSubmit', () => ({
	...realAppSettingsSubmit,
	submitAppSettings: async (event: { content: string }) => {
		submitted.push(event)
	},
}))

const realReadContext = await import('@platform/web/readContext')
/** The signed-in owner, so the role guard lets the page render its controls. */
const authStore = new Store<{ user: { pubkey: string } | null }>({ user: { pubkey: OWNER_PUBKEY } })
mock.module('@platform/web/readContext', () => ({ ...realReadContext, authStore }))

// ---------------------------------------------------------------------------
// The page — read through the generated route tree, after the mocks
// ---------------------------------------------------------------------------

let ChainComponent: ComponentType
let act: (typeof ReactModule)['act']
let createRoot: (typeof ReactDomClientModule)['createRoot']

beforeAll(async () => {
	const { routeTree } = await import('../routeTree.gen')
	ChainComponent = createRouter({
		routeTree,
		// A MEMORY history: the browser history reaches `useLocation`, which dispatches an `Event`
		// from the runtime's realm against happy-dom's `window` and throws.
		history: createMemoryHistory({ initialEntries: ['/admin/chain'] }),
	}).routesById['/_admin-layout/admin/chain'].options.component as ComponentType
	;({ act } = await import('react'))
	;({ createRoot } = await import('react-dom/client'))
})

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let root: Root | null = null
let container: HTMLElement | null = null

/** A fresh cache per render: config, the owner's role, and the two generations. */
function makeClient(): QueryClient {
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	client.setQueryData(configKeys.all, TEST_CONFIG)
	client.setQueryData(configKeys.admins(APP_PUBKEY), { owner: OWNER_PUBKEY, admins: [OWNER_PUBKEY] })
	client.setQueryData(configKeys.editors(APP_PUBKEY), { editors: [] })
	client.setQueryData(['arena', 'params-generations'], { readings: READINGS, refusals: REFUSALS })
	return client
}

/** Let the (network-shaped) mint verdicts settle: a macrotask drains the resolver's microtasks. */
async function settleVerdicts(): Promise<void> {
	for (let attempt = 0; attempt < 10; attempt++) {
		const badges = [...(container?.querySelectorAll('[data-testid="generation-mint-verdict"]') ?? [])]
		if (badges.length > 0 && badges.every((badge) => badge.textContent !== 'checking…')) return
		await act(async () => {
			const { promise, resolve } = Promise.withResolvers<void>()
			setTimeout(resolve, 0)
			await promise
		})
	}
}

beforeEach(async () => {
	submitted.length = 0
	container = document.createElement('div')
	document.body.appendChild(container)
	const client = makeClient()
	await act(async () => {
		root = createRoot(container as HTMLElement)
		root.render(createElement(QueryClientProvider, { client }, createElement(ChainComponent)))
	})
})

afterEach(async () => {
	if (root) await act(async () => root?.unmount())
	root = null
	container?.remove()
	container = null
})

afterAll(() => {
	for (const key of installedGlobals) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
	// `mock.module` is process-wide under bun; restore it so the doubles this file
	// installs cannot leak into every other test file in a full run.
	mock.restore()
})

describe('the chain generation picker', () => {
	test('lists one row per generation, with the mint verdict for each', async () => {
		await settleVerdicts()

		const rows = container?.querySelectorAll('[data-testid="generation-row"]') ?? []
		expect(rows.length).toBe(2)

		// Newest anchor first, so the loopback generation (height 900) precedes the
		// public one (height 800) even though only the latter is fundable.
		const verdicts = [...(container?.querySelectorAll('[data-testid="generation-mint-verdict"]') ?? [])].map((badge) => badge.textContent)
		expect(verdicts).toEqual(['unreachable: chain.mint.no-reachable-origin', 'reachable: https://mint.playday.it'])

		// Both generations' committed terms are visible, with the advertised dial origin.
		expect(container?.textContent).toContain(LOOPBACK_MINT)
		expect(container?.textContent).toContain(PUBLIC_MINT)
		expect(container?.textContent).toContain(`dial ${PUBLIC_MINT}`)
	})

	test('pinning a generation publishes its params_version', async () => {
		const radio = [...(container?.querySelectorAll<HTMLInputElement>('input[name="generation"]') ?? [])].find(
			(input) => input.value === PUBLIC_VERSION,
		)
		expect(radio).toBeDefined()
		await act(async () => {
			radio?.click()
		})

		const save = [...(container?.querySelectorAll('button') ?? [])].find((button) => button.textContent === 'Save')
		expect(save).toBeDefined()
		await act(async () => {
			save?.click()
		})
		// The save awaits the signer and the publish before it records anything; one
		// more flush drains those microtasks.
		await act(async () => {})

		expect(submitted).toHaveLength(1)
		expect(JSON.parse(submitted[0].content)).toMatchObject({ arenaParamsVersion: PUBLIC_VERSION })
	})
})
