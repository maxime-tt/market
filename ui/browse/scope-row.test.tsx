/**
 * ui/browse/scope-row.test.tsx — the search page's scope rows.
 *
 * A scope row is a *bucket* the service matched (a seller, a collection, a
 * category), not a result: it renders as a bounded card — a visible boundary,
 * an identity header (the seller's avatar or a glyph, the heading, the count,
 * `See all →`) and small previews the host mapped. It must never read as more
 * results: no product card appears inside it.
 *
 * The card is asserted with a server render, like the sibling
 * `category-rows.test.tsx`. `See all →` is a click, and a server render has no
 * events, so that section installs happy-dom and a React root before `react-dom`
 * is evaluated — the pattern `search-field.test.tsx` uses.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { ScopeRow } from './scope-row'

/** A stand-in for a host-rendered preview: the row must place it, not build it. */
const samplePreview = (id: string) => createElement('div', { 'data-slot': 'scope-preview', 'data-testid': `preview-${id}` }, id)

/** The card's own element, for assertions that must not see past its boundary. */
const scopeCardMarkup = (markup: string): string => {
	const at = markup.indexOf('data-slot="scope-card"')
	expect(at).toBeGreaterThan(-1)
	const open = markup.lastIndexOf('<', at)
	const close = markup.indexOf('</section>', at)
	return markup.slice(open, close)
}

describe('ScopeRow', () => {
	test('renders a bounded card: a visible boundary around the scope', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'seller', title: 'atelier-norte' }))
		expect(markup).toContain('data-testid="widget-scope-row-atelier-norte"')
		expect(markup).toContain('data-scope="seller"')
		// The boundary is the app's own bordered surface treatment.
		expect(markup).toContain('data-slot="scope-card"')
		expect(markup).toContain('rounded-xl')
		expect(markup).toContain('border-border-default')
		expect(markup).toContain('bg-surface-raised')
		expect(markup).toContain('atelier-norte')
	})

	test('a seller row leads with an avatar, a collection/category with a glyph', () => {
		const seller = renderToStaticMarkup(createElement(ScopeRow, { scope: 'seller', title: 'atelier-norte' }))
		expect(scopeCardMarkup(seller)).toContain('data-slot="avatar"')
		expect(seller).not.toContain('data-slot="scope-card-glyph"')

		for (const scope of ['collection', 'category'] as const) {
			const markup = renderToStaticMarkup(createElement(ScopeRow, { scope, title: 'Kiln & Co' }))
			expect(scopeCardMarkup(markup)).toContain('data-slot="scope-card-glyph"')
			expect(scopeCardMarkup(markup)).not.toContain('data-slot="avatar"')
		}
	})

	test('shows the resolved name over the wire fallback heading', () => {
		const markup = renderToStaticMarkup(
			createElement(ScopeRow, { scope: 'seller', title: 'npub1abcd…wxyz', name: 'atelier-norte' }),
		)
		expect(scopeCardMarkup(markup)).toContain('atelier-norte')
		// The avatar disc carries the resolved name's own initial.
		expect(scopeCardMarkup(markup)).toContain('>A</span>')
		// The heading is the resolved name, not the wire's fallback label.
		expect(scopeCardMarkup(markup)).toContain('>atelier-norte</h2>')
	})

	test('renders no count when the service stated none, rather than a zero', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'category', title: 'Art' }))
		expect(markup).not.toContain('data-slot="scope-card-count"')
		expect(markup).not.toContain('listings')
	})

	test('states the population the service counted, in its own word', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'collection', title: 'Kiln & Co', count: 1234 }))
		expect(markup).toContain('data-slot="scope-card-count"')
		expect(markup).toContain('1,234 listings')
	})

	test('states a seller’s products beside its listings, so variations are never read as products', () => {
		// Measured live: a shop that publishes one listing per size states 344
		// listings for 25 products. The header states both, each in its own word.
		const markup = renderToStaticMarkup(
			createElement(ScopeRow, { scope: 'seller', title: 'satoshoes', count: 344, productCount: 25 }),
		)
		expect(markup).toContain('25 products · 344 listings')
	})

	test('states the product count alone when the service stated no listing count', () => {
		const markup = renderToStaticMarkup(createElement(ScopeRow, { scope: 'seller', title: 'satoshoes', productCount: 25 }))
		expect(markup).toContain('25 products')
		expect(markup).not.toContain('listings')
	})

	test('renders the host’s previews inside the card body', () => {
		const markup = renderToStaticMarkup(
			createElement(ScopeRow, { scope: 'seller', title: 'atelier-norte' }, samplePreview('one'), samplePreview('two')),
		)
		expect(markup).toContain('data-slot="scope-card-previews"')
		expect(markup).toContain('preview-one')
		expect(markup).toContain('preview-two')
	})

	test('never renders a product card inside the scope card', () => {
		const markup = renderToStaticMarkup(
			createElement(ScopeRow, { scope: 'seller', title: 'atelier-norte' }, samplePreview('one')),
		)
		expect(scopeCardMarkup(markup)).not.toContain('data-slot="product-card"')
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
