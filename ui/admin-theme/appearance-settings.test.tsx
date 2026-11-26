/**
 * ui/admin-theme/appearance-settings.test.tsx — the Admin Theme Settings
 * section body (ADR-0059): the same style, colour and mode rows the old top-bar
 * popover had, drawn inline, with buttons that never submit the settings form.
 */

import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AppearanceSettings } from './appearance-control'
import { DEFAULT_ADMIN_APPEARANCE } from './admin-appearance'

describe('AppearanceSettings', () => {
	const markup = renderToStaticMarkup(
		createElement(AppearanceSettings, { value: DEFAULT_ADMIN_APPEARANCE, resolvedMode: 'light', onChange: () => {} }),
	)

	test('draws the style, colour and mode choices inline', () => {
		expect(markup).toContain('data-slot="admin-appearance-settings"')
		expect(markup).toContain('aria-label="Style"')
		expect(markup).toContain('aria-label="Colour"')
		expect(markup).toContain('aria-label="Mode"')
		// Inline, not a popover behind a toggle.
		expect(markup).not.toContain('data-testid="admin-appearance-toggle"')
	})

	test('every choice is a plain button, so it never submits the settings form', () => {
		expect(markup).not.toContain('type="submit"')
		const buttons = markup.match(/<button\b[^>]*>/g) ?? []
		expect(buttons.length).toBeGreaterThan(0)
		for (const button of buttons) expect(button).toContain('type="button"')
	})
})
