/**
 * ui/browse/scope-preview-more.test.tsx — the closing tile of a scope strip.
 *
 * The tile states how many more the scope holds than the strip showed. It is a
 * label, not a destination: it must never be an anchor. It sits on the app's
 * shaded surface at the preview's fixed width, so the strip reads as one row.
 */

import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ScopePreviewMore } from './scope-preview-more'

describe('ScopePreviewMore', () => {
	test('states the overflow at the preview’s fixed width', () => {
		const markup = renderToStaticMarkup(createElement(ScopePreviewMore, { more: 338 }))
		expect(markup).toContain('data-slot="scope-preview-more"')
		expect(markup).toContain('+338 more products')
		expect(markup).toContain('w-[120px]')
		expect(markup).toContain('aspect-square')
		expect(markup).toContain('shrink-0')
	})

	test('states the overflow with thousands separators', () => {
		const markup = renderToStaticMarkup(createElement(ScopePreviewMore, { more: 1228 }))
		expect(markup).toContain('+1,228 more products')
	})

	test('is a label, never a link', () => {
		const markup = renderToStaticMarkup(createElement(ScopePreviewMore, { more: 338 }))
		expect(markup).not.toContain('<a')
		expect(markup).not.toContain('href')
	})

	test('sits on the muted surface tokens', () => {
		const markup = renderToStaticMarkup(createElement(ScopePreviewMore, { more: 338 }))
		expect(markup).toContain('bg-surface-sunken')
		expect(markup).toContain('text-text-mid')
		expect(markup).toContain('border-border-default')
	})
})
