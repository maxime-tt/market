/**
 * platform/web/layout/NavPanelHost.test.tsx — the role gate does not change the hook count.
 *
 * The panel waits for its experience's role read before drawing anything. That gate is an early
 * `return null`, so every hook it needs on the ready path must already have run: when the seller
 * read resolves from "loading" to "seller", React must see the same hook order it saw on the
 * loading render. This file mounts the real host in a real DOM, holds the seller read in flight,
 * then lets it answer — the transition that used to throw React's "Rendered more hooks than during
 * the previous render" (#310) and take the app to its error boundary.
 *
 * The reads are stubbed at the module boundary (as `AppBar.test.tsx` does); the router, the
 * notification store, the appearance store and the presentational `SidebarNav` are real.
 *
 * Setup runs in `beforeAll`, not at module load: a test file that registers module mocks while the
 * runner is still loading the other files in the directory would change what those files import.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, Component, createElement, useState } from 'react'
import type { ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import * as appSettingsQueryModule from '@platform/web/app-settings/appSettingsQuery'
import * as navBreakpointModule from '@platform/web/layout/navBreakpoint'
import * as sellerQueryModule from '@platform/web/seller/sellerQuery'
import type { NavPanelHostProps } from './NavPanelHost'

// ---------------------------------------------------------------------------
// The reads the host consumes, stubbed at the module boundary
// ---------------------------------------------------------------------------

const configData = { appPublicKey: 'a'.repeat(64), appSettings: { showNostrLink: false } }

/** The seller read's state; the test flips it from in-flight to "yes". */
let sellerLoading = true
let amISeller = false

/** The admin read is closed for this seller's gate. */
let amIAdmin = false

// ---------------------------------------------------------------------------
// A DOM for this file — installed in `beforeAll`, before `react-dom` is imported
// ---------------------------------------------------------------------------

/** The slice of happy-dom's `Window` this file uses. */
interface HappyWindow {
	Event: typeof globalThis.Event
	CustomEvent: typeof globalThis.CustomEvent
	MouseEvent: typeof globalThis.MouseEvent
	PointerEvent: typeof globalThis.PointerEvent
	KeyboardEvent: typeof globalThis.KeyboardEvent
}

const HAPPY_DOM_EVENTS = [
	'Event',
	'CustomEvent',
	'MouseEvent',
	'PointerEvent',
	'KeyboardEvent',
	'FocusEvent',
	'InputEvent',
	'UIEvent',
	'AnimationEvent',
	'TransitionEvent',
	'SubmitEvent',
	'WheelEvent',
	'ClipboardEvent',
	'CompositionEvent',
	'DragEvent',
	'TouchEvent',
	'MessageEvent',
	'ErrorEvent',
	'ProgressEvent',
	'HashChangeEvent',
	'PopStateEvent',
	'PageTransitionEvent',
	'StorageEvent',
]

const globals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []
const previousActEnvironment = globals.IS_REACT_ACT_ENVIRONMENT
let doc: Document

/**
 * happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. The
 * specifier is a variable on purpose: a literal import makes `tsc` type-check happy-dom's own
 * declarations, which add errors this repository's baseline does not carry (see
 * `AccountMenu.render.test.tsx`, whose setup this mirrors).
 */
const HAPPY_DOM = 'happy-dom'

/** Reuse a DOM another test file installed; otherwise install happy-dom's. */
async function installDom(): Promise<void> {
	if (globals.document) {
		doc = globals.document as Document
		return
	}

	const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }
	const win = new Window({ url: 'http://localhost/' })

	for (const key of [...Object.getOwnPropertyNames(win), ...HAPPY_DOM_EVENTS]) {
		if (key in globalThis && !HAPPY_DOM_EVENTS.includes(key)) continue
		try {
			Object.defineProperty(globalThis, key, {
				value: Reflect.get(win, key),
				configurable: true,
				writable: true,
			})
			installedGlobals.push(key)
		} catch {
			// A window property Bun already owns (timers, fetch, …) stays Bun's.
		}
	}

	doc = globals.document as Document
}

/** Catches the hook-order error so the test can see it instead of the app's error boundary. */
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
	state = { failed: false }

	static getDerivedStateFromError(): { failed: boolean } {
		return { failed: true }
	}

	render() {
		return this.state.failed ? createElement('div', { 'data-testid': 'render-error' }, 'render failed') : this.props.children
	}
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const SELLER_PATHS = [
	'/',
	'/dashboard/home/sales',
	'/dashboard/home/messages',
	'/dashboard/home/notifications',
	'/dashboard/home/circular-economy',
	'/dashboard/catalog/products',
	'/dashboard/catalog/auctions',
	'/dashboard/catalog/collections',
	'/dashboard/catalog/shipping-options',
	'/dashboard/catalog/storefront',
	'/dashboard/catalog/migration-tool',
	'/dashboard/account/profile',
	'/dashboard/account/receiving-payments',
	'/dashboard/account/vanity-url',
	'/dashboard/account/nostr-address',
	'/dashboard/account/invites',
	'/dashboard/account/causes',
	'/dashboard/profile',
	'/dashboard/other/about',
	'/dashboard/other/preferences',
]

let NavPanelHost: (props: NavPanelHostProps) => ReactNode
let createRoot: (container: Element | DocumentFragment) => Root
let container: HTMLDivElement
let root: Root
let forceRender: () => void = () => {}

beforeAll(async () => {
	await installDom()
	globals.IS_REACT_ACT_ENVIRONMENT = true

	mock.module('@platform/web/config/publicConfigQuery', () => ({ useConfigQuery: () => ({ data: configData }) }))
	mock.module('@platform/web/routes-authoring/routeTableQuery', () => ({ useRouteTable: () => ({ data: { bindings: [] } }) }))
	mock.module('@platform/web/app-settings/appSettingsQuery', () => ({
		...appSettingsQueryModule,
		useAmIAdmin: () => ({ amIAdmin, amIOwner: false, isLoading: false, adminSettings: undefined, currentUserPubkey: '' }),
	}))
	mock.module('@platform/web/seller/sellerQuery', () => ({
		...sellerQueryModule,
		useAmISeller: () => ({ amISeller, isLoading: sellerLoading }),
	}))
	mock.module('@platform/web/layout/navBreakpoint', () => ({ ...navBreakpointModule, useIsNavWide: () => false }))

	// Dynamic on purpose: the mocks and the DOM must be in place before these modules resolve.
	;({ NavPanelHost } = await import('./NavPanelHost'))
	;({ createRoot } = await import('react-dom/client'))
})

afterAll(() => {
	mock.restore()
	for (const key of installedGlobals) {
		try {
			delete globals[key]
		} catch {
			// A property Bun defined non-configurably stays; the file is over either way.
		}
	}
	if (previousActEnvironment === undefined) delete globals.IS_REACT_ACT_ENVIRONMENT
	else globals.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
})

/** Mount the host as a seller route, with the seller read in flight. */
async function mount(): Promise<void> {
	const RouteComponent = () => {
		const [, setTick] = useState(0)
		forceRender = () => setTick((tick) => tick + 1)
		return createElement(ErrorBoundary, null, createElement(NavPanelHost, { experience: 'seller' }))
	}

	const rootRoute = createRootRoute({ component: RouteComponent })
	rootRoute.addChildren(SELLER_PATHS.map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null })))
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ['/dashboard/home/sales'] }) })
	await router.load()

	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
	container = doc.createElement('div')
	doc.body.appendChild(container)
	root = createRoot(container)
	await act(async () => {
		root.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })))
	})
}

beforeEach(() => {
	sellerLoading = true
	amISeller = false
	amIAdmin = false
})

afterEach(async () => {
	if (root) {
		await act(async () => {
			root.unmount()
		})
	}
	container?.remove()
})

describe('NavPanelHost role gate', () => {
	test('keeps its hook order when the seller read resolves', async () => {
		await mount()

		// The gate holds the panel back while the read is in flight.
		expect(container.querySelector('[data-slot="sidebar-nav"]')).toBeNull()
		expect(container.querySelector('[data-testid="render-error"]')).toBeNull()

		// The read answers. The next render must see the same hooks it saw while loading.
		sellerLoading = false
		amISeller = true
		await act(async () => {
			forceRender()
		})

		expect(container.querySelector('[data-testid="render-error"]')).toBeNull()
		expect(container.querySelector('[data-slot="sidebar-nav"]')).not.toBeNull()
		expect(container.textContent).toContain('Sales')
	})
})
