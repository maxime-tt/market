/**
 * Which built-in pages sit in the site's top menu (ADR-0061).
 *
 * The list lives in the site's app settings (the kind-31990 event), beside
 * `plugins` and `relaySelection`, so it is signed, survives redeploys and is
 * the same for the server render and the browser. Pure functions only: the nav
 * reads the list through `builtInMenuNames`, and the Pages screen writes it
 * through `setBuiltInInMenu`.
 *
 * Nostr is not in this list. Whether it shows has always been
 * `showNostrLink`, which the App Miscellaneous form also edits, so the Pages
 * switch for Nostr writes that field and nothing here.
 */

import type { AppSettings } from './schemas/app'

/** Built-in pages the top menu may hold, in the order a fresh site shows them. */
export const MENU_BUILT_IN_NAMES = ['products', 'auctions', 'community', 'faqs', 'posts', 'lists', 'workshop'] as const

export type MenuBuiltInName = (typeof MENU_BUILT_IN_NAMES)[number]

/** What a site shows when it has never changed the menu: the menu as it was before ADR-0061. */
export const DEFAULT_MENU_BUILT_INS: readonly MenuBuiltInName[] = ['products', 'auctions', 'community']

export function isMenuBuiltInName(value: unknown): value is MenuBuiltInName {
	return typeof value === 'string' && (MENU_BUILT_IN_NAMES as readonly string[]).includes(value)
}

type WithMenu = Pick<AppSettings, 'menuBuiltIns'> | null | undefined

/**
 * The built-in pages in the top menu, in menu order. Absent means the default
 * three. Names this build does not know are skipped, not rendered, and a name
 * listed twice counts once.
 */
export function builtInMenuNames(settings: WithMenu): MenuBuiltInName[] {
	const stored = settings?.menuBuiltIns
	if (!stored) return [...DEFAULT_MENU_BUILT_INS]
	const out: MenuBuiltInName[] = []
	for (const name of stored) if (isMenuBuiltInName(name) && !out.includes(name)) out.push(name)
	return out
}

/**
 * The menu list with `name` switched on or off. Switching on adds it at the
 * end; switching off drops it. Every other entry keeps its place. The result is
 * always a full list, so the first change pins the default three explicitly.
 */
export function setBuiltInInMenu(settings: WithMenu, name: MenuBuiltInName, inMenu: boolean): MenuBuiltInName[] {
	const current = builtInMenuNames(settings)
	if (!inMenu) return current.filter((entry) => entry !== name)
	return current.includes(name) ? current : [...current, name]
}
