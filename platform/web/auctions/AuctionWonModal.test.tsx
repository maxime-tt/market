/**
 * `AuctionWonModal.test.tsx` — the global "you won" surface.
 *
 * The modal renders the active `auction-won` notification wherever the user is.
 * This file proves the repoint's two promises: the CTA opens the **shipping
 * form** (`AuctionClaimDialog`) in place, never the lot page; and dismissal
 * records the win in the prompt state and removes exactly that notification —
 * never the queue head, which may be an unrelated notification.
 *
 * A real DOM is needed because the assertion is a click. `happy-dom` is
 * installed before `react-dom` is evaluated (the same pattern as
 * `BrowseIndexHost.click.test.tsx`); the claim form, confetti and the lot read
 * are stubbed, so no relay or Cashu work runs.
 *
 * Pubkeys are short and non-hex on purpose: a 64-hex literal in a test file is
 * indistinguishable from a key to the pre-commit scanner.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { createElement, type ReactNode } from 'react'
import type * as ReactModule from 'react'
import type * as ReactDomClientModule from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { Store } from '@tanstack/react-store'
import type { AuctionWonPayload } from '@sdk/commerce/auctions/arena'
import type * as AuctionWonModalModule from './AuctionWonModal'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
	location: { pathname: string; href: string }
}

/** happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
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
	// `mock.module` is process-wide under bun; restore it so the DOM doubles this
	// file installs cannot leak into every other test file in a full run.
	mock.restore()
})

// ---------------------------------------------------------------------------
// Module boundaries
// ---------------------------------------------------------------------------

const BIDDER = 'bidder-me'

const win: AuctionWonPayload = {
	bidderPubkey: BIDDER,
	auctionRootEventId: 'root-1',
	bidEventId: 'bid-1',
	verdictEventId: 'verdict-1',
	bidAmount: 5_000,
	lotD: 'lot-1',
	lotSeller: 'seller-one',
}

const authStore = new Store({ isAuthenticated: true, user: { pubkey: BIDDER } })

let activeWin: AuctionWonPayload | null = win
let currentPath = '/auctions/lot-1'
const navigateCalls: unknown[] = []

mock.module('@platform/web/auth/authStore', () => ({ authStore }))

const queueRemovals: Array<(notification: { type?: string; payload?: unknown }) => boolean> = []
let dismissActiveCalls = 0

mock.module('@platform/web/notifications', () => ({
	useAppNotifications: () => ({ active: activeWin ? [{ type: 'auction-won', payload: activeWin }] : [] }),
	auctionWonPayloadOf: (notification: { type?: string; payload?: unknown } | undefined) =>
		notification && notification.type === 'auction-won' ? (notification.payload as AuctionWonPayload) : null,
	appNotifications: {
		queue: {
			remove: (predicate: (notification: { type?: string; payload?: unknown }) => boolean) => {
				queueRemovals.push(predicate)
			},
			dismissActive: () => {
				dismissActiveCalls += 1
			},
		},
	},
}))

const dismissedWins: AuctionWonPayload[] = []
const claimedWins: AuctionWonPayload[] = []

mock.module('@platform/web/auctions/auctionWinPromptState', () => ({
	markAuctionWinDismissed: (won: AuctionWonPayload) => {
		dismissedWins.push(won)
	},
	markAuctionWinClaimed: (won: AuctionWonPayload) => {
		claimedWins.push(won)
	},
}))

interface ClaimStubProps {
	open: boolean
	auctionEventId: string
	auctionCoordinates: string
	verdictEventId: string
	sellerPubkey: string
	finalAmount: number
	onOpenChange: (open: boolean) => void
	onSubmitted?: () => void
}

let lastClaimProps: ClaimStubProps | null = null

mock.module('@platform/web/auctions/AuctionClaimDialog', () => ({
	AuctionClaimDialog: (props: ClaimStubProps) => {
		lastClaimProps = props
		return createElement(
			'div',
			{ 'data-testid': 'claim-form-stub' },
			createElement('span', null, 'CLAIM-FORM-STUB'),
			createElement('button', { type: 'button', onClick: () => props.onSubmitted?.() }, 'stub-submit'),
			createElement('button', { type: 'button', onClick: () => props.onOpenChange(false) }, 'stub-cancel'),
		)
	},
}))

mock.module('@platform/web/auctions/relay/ArenaAuctionLotHost', () => ({
	useArenaLotRead: () => ({ snapshot: null, status: 'loading', relayHealth: { answered: 0, total: 0 }, chainClock: null }),
}))

mock.module('@platform/web/profiles/userCardHosts', () => ({
	UserCardHost: (props: { pubkey?: string }) => createElement('span', { 'data-testid': 'user-card-stub' }, props.pubkey ?? ''),
}))

mock.module('@ui/shared/confetti-burst', () => ({
	ConfettiBurst: () => null,
}))

mock.module('@ui/shared/media', () => ({
	Media: () => null,
}))

mock.module('@ui/primitives/dialog', () => ({
	Dialog: (props: { children?: ReactNode }) => createElement('div', null, props.children),
	DialogContent: (props: { children?: ReactNode }) => createElement('div', null, props.children),
	DialogTitle: (props: { children?: ReactNode }) => createElement('h2', null, props.children),
	DialogDescription: (props: { children?: ReactNode }) => createElement('p', null, props.children),
}))

mock.module('@tanstack/react-router', () => ({
	useLocation: () => ({ pathname: currentPath }),
	useNavigate: () => (options: unknown) => {
		navigateCalls.push(options)
	},
}))

// Imported after the DOM and the mocks (`mock.module` must run before the
// module graph is built, so the static import cannot be used here).
let AuctionWonModal: (typeof AuctionWonModalModule)['AuctionWonModal']
let act: (typeof ReactModule)['act']
let createRoot: (typeof ReactDomClientModule)['createRoot']
beforeAll(async () => {
	;({ AuctionWonModal } = await import('./AuctionWonModal'))
	;({ act } = await import('react'))
	;({ createRoot } = await import('react-dom/client'))
})

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let root: Root | null = null
let container: HTMLElement | null = null

beforeEach(async () => {
	activeWin = win
	currentPath = '/auctions/lot-1'
	lastClaimProps = null
	queueRemovals.length = 0
	dismissActiveCalls = 0
	navigateCalls.length = 0
	dismissedWins.length = 0
	claimedWins.length = 0
	container = document.createElement('div')
	document.body.appendChild(container)
	await act(async () => {
		root = createRoot(container as HTMLElement)
		root.render(createElement(AuctionWonModal) as ReactNode)
	})
})

afterEach(async () => {
	if (root) await act(async () => root?.unmount())
	root = null
	container?.remove()
	container = null
})

function buttonByText(text: string): HTMLButtonElement {
	const buttons = [...(container?.querySelectorAll('button') ?? [])]
	const match = buttons.find((button) => button.textContent?.includes(text))
	if (!match) throw new Error(`no button with text ${text}`)
	return match
}

function buttonByLabel(label: string): HTMLButtonElement {
	const match = container?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
	if (!match) throw new Error(`no button labelled ${label}`)
	return match
}

describe('AuctionWonModal — the win’s CTA is the shipping form', () => {
	test('shows the win with a shipping-form CTA, never a lot/claim navigation', () => {
		expect(container?.textContent).toContain('You won this auction')
		expect(container?.textContent).toContain('5,000 sats')
		expect(buttonByText('Fill out shipping form').disabled).toBe(false)
		// The retired CTA and the settlement seat are gone.
		expect(container?.textContent).not.toContain('View lot')
		expect(container?.textContent).not.toContain('Settle')
		expect(navigateCalls).toEqual([])
	})

	test('clicking the CTA opens the claim form with the win’s claim facts, not the lot page', async () => {
		await act(async () => buttonByText('Fill out shipping form').click())

		expect(container?.textContent).toContain('CLAIM-FORM-STUB')
		expect(lastClaimProps).toMatchObject({
			open: true,
			auctionEventId: win.auctionRootEventId,
			auctionCoordinates: `1440:${win.lotSeller}:${win.lotD}`,
			verdictEventId: win.verdictEventId,
			sellerPubkey: win.lotSeller,
			finalAmount: win.bidAmount,
		})
		expect(navigateCalls).toEqual([])
	})

	test('cancel returns to the celebration dialog without dismissing the win', async () => {
		await act(async () => buttonByText('Fill out shipping form').click())
		await act(async () => buttonByText('stub-cancel').click())

		expect(container?.textContent).toContain('You won this auction')
		expect(container?.textContent).not.toContain('CLAIM-FORM-STUB')
		expect(dismissedWins).toEqual([])
		expect(queueRemovals).toEqual([])
	})

	test('a successful claim marks the win claimed and removes exactly that notification', async () => {
		await act(async () => buttonByText('Fill out shipping form').click())
		await act(async () => buttonByText('stub-submit').click())

		expect(claimedWins).toEqual([win])
		expect(queueRemovals).toHaveLength(1)
		expect(queueRemovals[0]({ type: 'auction-won', payload: win })).toBe(true)
		expect(queueRemovals[0]({ type: 'auction-won', payload: { ...win, bidderPubkey: 'someone-else' } })).toBe(false)
		expect(dismissActiveCalls).toBe(0)
	})

	test('the CTA is disabled, with an explanation, until the amount and verdict are read', () => {
		activeWin = { ...win, bidAmount: null }
		void act(() => root?.render(createElement(AuctionWonModal) as ReactNode))

		expect(buttonByText('Fill out shipping form').disabled).toBe(true)
		expect(container?.textContent).toContain('have not been read yet')
	})

	test('dismissal records the dismissal first and removes only the win notification', async () => {
		await act(async () => buttonByLabel('Dismiss auction win').click())

		expect(dismissedWins).toEqual([win])
		expect(queueRemovals).toHaveLength(1)
		expect(queueRemovals[0]({ type: 'order', payload: { orderId: 'another' } })).toBe(false)
		expect(dismissActiveCalls).toBe(0)
	})

	test('renders nothing for a win owned by another bidder', async () => {
		activeWin = { ...win, bidderPubkey: 'someone-else' }
		await act(async () => root?.render(createElement(AuctionWonModal) as ReactNode))

		expect(container?.innerHTML).toBe('')
	})
})
