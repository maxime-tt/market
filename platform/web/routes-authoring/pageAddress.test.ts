import { describe, expect, test } from 'bun:test'
import { parseRouteIntent, routeIntentContent } from '@sdk/commerce/storefront/routeIntent'
import type { Binding } from '@platform/server/routes/routeFile'
import { defaultNavLabel, describePageAddress, hideIntent, menuIntent, nextNavOrder, showIntent, validateNavLabel } from './pageAddress'

const ME = 'a'.repeat(64)
const OTHER = 'c'.repeat(64)

const binding = (over: Partial<Binding> = {}): Binding => ({
	kind: 'admin',
	path: 'our-story',
	target: { type: 'page', author: ME, d: 'our-story' },
	updatedAt: 1_800_000_000,
	updatedBy: ME,
	...over,
})

const page = (d: string, enabled = true) => ({ author: ME, d, enabled })

describe('describePageAddress (ADR-0046)', () => {
	test('the homepage and the storefront page have no address switch', () => {
		expect(describePageAddress(page('home'), [])).toEqual({ kind: 'home' })
		expect(describePageAddress(page('storefront-page'), [])).toEqual({ kind: 'storefront' })
	})

	test('a published page with no binding can be switched on at its own name', () => {
		expect(describePageAddress(page('our-story'), [])).toEqual({ kind: 'off', path: 'our-story', replacesBuiltIn: false })
	})

	test('an unpublished page cannot be switched on yet', () => {
		expect(describePageAddress(page('our-story', false), [])).toEqual({ kind: 'unpublished', path: 'our-story' })
	})

	test('a page bound at its own name is shown, with its menu entry', () => {
		const nav = { label: 'About us', order: 20 }
		expect(describePageAddress(page('our-story'), [binding({ nav })])).toEqual({
			kind: 'shown',
			path: 'our-story',
			nav,
			replacesBuiltIn: false,
		})
		expect(describePageAddress(page('our-story'), [binding()])).toMatchObject({ kind: 'shown', nav: null })
	})

	test('a page bound under another path still reads as shown, at that path', () => {
		expect(describePageAddress(page('our-story'), [binding({ path: 'team' })])).toMatchObject({ kind: 'shown', path: 'team' })
	})

	test('an address used by a different page is reported, not overwritten', () => {
		const theirs = binding({ target: { type: 'page', author: OTHER, d: 'our-story' } })
		expect(describePageAddress(page('our-story'), [theirs])).toEqual({ kind: 'taken', path: 'our-story' })
	})

	test('a name the app keeps for itself cannot be an address', () => {
		expect(describePageAddress(page('api'), [])).toEqual({ kind: 'reserved', path: 'api' })
	})

	test('a built-in page name is flagged, because the binding would replace it', () => {
		expect(describePageAddress(page('faqs'), [])).toEqual({ kind: 'off', path: 'faqs', replacesBuiltIn: true })
	})
})

describe('the intents the switches write', () => {
	const roundTrip = (intent: ReturnType<typeof showIntent>) => parseRouteIntent(routeIntentContent(intent), intent.path)

	test('Show at writes a valid binding of the page to its own name', () => {
		const intent = showIntent(ME, 'our-story')
		expect(intent).toMatchObject({ action: 'set', path: 'our-story', target: { type: 'page', author: ME, d: 'our-story' } })
		expect(roundTrip(intent).error).toBeNull()
	})

	test('switching Show at off removes the binding it found', () => {
		expect(hideIntent('team')).toMatchObject({ action: 'remove', path: 'team', target: null })
	})

	test('Top menu adds or drops the nav pin and keeps the target', () => {
		const on = menuIntent('our-story', ME, 'our-story', { label: ' About ', order: 30 })
		expect(on.nav).toEqual({ label: 'About', order: 30 })
		expect(roundTrip(on).error).toBeNull()
		expect(menuIntent('our-story', ME, 'our-story', null).nav).toBeUndefined()
	})

	test('menu label and order defaults', () => {
		expect(defaultNavLabel({ d: 'our-story', title: null })).toBe('Our story')
		expect(defaultNavLabel({ d: 'x', title: 'A very long page title that will not fit' })).toHaveLength(24)
		expect(nextNavOrder([])).toBe(10)
		expect(nextNavOrder([binding({ nav: { label: 'A', order: 40 } }), binding({ path: 'b' })])).toBe(50)
		expect(validateNavLabel('  ')).toBe('Enter a menu label.')
		expect(validateNavLabel('ok')).toBeNull()
	})
})
