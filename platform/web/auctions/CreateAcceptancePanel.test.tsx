/**
 * `CreateAcceptancePanel.test.tsx` — the create form's acceptance panel.
 *
 * The panel is presentational plus one subscription: it renders the acceptance
 * stepper from the lot read, states the seller-facing "Unconfirmed / Not On
 * Chain" phrase for any create the chain has not accepted, and offers the
 * Republish action the host wires. It owns no mutation, so the double below is
 * only the lot read (`useArenaLotRead`); the republish itself is the host's
 * (`AuctionFormContent.republish.test.tsx`).
 *
 * A real DOM is needed because the assertions are clicks, a disabled control and
 * a re-render after a republish swaps in a **new** event id. `happy-dom` is
 * installed before `react-dom` is evaluated (the same pattern as
 * `AuctionWonModal.test.tsx`).
 *
 * Pubkeys/ids are deliberately non-hex so they cannot read as keys to the
 * pre-commit scanner.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement, type ReactNode } from 'react'
import type * as ReactModule from 'react'
import type * as ReactDomClientModule from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { ArenaAuctionSnapshot } from '@sdk/commerce/auctions/arena'
import type { PublishedAuctionCreate } from './CreateAcceptancePanel'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
}

const HAPPY_DOM = 'happy-dom'

const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }

const happyWindow = new Window({ url: 'http://localhost/' })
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

afterAll(() => {
	for (const key of installedGlobals) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
	// `mock.module` is process-wide under bun; restore it so the double this file
	// installs cannot leak into every other test file in a full run.
	mock.restore()
})

// ---------------------------------------------------------------------------
// The one double: the lot read
// ---------------------------------------------------------------------------

const D = 'lot-1'
const SELLER = 'seller-alice'
const COORDINATE = `1440:${SELLER}:${D}`

let snapshot: ArenaAuctionSnapshot | null = null
const readRefreshKeys: number[] = []

mock.module('@platform/web/auctions/relay/ArenaAuctionLotHost', () => ({
	useArenaLotRead: (args: { refreshKey: number }) => {
		readRefreshKeys.push(args.refreshKey)
		return { snapshot, status: 'settled', relayHealth: { answered: 0, total: 0 }, chainClock: null }
	},
}))

/** A create's published facts, as the publish path reported them. */
function createOf(eventId: string, over: Partial<{ acceptedBy: string[]; totalRelays: number }> = {}): PublishedAuctionCreate {
	return {
		eventId,
		coordinate: COORDINATE,
		acceptedBy: over.acceptedBy ?? ['wss://relay-a'],
		totalRelays: over.totalRelays ?? 1,
		d: D,
		seller: SELLER,
	}
}

/** A projected lot view carrying only what `nextCreateAcceptanceState` reads. */
function viewOf(over: { createAdmit?: unknown; createRefusal?: unknown } = {}) {
	return {
		d: D,
		seller: SELLER,
		coordinate: COORDINATE,
		createAdmit: over.createAdmit ?? null,
		createRefusal: over.createRefusal ?? null,
	}
}

const snapshotOf = (views: unknown[]): ArenaAuctionSnapshot => ({ auctions: views }) as unknown as ArenaAuctionSnapshot

const ACCEPTED_VIEW = viewOf({ createAdmit: { acceptedHeight: 4_210 } })

// Imported after the DOM and the mock (`mock.module` must run before the module
// graph is built, so the static import cannot be used here).
let CreateAcceptancePanel: (typeof import('./CreateAcceptancePanel'))['CreateAcceptancePanel']
let act: (typeof ReactModule)['act']
let createRoot: (typeof ReactDomClientModule)['createRoot']
beforeAll(async () => {
	;({ CreateAcceptancePanel } = await import('./CreateAcceptancePanel'))
	;({ act } = await import('react'))
	;({ createRoot } = await import('react-dom/client'))
})

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let root: Root | null = null
let container: HTMLElement | null = null

interface PanelOverrides {
	create?: PublishedAuctionCreate
	onOpenListing?: () => void
	onBack?: () => void
	onRepublish?: () => void
	republishPending?: boolean
}

let onRepublishCalls = 0

function renderPanel(overrides: PanelOverrides = {}): void {
	const props = {
		create: overrides.create ?? createOf('create-A'),
		onOpenListing: overrides.onOpenListing ?? (() => {}),
		onBack: overrides.onBack ?? (() => {}),
		onRepublish:
			overrides.onRepublish ??
			(() => {
				onRepublishCalls += 1
			}),
		republishPending: overrides.republishPending ?? false,
	}
	root?.render(createElement(CreateAcceptancePanel, props) as ReactNode)
}

const rerenderPanel = async (overrides: PanelOverrides = {}): Promise<void> => {
	await act(async () => renderPanel(overrides))
}

const byTestId = (testId: string): HTMLElement | null => container?.querySelector(`[data-testid="${testId}"]`) ?? null
const republishButton = (): HTMLButtonElement | null =>
	container?.querySelector<HTMLButtonElement>('[data-testid="arena-create-republish"]') ?? null
const phase = (): string | null => container?.querySelector('[data-slot="arena-create-acceptance"]')?.getAttribute('data-phase') ?? null

beforeEach(async () => {
	snapshot = null
	readRefreshKeys.length = 0
	onRepublishCalls = 0
	container = document.createElement('div')
	document.body.appendChild(container)
	await act(async () => {
		root = createRoot(container as HTMLElement)
		renderPanel()
	})
})

afterEach(async () => {
	if (root) await act(async () => root?.unmount())
	root = null
	container?.remove()
	container = null
})

// ---------------------------------------------------------------------------

describe('CreateAcceptancePanel — Republish is offered while the chain has not accepted', () => {
	test('a still-reading create shows Republish, the unconfirmed phrase and the still-reading note', async () => {
		snapshot = null
		await rerenderPanel({ create: createOf('create-A', { acceptedBy: ['wss://relay-a'], totalRelays: 3 }) })

		expect(phase()).toBe('published')
		expect(republishButton()).not.toBeNull()
		expect(byTestId('arena-create-unconfirmed')).not.toBeNull()
		expect(container?.textContent).toContain('Unconfirmed / Not On Chain')
		expect(byTestId('arena-create-still-reading')).not.toBeNull()
		// No "open the listing" before the chain accepted.
		expect(byTestId('arena-create-open-listing')).toBeNull()
	})

	test('an accepted create hides Republish and the phrase, and offers the listing', async () => {
		snapshot = snapshotOf([ACCEPTED_VIEW])
		await rerenderPanel({ create: createOf('create-A') })

		expect(phase()).toBe('accepted')
		expect(republishButton()).toBeNull()
		expect(byTestId('arena-create-unconfirmed')).toBeNull()
		expect(byTestId('arena-create-open-listing')).not.toBeNull()
	})

	test('a refused create still offers Republish and keeps it unmistakably not on chain', async () => {
		snapshot = snapshotOf([viewOf({ createRefusal: { createEventId: 'create-A', reason: 'title required' } })])
		await rerenderPanel({ create: createOf('create-A') })

		expect(phase()).toBe('refused')
		expect(republishButton()).not.toBeNull()
		expect(container?.textContent).toContain('Unconfirmed / Not On Chain')
	})

	test('while republishing, Republish is disabled and shows a spinner', async () => {
		await rerenderPanel({ republishPending: true })

		const button = republishButton()
		expect(button?.disabled).toBe(true)
		expect(button?.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toBe('Republish in progress')
	})

	test('clicking Republish hands up to the host', async () => {
		await act(async () => republishButton()?.click())
		expect(onRepublishCalls).toBe(1)
	})
})

describe('CreateAcceptancePanel — a republished create is read from scratch', () => {
	test('a new event id clears the previous conclusion and returns to still-reading', async () => {
		// The read still carries the *old* create's refusal, keyed on `create-A`.
		snapshot = snapshotOf([viewOf({ createRefusal: { createEventId: 'create-A', reason: 'title required' } })])
		await rerenderPanel({ create: createOf('create-A') })
		expect(phase()).toBe('refused')

		// The host republished: same lot address, a new event id (`create-B`). The
		// refusal that named `create-A` is not this create's, so the panel reads on.
		await rerenderPanel({ create: createOf('create-B') })

		expect(phase()).toBe('published')
		expect(byTestId('arena-create-still-reading')).not.toBeNull()
		expect(republishButton()).not.toBeNull()
		// The read is still being driven — the resize/re-render below must call it.
		const before = readRefreshKeys.length
		await rerenderPanel({ create: createOf('create-B', { acceptedBy: [] }) })
		expect(readRefreshKeys.length).toBeGreaterThan(before)
	})
})
