import { STOREFRONT_PAGE_D_TAG } from '@sdk/commerce/storefront/storefrontPage'
import { ROUTE_INTENT_VERSION, validateIntentPath, type RouteIntent } from '@sdk/commerce/storefront/routeIntent'
import { isCompiledInName } from '@sdk/config/routeNames'
import { HOME_PAGE_D_TAG } from '@platform/web/storefront/instanceHomePage'
import { removeIntent } from './routeAuthoring'
import type { RouteTableView } from './routeTableQuery'

type Binding = RouteTableView['bindings'][number]

/**
 * A page's address and menu entry, as the Pages list shows them (ADR-0046).
 *
 * Admins should not have to learn the Routes table to put a page on the site.
 * Each page row answers two questions with a switch each — "is this page shown
 * at /its-name?" and "is it in the top menu?" — and this module turns the live
 * routing table into those answers, and the switches back into ordinary route
 * intents. Nothing new is stored: a switch writes the same signed kind-30025
 * intent the Routes form writes, so the server, its ACL and its validation are
 * unchanged.
 *
 * Pure: no React and no network, so every state a row can be in is unit-tested.
 */

/** The most characters a top-menu label may have (the intent parser's limit). */
export const NAV_LABEL_MAX = 24

export type PageAddressState =
	/** The `home` page: always shown at `/`, never routed (ADR-0040). */
	| { kind: 'home' }
	/** The seller storefront page: reached through the seller's own address, not a route. */
	| { kind: 'storefront' }
	/** Shown at `path`. `nav` is set when the binding is pinned into the top menu. */
	| { kind: 'shown'; path: string; nav: { label: string; order: number } | null; replacesBuiltIn: boolean }
	/** Not shown, and the switch may turn it on at `/<d>`. */
	| { kind: 'off'; path: string; replacesBuiltIn: boolean }
	/** Not shown, and cannot be until the page is published (a bound unpublished page answers an error). */
	| { kind: 'unpublished'; path: string }
	/** `/<d>` already shows a different page. */
	| { kind: 'taken'; path: string }
	/** `<d>` is a name the app keeps for itself, so it cannot be an address. */
	| { kind: 'reserved'; path: string }

const pinned = (binding: Binding): { label: string; order: number } | null => {
	const nav = binding.nav
	return nav && typeof nav.label === 'string' && nav.label.length > 0 && Number.isInteger(nav.order)
		? { label: nav.label, order: nav.order }
		: null
}

const targets = (binding: Binding, author: string, d: string): boolean =>
	binding.target.type === 'page' && binding.target.author === author && binding.target.d === d

/**
 * What one page row says about its address.
 *
 * A binding at the page's own name wins; otherwise any binding that points at
 * this page (made in the Routes table under another path) counts as "shown",
 * so the switch never claims a reachable page is hidden.
 */
export function describePageAddress(page: { author: string; d: string; enabled: boolean }, bindings: readonly Binding[]): PageAddressState {
	const { author, d, enabled } = page
	if (d === HOME_PAGE_D_TAG) return { kind: 'home' }
	if (d === STOREFRONT_PAGE_D_TAG) return { kind: 'storefront' }

	const own = bindings.find((binding) => binding.path === d)
	const mine = own && targets(own, author, d) ? own : bindings.find((binding) => targets(binding, author, d))
	if (mine) return { kind: 'shown', path: mine.path, nav: pinned(mine), replacesBuiltIn: isCompiledInName(mine.path) }

	if (validateIntentPath(d)) return { kind: 'reserved', path: d }
	if (own) return { kind: 'taken', path: d }
	if (!enabled) return { kind: 'unpublished', path: d }
	return { kind: 'off', path: d, replacesBuiltIn: isCompiledInName(d) }
}

/** The menu label a page starts with: its title, else its name, within the limit. */
export function defaultNavLabel(page: { d: string; title: string | null }): string {
	const base = page.title?.trim() || page.d.replace(/[-_]+/g, ' ')
	const label = base.charAt(0).toUpperCase() + base.slice(1)
	return label.slice(0, NAV_LABEL_MAX).trim()
}

/** The next free menu position: after every entry already pinned. */
export function nextNavOrder(bindings: readonly Binding[]): number {
	const orders = bindings
		.map(pinned)
		.filter((nav) => nav !== null)
		.map((nav) => nav.order)
	return orders.length === 0 ? 10 : Math.max(...orders) + 10
}

/** Checks a typed menu label; returns the sentence to show, or null when it is fine. */
export function validateNavLabel(label: string): string | null {
	const trimmed = label.trim()
	if (trimmed.length === 0) return 'Enter a menu label.'
	if (trimmed.length > NAV_LABEL_MAX) return `A menu label is at most ${NAV_LABEL_MAX} characters.`
	return null
}

/** "Show at /<d>" switched on: bind the page's own name to it. */
export function showIntent(author: string, d: string): RouteIntent {
	return { version: ROUTE_INTENT_VERSION, action: 'set', path: d, target: { type: 'page', author, d } }
}

/** "Show at" switched off: remove the binding, and with it any menu entry. */
export function hideIntent(path: string): RouteIntent {
	return removeIntent(path)
}

/** "Add to top menu" switched on, or its label changed. `nav: null` takes it out of the menu. */
export function menuIntent(path: string, author: string, d: string, nav: { label: string; order: number } | null): RouteIntent {
	return {
		version: ROUTE_INTENT_VERSION,
		action: 'set',
		path,
		target: { type: 'page', author, d },
		...(nav ? { nav: { label: nav.label.trim(), order: nav.order } } : {}),
	}
}
