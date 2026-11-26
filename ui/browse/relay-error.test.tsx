/**
 * ui/browse/relay-error.test.tsx — Unit tests for RelayIndicator and DeadSearchError.
 *
 * Uses bun:test + renderToStaticMarkup (react-dom/server), matching the
 * existing test pattern in ui/products/product-search-results.test.tsx.
 */

import { afterAll, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { RelayIndicator, DeadSearchError, type RelayDetail } from './relay-error'

// ---------------------------------------------------------------------------
// RelayIndicator
// ---------------------------------------------------------------------------

describe('RelayIndicator', () => {
	test('renders minimal indicator with responded count', () => {
		const markup = renderToStaticMarkup(
			createElement(RelayIndicator, {
				responded: 3,
				totalProducts: 42,
			}),
		)
		expect(markup).toContain('widget-relay-indicator')
		expect(markup).toContain('3 relays responded')
		expect(markup).toContain('42')
	})

	test('renders expand chip when not all relays responded', () => {
		const relays: RelayDetail[] = [
			{ relay: 'wss://r1.example', state: 'answered' },
			{ relay: 'wss://r2.example', state: 'failed' },
		]
		const markup = renderToStaticMarkup(
			createElement(RelayIndicator, {
				responded: 1,
				totalProducts: 42,
				relays,
			}),
		)
		expect(markup).toContain('widget-relay-indicator-chip')
	})

	test('renders summary counts from relays array', () => {
		const relays: RelayDetail[] = [
			{ relay: 'wss://r1.example', state: 'answered' },
			{ relay: 'wss://r2.example', state: 'failed' },
			{ relay: 'wss://r3.example', state: 'failed' },
		]
		const markup = renderToStaticMarkup(
			createElement(RelayIndicator, {
				responded: 1,
				totalProducts: 10,
				relays,
			}),
		)
		expect(markup).toContain('widget-relay-indicator')
		expect(markup).toContain('1 relay responded')
	})

	test('renders with custom className', () => {
		const markup = renderToStaticMarkup(
			createElement(RelayIndicator, {
				responded: 2,
				totalProducts: 20,
				className: 'custom-indicator-class',
			}),
		)
		expect(markup).toContain('custom-indicator-class')
	})

	test('is present even when every relay answered — a verdict does not vanish', () => {
		const relays: RelayDetail[] = [{ relay: 'wss://r1.example', state: 'answered' }]
		const markup = renderToStaticMarkup(createElement(RelayIndicator, { responded: 1, totalProducts: 7, relays }))

		expect(markup).toContain('widget-relay-indicator')
		expect(markup).toContain('1 relay responded with')
		expect(markup).toContain('data-state="settled"')
	})

	test('while loading it states the search as fetching — never a zero verdict', () => {
		const markup = renderToStaticMarkup(createElement(RelayIndicator, { responded: 0, totalProducts: 0, loading: true }))

		expect(markup).toContain('data-state="fetching"')
		expect(markup).toContain('Searching relays')
		expect(markup).not.toContain('0 relays responded')
		expect(markup).not.toContain('0 products')
	})

	test('while loading with partial answers it states the counts it has', () => {
		const relays: RelayDetail[] = [
			{ relay: 'wss://r1.example', state: 'answered' },
			{ relay: 'wss://r2.example', state: 'failed' },
			{ relay: 'wss://r3.example', state: 'failed' },
		]
		const markup = renderToStaticMarkup(createElement(RelayIndicator, { responded: 1, totalProducts: 6, relays, loading: true }))

		expect(markup).toContain('1 of 3 relays responded')
		expect(markup).toContain('6')
		expect(markup).toContain('so far')
		expect(markup).toContain('data-state="fetching"')
	})

	test('while products are still streaming it states the counts so far, never a verdict', () => {
		const relays: RelayDetail[] = [
			{ relay: 'wss://r1.example', state: 'answered' },
			{ relay: 'wss://r2.example', state: 'answered' },
			{ relay: 'wss://r3.example', state: 'failed' },
		]
		const markup = renderToStaticMarkup(createElement(RelayIndicator, { responded: 2, totalProducts: 12, relays, loading: true }))

		expect(markup).toContain('data-state="fetching"')
		expect(markup).toContain('2 of 3 relays responded')
		expect(markup).toContain('12')
		expect(markup).toContain('so far')
		// The verdict sentence is unreachable while the read is running.
		expect(markup).not.toContain('responded with')
	})

	test('an incomplete read states the interruption, never the verdict sentence', () => {
		const relays: RelayDetail[] = [
			{ relay: 'wss://r1.example', state: 'answered' },
			{ relay: 'wss://r2.example', state: 'failed' },
		]
		const markup = renderToStaticMarkup(
			createElement(RelayIndicator, { responded: 1, totalProducts: 31, relays, incomplete: true }),
		)

		expect(markup).toContain('data-state="incomplete"')
		expect(markup).toContain('Search incomplete')
		expect(markup).toContain('31')
		// "N relays responded with M products" is a verdict, and this read has none.
		expect(markup).not.toContain('responded with')
	})

	test('an incomplete read that received nothing does not print a zero verdict either', () => {
		const markup = renderToStaticMarkup(createElement(RelayIndicator, { responded: 0, totalProducts: 0, incomplete: true }))

		expect(markup).toContain('Search incomplete')
		expect(markup).not.toContain('0 relays responded')
		expect(markup).not.toContain('responded with')
	})

	test('states missing relay detail rather than a zero count', () => {
		const markup = renderToStaticMarkup(createElement(RelayIndicator, { responded: 0, totalProducts: 0 }))

		expect(markup).toContain('Relay detail unavailable')
		expect(markup).not.toContain('0 relays responded')
	})

	test('the Details chip is ALWAYS visible — even when every relay answered', () => {
		const answered = renderToStaticMarkup(
			createElement(RelayIndicator, {
				responded: 1,
				totalProducts: 7,
				relays: [{ relay: 'wss://r1.example', state: 'answered' }],
			}),
		)
		expect(answered).toContain('widget-relay-indicator-chip')
		expect(answered).toContain('>Details<')
		// Nothing went unanswered, so the chip carries no count at all.
		expect(answered).not.toContain('relay-chip-count')
		expect(answered).not.toContain('failed')
		expect(answered).not.toContain('not asked')
	})

	test('the chip states the failed and not-asked counts apart, never one wrong word', () => {
		const markup = renderToStaticMarkup(
			createElement(RelayIndicator, {
				responded: 1,
				totalProducts: 7,
				relays: [
					{ relay: 'wss://r1.example', state: 'answered' },
					{ relay: 'wss://r2.example', state: 'failed', reason: 'no EOSE before the deadline' },
					{ relay: 'wss://r3.example', state: 'skipped', reason: 'over the relay budget' },
					{ relay: 'wss://r4.example', state: 'skipped', reason: 'unhealthy relay' },
				],
			}),
		)
		// The label is always `Details`; the two counts ride beside it, each in
		// its own word — a budget skip is NOT a failure.
		expect(markup).toContain('>Details<')
		expect(markup).toContain('· 1 failed')
		expect(markup).toContain('· 2 not asked')
		expect(markup).not.toContain('unreachable')
	})

	test('the indicator root sits ABOVE the results grid, so the popover cannot hide under a card', () => {
		const markup = renderToStaticMarkup(createElement(RelayIndicator, { responded: 1, totalProducts: 7 }))

		// A card's own overlay and tools are `z-10` (`ui/browse/product-card.tsx`)
		// and the grid comes later in the DOM; an equal z-index painted the popover
		// UNDER the cards (measured live). The indicator's context is higher.
		const at = markup.indexOf('data-slot="relay-indicator"')
		const rootTag = markup.slice(markup.lastIndexOf('<', at), markup.indexOf('>', at) + 1)
		expect(rootTag).toContain('z-30')
		expect(rootTag).not.toContain('z-10')
	})

	test('while the read runs the chip counts what has not answered, as pending', () => {
		const markup = renderToStaticMarkup(
			createElement(RelayIndicator, {
				responded: 1,
				totalProducts: 4,
				loading: true,
				relays: [
					{ relay: 'wss://r1.example', state: 'answered' },
					{ relay: 'wss://r2.example', state: 'failed' },
				],
			}),
		)
		expect(markup).toContain('>Details<')
		expect(markup).toContain('· 1 pending')
		expect(markup).not.toContain('not asked')
	})
})

// ---------------------------------------------------------------------------
// DeadSearchError
// ---------------------------------------------------------------------------

describe('DeadSearchError', () => {
	test('renders error panel with default message', () => {
		const markup = renderToStaticMarkup(
			createElement(DeadSearchError, {
				totalRelays: 3,
				pendingCount: 1,
			}),
		)
		expect(markup).toContain('widget-dead-search-error')
		expect(markup).toContain('All relays failed')
	})

	test('renders error panel with custom message', () => {
		const markup = renderToStaticMarkup(
			createElement(DeadSearchError, {
				totalRelays: 2,
				pendingCount: 2,
				message: 'Custom error message',
			}),
		)
		expect(markup).toContain('widget-dead-search-error')
		expect(markup).toContain('Custom error message')
	})

	test('renders retry button when onRetry provided', () => {
		const markup = renderToStaticMarkup(
			createElement(DeadSearchError, {
				totalRelays: 3,
				pendingCount: 3,
				onRetry: () => {},
			}),
		)
		expect(markup).toContain('widget-dead-search-error-retry')
	})

	test('renders with custom className', () => {
		const markup = renderToStaticMarkup(
			createElement(DeadSearchError, {
				totalRelays: 1,
				pendingCount: 1,
				className: 'custom-error-class',
			}),
		)
		expect(markup).toContain('custom-error-class')
	})
})

// ---------------------------------------------------------------------------
// The Details popover — a real DOM, because it is a click away
// ---------------------------------------------------------------------------

/**
 * The popover is only rendered once expanded, and a server render has no
 * events. This section installs happy-dom and a React root before `react-dom` is
 * evaluated (the pattern `scope-row.test.tsx` uses) and drives the chip, Escape
 * and an outside press.
 */
interface RelayHappyWindow {
	document: Document
	KeyboardEvent: new (type: string, init?: KeyboardEventInit) => Event
	MouseEvent: new (type: string, init?: MouseEventInit) => Event
}

/** happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const RELAY_HAPPY_DOM = 'happy-dom'

const { Window: RelayWindow } = (await import(RELAY_HAPPY_DOM)) as {
	Window: new (options: { url: string }) => RelayHappyWindow
}

const relayWindow = new RelayWindow({ url: 'http://localhost/' })
const relayGlobals = globalThis as Record<string, unknown>
const relayInstalledGlobals: string[] = []

relayGlobals.IS_REACT_ACT_ENVIRONMENT = true

for (const key of Object.getOwnPropertyNames(relayWindow)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, { value: Reflect.get(relayWindow, key), configurable: true, writable: true })
		relayInstalledGlobals.push(key)
	} catch {
		// A window property Bun already owns stays Bun's.
	}
}

const relayDoc = relayGlobals.document as Document

// Dynamic on purpose: the DOM globals must exist before `react-dom` is evaluated.
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')

afterAll(() => {
	for (const key of relayInstalledGlobals) delete relayGlobals[key]
	delete relayGlobals.IS_REACT_ACT_ENVIRONMENT
})

/** The relays the popover test drives, one per state, with the counts the wire states. */
const POPOVER_RELAYS: RelayDetail[] = [
	{ relay: 'wss://r1.example', state: 'answered', asked: 12, products: 18 },
	{ relay: 'wss://r2.example', state: 'failed', reason: 'socket error', asked: 6 },
	{ relay: 'wss://r3.example', state: 'skipped', reason: 'over the relay budget' },
]

/** Mount an indicator into a real DOM and return the container plus a clicker. */
async function mountIndicator(props: Parameters<typeof RelayIndicator>[0]): Promise<{ container: HTMLDivElement; root: Root }> {
	const container = relayDoc.createElement('div')
	relayDoc.body.appendChild(container)
	const root = createRoot(container)
	await act(async () => {
		root.render(createElement(RelayIndicator, props))
	})
	return { container, root }
}

describe('RelayIndicator — the Details popover', () => {
	test('renders per-relay state, asked and products, grouped Answered / Failed / Not asked', async () => {
		const { container, root } = await mountIndicator({ responded: 1, totalProducts: 40, relays: POPOVER_RELAYS })
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		expect(chip).not.toBeNull()

		await act(async () => {
			chip!.click()
		})

		const popover = container.querySelector('[data-testid="widget-relay-indicator-popover"]')
		expect(popover).not.toBeNull()
		const text = popover!.textContent ?? ''
		// The head states the same numbers the footer does.
		expect(text).toContain('Relay details')
		expect(text).toContain('3 relays · 40 products')
		// One group per state, each named. A budget skip is `Not asked`, never
		// "unreachable" — it is not a failure and not necessarily a bad relay.
		expect(text).toContain('Answered')
		expect(text).toContain('Failed')
		expect(text).toContain('Not asked')
		expect(text).not.toContain('Unreachable')
		// The answered row states its own counts…
		expect(text).toContain('asked 12')
		expect(text).toContain('18 products')
		// …and every NON-answered row states WHY, in place of the counts.
		expect(text).toContain('socket error')
		expect(text).toContain('over the relay budget')
		expect(container.querySelectorAll('[data-slot="pop-row"]').length).toBe(3)
		expect(container.querySelectorAll('[data-slot="pop-reason"]').length).toBe(2)

		// The panel is INSIDE the indicator's own (higher) stacking context, so the
		// grid's `z-10` card overlays cannot paint over it.
		expect(container.querySelector('[data-slot="relay-indicator"]')?.getAttribute('class')).toContain('z-30')
		expect(popover!.getAttribute('class')).toContain('z-10')

		await act(async () => {
			root.unmount()
		})
		container.remove()
	})

	test('discloses what could not be shown, split by the source of each', async () => {
		const { container, root } = await mountIndicator({
			responded: 1,
			totalProducts: 40,
			relays: POPOVER_RELAYS,
			unverified: {
				total: 5,
				index: 1,
				indexCheckedAt: Date.UTC(2026, 10, 20, 9, 5),
				absent: 2,
				unknown: 1,
				noReachableRelay: 1,
			},
		})
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		await act(async () => {
			chip!.click()
		})

		const disclosure = container.querySelector('[data-slot="pop-disclosure"]')
		expect(disclosure).not.toBeNull()
		const text = disclosure!.textContent ?? ''
		// The fact true of BOTH kinds of entry — never "not delivered by any
		// relay" (false for a mark-driven one: the index did ask, and relays
		// answered) and never "could not be verified on any reachable relay".
		expect(text).toContain('5 listings were not shown as results')
		expect(text).not.toContain('were not delivered by any relay')
		expect(text).not.toContain('any reachable relay')
		// The index's own claim is stated FIRST, with the time it was checked…
		expect(text).toContain('1 confirmed gone from every relay that answered (checked 2026-11-20 09:05 UTC)')
		// …and the read's three reasons are counted APART, never as one word for
		// two different facts.
		expect(text).toContain('2 withdrawn, or not on any relay that answered')
		expect(text).toContain('1 on a relay we could not ask')
		expect(text).toContain('1 no reachable relay')

		await act(async () => {
			root.unmount()
		})
		container.remove()
	})

	test('the singular disclosure reads "1 listing was"', async () => {
		const { container, root } = await mountIndicator({
			responded: 1,
			totalProducts: 3,
			relays: [{ relay: 'wss://r1.example', state: 'answered' }],
			unverified: { total: 1, index: 0, absent: 1, unknown: 0, noReachableRelay: 0 },
		})
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		await act(async () => {
			chip!.click()
		})

		expect(container.querySelector('[data-slot="pop-disclosure-total"]')?.textContent).toBe('1 listing was not shown as results')

		await act(async () => {
			root.unmount()
		})
		container.remove()
	})

	test('states the index’s own claim with the OLDEST check time in the group', async () => {
		const { container, root } = await mountIndicator({
			responded: 1,
			totalProducts: 3,
			relays: [{ relay: 'wss://r1.example', state: 'answered' }],
			unverified: { total: 2, index: 2, indexCheckedAt: Date.UTC(2026, 0, 2, 3, 4), absent: 0, unknown: 0, noReachableRelay: 0 },
		})
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		await act(async () => {
			chip!.click()
		})

		expect(container.querySelector('[data-slot="pop-disclosure-split"]')?.textContent).toBe(
			'2 confirmed gone from every relay that answered (checked 2026-01-02 03:04 UTC)',
		)

		await act(async () => {
			root.unmount()
		})
		container.remove()
	})

	test('says every result was delivered when nothing is outstanding', async () => {
		const { container, root } = await mountIndicator({
			responded: 1,
			totalProducts: 3,
			relays: [{ relay: 'wss://r1.example', state: 'answered' }],
			unverified: { total: 0, index: 0, absent: 0, unknown: 0, noReachableRelay: 0 },
		})
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		await act(async () => {
			chip!.click()
		})

		expect(container.querySelector('[data-slot="pop-disclosure"]')?.textContent).toContain('Every result was delivered by a relay')

		await act(async () => {
			root.unmount()
		})
		container.remove()
	})

	test('carries a down-chevron that flips up when expanded', async () => {
		const { container, root } = await mountIndicator({ responded: 1, totalProducts: 40, relays: POPOVER_RELAYS })
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		const path = () => chip!.querySelector('path')?.getAttribute('d')
		const chevronClass = () => chip!.querySelector('svg')?.getAttribute('class') ?? ''

		// Collapsed: the path points DOWN, and the icon is not rotated.
		expect(path()).toBe('M6 9l6 6 6-6')
		expect(chevronClass()).not.toContain('rotate-180')

		await act(async () => {
			chip!.click()
		})

		expect(chip!.getAttribute('aria-expanded')).toBe('true')
		expect(chevronClass()).toContain('rotate-180')

		await act(async () => {
			root.unmount()
		})
		container.remove()
	})

	test('Escape and an outside press both dismiss it', async () => {
		const { container, root } = await mountIndicator({ responded: 1, totalProducts: 40, relays: POPOVER_RELAYS })
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		const isOpen = () => chip!.getAttribute('aria-expanded') === 'true'

		await act(async () => {
			chip!.click()
		})
		expect(isOpen()).toBe(true)

		await act(async () => {
			relayDoc.dispatchEvent(new relayWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
		})
		expect(isOpen()).toBe(false)
		expect(container.querySelector('[data-testid="widget-relay-indicator-popover"]')).toBeNull()

		// …and a press OUTSIDE the indicator closes it too.
		await act(async () => {
			chip!.click()
		})
		expect(isOpen()).toBe(true)
		await act(async () => {
			relayDoc.body.dispatchEvent(new relayWindow.MouseEvent('pointerdown', { bubbles: true }))
		})
		expect(isOpen()).toBe(false)

		await act(async () => {
			root.unmount()
		})
		container.remove()
	})
})
