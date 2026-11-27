/**
 * `AuctionFormContent.republish.test.tsx` — the host wiring behind the acceptance
 * panel's Republish button.
 *
 * The panel owns no mutation (`ui/AGENTS.md`); `useAuctionRepublish` is the only
 * place the create's publish path is re-run from this screen. These tests drive
 * that hook through the real panel: a success hands the panel the **new** event's
 * facts (fresh `created_at` → new id), a failure is kept on screen so the seller
 * can read the relay's own words, and either way the panel stays usable.
 *
 * `useRepublishAuctionMutation` is doubled so no relay, signer or wallet runs;
 * everything else (the hook, the mapping, the panel) is the real thing. A DOM is
 * needed because the assertions are a click and the re-render it produces.
 *
 * Pubkeys/ids are deliberately non-hex so they cannot read as keys.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement, useState, type ReactNode } from 'react'
import type * as ReactModule from 'react'
import type * as ReactDomClientModule from 'react-dom/client'
import type { Root } from 'react-dom/client'
import type { ArenaCreatePublishResult } from '@sdk/commerce/auctions/arena'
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
		// A window property Bun already owns stays Bun's.
	}
}

afterAll(() => {
	for (const key of installedGlobals) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
	// `mock.module` is process-wide under bun; restore it so the doubles this file
	// installs cannot leak into every other test file in a full run.
	mock.restore()
})

// ---------------------------------------------------------------------------
// Doubles
// ---------------------------------------------------------------------------

const D = 'lot-1'
const SELLER = 'seller-alice'
const COORDINATE = `1440:${SELLER}:${D}`

function createOf(eventId: string): PublishedAuctionCreate {
	return { eventId, coordinate: COORDINATE, acceptedBy: ['wss://relay-a'], totalRelays: 1, d: D, seller: SELLER }
}

function resultOf(eventId: string): ArenaCreatePublishResult {
	return {
		eventId,
		rootId: eventId,
		d: D,
		coordinate: COORDINATE,
		content: {} as ArenaCreatePublishResult['content'],
		tags: [],
		outcome: 'accepted',
		acceptedBy: ['wss://relay-a'],
		rejected: [],
		totalRelays: 1,
	}
}

let republishImpl: (target: { seller: string; d: string }) => Promise<ArenaCreatePublishResult> = async () => {
	throw new Error('republishImpl not set')
}
const republishTargets: Array<{ seller: string; d: string }> = []

mock.module('@platform/web/auctions/auctionPublish', () => ({
	useRepublishAuctionMutation: () => ({
		mutateAsync: (target: { seller: string; d: string }) => {
			republishTargets.push(target)
			return republishImpl(target)
		},
		isPending: false,
		error: null,
	}),
	usePublishAuctionMutation: () => ({ mutateAsync: async () => undefined, isPending: false, error: null }),
	useArenaCreateRules: () => null,
}))

// The form's other graphs (media upload, the lot read) are not what this file
// tests; they are doubled so no query/provider/relay is touched.
mock.module('@platform/web/media/ImageUploader', () => ({ ImageUploader: () => null }))
mock.module('@platform/web/auctions/relay/ArenaAuctionLotHost', () => ({
	useArenaLotRead: () => ({ snapshot: null, status: 'settled', relayHealth: { answered: 0, total: 0 }, chainClock: null }),
}))
const noop = () => {}
mock.module('sonner', () => ({
	toast: Object.assign(noop, { success: noop, error: noop, info: noop, warning: noop, loading: noop, dismiss: noop }),
}))

// Imported after the DOM and the mocks (`mock.module` must run before the module
// graph is built, so the static import cannot be used here).
let CreateAcceptancePanel: (typeof import('./CreateAcceptancePanel'))['CreateAcceptancePanel']
let useAuctionRepublish: (typeof import('./AuctionFormContent'))['useAuctionRepublish']
let publishedCreateFromResult: (typeof import('./AuctionFormContent'))['publishedCreateFromResult']
let act: (typeof ReactModule)['act']
let createRoot: (typeof ReactDomClientModule)['createRoot']
beforeAll(async () => {
	;({ CreateAcceptancePanel } = await import('./CreateAcceptancePanel'))
	;({ useAuctionRepublish, publishedCreateFromResult } = await import('./AuctionFormContent'))
	;({ act } = await import('react'))
	;({ createRoot } = await import('react-dom/client'))
})

// ---------------------------------------------------------------------------
// Harness — the host's own wiring, rendered over the real panel
// ---------------------------------------------------------------------------

function Harness() {
	const [published, setPublished] = useState<PublishedAuctionCreate>(() => createOf('create-A'))
	const republish = useAuctionRepublish(published, setPublished)
	return createElement(
		'div',
		{ 'data-published-event': published.eventId },
		createElement(CreateAcceptancePanel, {
			create: published,
			onRepublish: republish.onRepublish,
			republishPending: republish.republishPending,
			onOpenListing: () => {},
			onBack: () => {},
		}),
	)
}

let root: Root | null = null
let container: HTMLElement | null = null

beforeEach(async () => {
	republishTargets.length = 0
	republishImpl = async () => {
		throw new Error('republishImpl not set')
	}
	container = document.createElement('div')
	document.body.appendChild(container)
	await act(async () => {
		root = createRoot(container as HTMLElement)
		root.render(createElement(Harness) as ReactNode)
	})
})

afterEach(async () => {
	if (root) await act(async () => root?.unmount())
	root = null
	container?.remove()
	container = null
})

const publishedEvent = (): string | undefined =>
	container?.querySelector('[data-published-event]')?.getAttribute('data-published-event') ?? undefined
const republishButton = (): HTMLButtonElement | null =>
	container?.querySelector<HTMLButtonElement>('[data-testid="arena-create-republish"]') ?? null

// ---------------------------------------------------------------------------

test('publishedCreateFromResult addresses the result to the seller and carries the new event id', () => {
	const mapped = publishedCreateFromResult(resultOf('create-B'), SELLER)
	expect(mapped).toEqual({
		eventId: 'create-B',
		coordinate: COORDINATE,
		acceptedBy: ['wss://relay-a'],
		totalRelays: 1,
		d: D,
		seller: SELLER,
	})
})

test('a successful republish hands the panel the new event id and stays on the reading step', async () => {
	republishImpl = async () => resultOf('create-B')
	await act(async () => {
		republishButton()?.click()
	})

	// It replayed the create's own address…
	expect(republishTargets).toEqual([{ seller: SELLER, d: D }])
	// …and the panel now watches the republished event, still unconfirmed.
	expect(publishedEvent()).toBe('create-B')
	expect(container?.querySelector('[data-slot="arena-create-acceptance"]')?.getAttribute('data-phase')).toBe('published')
	expect(container?.querySelector('[data-testid="arena-create-still-reading"]')).not.toBeNull()
})

test('a failed republish changes nothing and leaves the panel usable', async () => {
	republishImpl = async () => {
		throw new Error('No relay accepted the auction republish (kind 1440, id create-A): wss://relay-a (blocked: no chain mint)')
	}
	await act(async () => {
		republishButton()?.click()
	})

	// The mutation's own `onError` surfaces the failure (it toasts, like
	// `usePublishAuctionMutation`); this hook swallows the rejection so nothing is
	// misread as a new create. The panel still watches the first create…
	expect(publishedEvent()).toBe('create-A')
	expect(container?.querySelector('[data-slot="arena-create-acceptance"]')?.getAttribute('data-phase')).toBe('published')
	// …and Republish is offered again.
	expect(republishButton()?.disabled).toBe(false)
})
