/**
 * ui/appbar/nav-fit-estimate.test.ts — the server's nav-fit estimate (ADR-0048).
 *
 * The goldens are the live instance's bar, measured in Chromium with the
 * bundled fonts loaded: "Plebeian Reckless" with its logo and the three
 * built-in links needs a 1425px header (so at 1320 the browser shows the menu
 * button), while the e2e instance's "Test Market" fits from 1287px (so the
 * e2e run at 1320 never showed the difference).
 */
import { describe, expect, test } from 'bun:test'
import { NAV_FACE, WORDMARK_FACE } from './text-metrics.generated'
import { APP_BAR_SIZES, estimateNavFitMinWidth, textWidth } from './nav-fit-estimate'

const LABELS = ['Products', 'Auctions', 'Community']
/** The header's horizontal padding at xl (`px-6`), outside the content box the estimate is for. */
const HEADER_PADDING = 48

describe('textWidth', () => {
	test('matches what Chromium measured on the live bar', () => {
		// Instrument Serif 24px, tracking -0.24px: 137.859 live.
		expect(textWidth('Plebeian Reckless', WORDMARK_FACE, 24, -0.24)).toBeCloseTo(137.86, 1)
		// The three links in Plus Jakarta Sans 500 14px plus two 24px gaps: 247.19 live.
		const list = LABELS.reduce((sum, l) => sum + textWidth(l, NAV_FACE, APP_BAR_SIZES.navPx), 0) + 2 * APP_BAR_SIZES.navGapPx
		expect(list).toBeCloseTo(247.19, 1)
	})
})

describe('estimateNavFitMinWidth', () => {
	test('the live instance needs a 1425px header, so 1320 shows the menu button', () => {
		const min = estimateNavFitMinWidth({ brand: 'Plebeian Reckless', hasLogo: true, labels: LABELS })
		expect(min + HEADER_PADDING).toBe(1425)
		expect(1320 - HEADER_PADDING).toBeLessThan(min)
	})

	test('the e2e instance fits from 1287px, so 1320 shows the list', () => {
		const min = estimateNavFitMinWidth({ brand: 'Test Market', hasLogo: true, labels: LABELS })
		expect(min + HEADER_PADDING).toBe(1287)
	})

	test('no links: always fits', () => {
		expect(estimateNavFitMinWidth({ brand: 'Anything', hasLogo: false, labels: [] })).toBe(0)
	})

	test('a longer name or no logo moves the threshold the expected way', () => {
		const base = estimateNavFitMinWidth({ brand: 'Market', hasLogo: true, labels: LABELS })
		expect(estimateNavFitMinWidth({ brand: 'Market', hasLogo: false, labels: LABELS })).toBeLessThan(base)
		expect(estimateNavFitMinWidth({ brand: 'A Much Longer Market Name', hasLogo: true, labels: LABELS })).toBeGreaterThan(base)
	})
})
