/**
 * ui/storefront/StorefrontLink.render.test.tsx — a storefront card press is a
 * client-side route change, not a document load.
 *
 * The unit suite has no renderer of its own, so a real DOM is installed here
 * exactly as `ui/browse/search-presence.test.tsx` does. The failure this pins is
 * the one that loses a signer session: an in-app anchor that the browser follows
 * as a new document, remounting the app and asking a manual sign-in method to
 * authenticate again. The contract:
 *
 * - a plain left press on an internal link calls the host's navigation and
 *   cancels the browser's own navigation,
 * - cross-origin links stay the browser's,
 * - modified presses (new tab, save target) stay the browser's.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'

/** The slice of happy-dom's `Window` this file uses; see the sibling tests' note. */
interface HappyWindow {
	document: Document
}

/** happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const HAPPY_DOM = 'happy-dom'

const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }

const win = new Window({ url: 'http://localhost/' })
const globals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []

globals.IS_REACT_ACT_ENVIRONMENT = true

for (const key of Object.getOwnPropertyNames(win)) {
	if (key in globalThis) continue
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

const doc = globals.document as Document

afterAll(() => {
	for (const key of installedGlobals) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
})

// Dynamic on purpose: the DOM globals must exist before `react-dom` is
// evaluated, and the component's module graph is loaded beside the renderer.
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { StorefrontProvider } = await import('./StorefrontContext')
const { StorefrontLink } = await import('./StorefrontLink')

let container: HTMLDivElement
let root: Root
const navigations: string[] = []

beforeEach(() => {
	navigations.length = 0
	doc.body.innerHTML = ''
	container = doc.createElement('div')
	doc.body.appendChild(container)
	root = createRoot(container)
})

afterEach(() => {
	act(() => root.unmount())
})

async function renderLink(href: string): Promise<void> {
	await act(async () => {
		root.render(
			createElement(
				StorefrontProvider,
				{ value: { pubkey: 'p', isEditing: false, navigate: (href: string) => navigations.push(href) } },
				createElement(StorefrontLink, { href }, 'Open'),
			),
		)
	})
}

function press(options: MouseEventInit = {}): MouseEvent {
	const anchor = container.querySelector('a')
	if (!anchor) throw new Error('no anchor rendered')
	const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...options })
	anchor.dispatchEvent(event)
	return event
}

describe('StorefrontLink navigation', () => {
	test('a plain internal press is the host router’s, not the document’s', async () => {
		await renderLink('/products/p')

		let event!: MouseEvent
		await act(async () => {
			event = press()
		})

		expect(navigations).toEqual(['/products/p'])
		expect(event.defaultPrevented).toBe(true)
	})

	test('a cross-origin press stays the browser’s', async () => {
		await renderLink('https://example.com')

		let event!: MouseEvent
		await act(async () => {
			event = press()
		})

		expect(navigations).toEqual([])
		expect(event.defaultPrevented).toBe(false)
	})

	test('a modified internal press stays the browser’s', async () => {
		await renderLink('/collection/c')

		let event!: MouseEvent
		await act(async () => {
			event = press({ metaKey: true })
		})

		expect(navigations).toEqual([])
		expect(event.defaultPrevented).toBe(false)
	})
})
