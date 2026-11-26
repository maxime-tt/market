/**
 * ui/browse/scope-row.test.tsx — the search page's scope rows.
 *
 * A scope row is the browse-by-category row's anatomy reused for a population
 * the service matched (a seller, a collection, a category): the shared header —
 * heading, optional count, optional `See all →` over the strong rule — and the
 * sample cards the host mapped.
 *
 * The header and the cards are asserted with a server render, like the sibling
 * `category-rows.test.tsx`. `See all →` is a click, and a server render has no
 * events, so that section installs happy-dom and a React root before `react-dom`
 * is evaluated — the pattern `search-field.test.tsx` uses.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { ScopeRow } from './scope-row'

/** A stand-in for a host-rendered product card: the row must place it, not build it. */
const sampleCard = (id: string) => createElement('article', { 'data-testid': `card-${id}` }, id)

describe('ScopeRow', () => {
	test('renders the scope’s heading, its dimension, and the shared header rule', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'seller', title: 'atelier-norte' }))
		expect(markup).toContain('data-testid="widget-scope-row-atelier-norte"')
		expect(markup).toContain('data-scope="seller"')
		expect(markup).toContain('atelier-norte')
		// The one row convention: the browse-by-category header's own rule.
		expect(markup).toContain('data-slot="scope-row-header"')
		expect(markup).toContain('border-border-strong')
	})

	test('renders no count when the service stated none, rather than a zero', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'category', title: 'Art' }))
		expect(markup).not.toContain('data-slot="scope-row-count"')
		expect(markup).not.toContain('listings')
	})

	test('states the population the service counted, in its own word', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'collection', title: 'Kiln & Co', count: 1234 }))
		expect(markup).toContain('data-slot="scope-row-count"')
		expect(markup).toContain('1,234 listings')
	})

	test('renders the host’s cards inside the row', () => {
		const markup = renderToStaticMarkup(
			createElement(ScopeRow, { scope: 'seller', title: 'atelier-norte' }, sampleCard('one'), sampleCard('two')),
		)
		expect(markup).toContain('data-slot="scope-row-items"')
		expect(markup).toContain('card-one')
		expect(markup).toContain('card-two')
	})

	test('links the heading, and `See all →`, to the scope’s own destination', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'seller', title: 'atelier-norte', href: '/profile/abcdef01' }))
		// The heading and `See all →` both lead to the same place: the scope's page.
		expect(markup.match(/href="\/profile\/abcdef01"/g)).toHaveLength(2)
		expect(markup).toContain('See all →')
	})

	test('renders no `See all →` when the row has nowhere to go', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'category', title: 'Art' }))
		expect(markup).not.toContain('See all')
	})

	test('sets no col-span: the host owns the row’s width', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'category', title: 'Art', className: 'col-span-full' }))
		// The caller's own class is honoured, and nothing here adds a second one.
		expect(markup.match(/col-span-full/g)).toHaveLength(1)
	})
})

// ---------------------------------------------------------------------------
// `See all →` — a click needs a real DOM
// ---------------------------------------------------------------------------

/** The slice of happy-dom's `Window` this section uses. */
interface ScopeRowHappyWindow {
	document: Document
	MouseEvent: new (type: string, init?: MouseEventInit) => Event
}

/** happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const SCOPE_ROW_HAPPY_DOM = 'happy-dom'

const { Window: ScopeRowWindow } = (await import(SCOPE_ROW_HAPPY_DOM)) as {
	Window: new (options: { url: string }) => ScopeRowHappyWindow
}

const scopeRowWindow = new ScopeRowWindow({ url: 'http://localhost/' })
const scopeRowGlobals = globalThis as Record<string, unknown>
const scopeRowInstalledGlobals: string[] = []

scopeRowGlobals.IS_REACT_ACT_ENVIRONMENT = true

for (const key of Object.getOwnPropertyNames(scopeRowWindow)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, {
			value: Reflect.get(scopeRowWindow, key),
			configurable: true,
			writable: true,
		})
		scopeRowInstalledGlobals.push(key)
	} catch {
		// A window property Bun already owns stays Bun's.
	}
}

const scopeRowDoc = scopeRowGlobals.document as Document

// Dynamic on purpose: the DOM globals must exist before `react-dom` is evaluated.
const { act: scopeRowAct } = await import('react')
const { createRoot: createScopeRowRoot } = await import('react-dom/client')

afterAll(() => {
	for (const key of scopeRowInstalledGlobals) delete scopeRowGlobals[key]
	delete scopeRowGlobals.IS_REACT_ACT_ENVIRONMENT
})

describe('ScopeRow — See all →', () => {
	let container: HTMLDivElement
	let root: Root

	beforeEach(() => {
		scopeRowDoc.body.innerHTML = ''
		container = scopeRowDoc.createElement('div')
		scopeRowDoc.body.appendChild(container)
		root = createScopeRowRoot(container)
	})

	afterEach(() => {
		scopeRowAct(() => root.unmount())
	})

	test('fires onSeeAll, and the caller’s navigation wins over the anchor', async () => {
		let fired = 0
		await scopeRowAct(async () => {
			root.render(
				createElement(ScopeRow, {
					scope: 'collection',
					title: 'Kiln & Co',
					onSeeAll: () => {
						fired += 1
					},
				}),
			)
		})

		const seeAll = container.querySelector('[data-testid="widget-scope-row-see-all-Kiln & Co"]')
		expect(seeAll).not.toBeNull()

		const event = new scopeRowWindow.MouseEvent('click', { bubbles: true, cancelable: true })
		await scopeRowAct(async () => {
			seeAll?.dispatchEvent(event)
		})

		expect(fired).toBe(1)
		// The host owns the navigation: the placeholder `#` anchor must not jump.
		expect(event.defaultPrevented).toBe(true)
	})
})
