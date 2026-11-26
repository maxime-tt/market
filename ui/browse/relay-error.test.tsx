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
		// Nothing went unanswered, so the chip carries no count.
		expect(answered).not.toContain('unreachable')
	})

	test('the chip appends the unreachable count as muted text, never as the only label', () => {
		const markup = renderToStaticMarkup(
			createElement(RelayIndicator, {
				responded: 1,
				totalProducts: 7,
				relays: [
					{ relay: 'wss://r1.example', state: 'answered' },
					{ relay: 'wss://r2.example', state: 'failed' },
					{ relay: 'wss://r3.example', state: 'skipped' },
				],
			}),
		)
		// The label is always `Details`; the count rides beside it.
		expect(markup).toContain('>Details<')
		expect(markup).toContain('· 2 unreachable')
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
		expect(markup).not.toContain('unreachable')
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
	test('renders per-relay state, asked and products, grouped Answered / Failed / Unreachable', async () => {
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
		// One group per state, each named.
		expect(text).toContain('Answered')
		expect(text).toContain('Failed')
		expect(text).toContain('Unreachable')
		// The per-relay line: state, `asked N` and `P products`.
		expect(text).toContain('asked 12')
		expect(text).toContain('18 products')
		expect(text).toContain('asked 6')
		expect(container.querySelectorAll('[data-slot="pop-row"]').length).toBe(3)

		await act(async () => {
			root.unmount()
		})
		container.remove()
	})

	test('discloses what could not be verified, split by why', async () => {
		const { container, root } = await mountIndicator({
			responded: 1,
			totalProducts: 40,
			relays: POPOVER_RELAYS,
			unverified: { total: 5, absent: 3, unreachable: 2 },
		})
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		await act(async () => {
			chip!.click()
		})

		const disclosure = container.querySelector('[data-slot="pop-disclosure"]')
		expect(disclosure).not.toBeNull()
		const text = disclosure!.textContent ?? ''
		expect(text).toContain('5 listings could not be verified on any reachable relay')
		expect(text).toContain('3 withdrawn or not on their relays')
		expect(text).toContain('2 on relays we could not ask')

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
			unverified: { total: 0, absent: 0, unreachable: 0 },
		})
		const chip = container.querySelector<HTMLButtonElement>('[data-testid="widget-relay-indicator-chip"]')
		await act(async () => {
			chip!.click()
		})

		expect(container.querySelector('[data-slot="pop-disclosure-none"]')?.textContent).toBe('Every result was delivered by a relay')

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
