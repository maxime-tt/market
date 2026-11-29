import { STOREFRONT_PAGE_D_TAG } from '@sdk/commerce/storefront/storefrontPage'
import { builtInMenuNames, type MenuBuiltInName } from '@sdk/config/siteMenu'
import { HOME_PAGE_D_TAG } from '@platform/web/storefront/instanceHomePage'
import { BUILT_IN_NAV_ITEMS } from '@platform/web/layout/navItems'
import { describePageAddress } from './pageAddress'
import { shortPubkey } from './routeAuthoring'
import type { TeamPage } from './pageListQuery'
import type { RouteTableView } from './routeTableQuery'

type Binding = RouteTableView['bindings'][number]

/**
 * The one Pages list (ADR-0061): every page on the site in one table — the
 * built-in pages the app compiles in, and the custom pages anyone on the team
 * made — each with its address, whether it is live, and whether it is in the
 * top menu.
 *
 * Before this, Pages listed only the signed-in admin's own custom pages, and
 * the built-in pages appeared nowhere, so a site with a dozen working pages
 * looked like it had one. Pure: no React and no network, so every row state is
 * unit-tested.
 */

/** Which built-in page, and which setting its menu switch writes. */
export type BuiltInMenuKey = { kind: 'builtIn'; name: MenuBuiltInName } | { kind: 'nostr' }

export type SitePageStatus = 'live' | 'hidden' | 'draft'

export interface SitePageRow {
	/** Stable React key. */
	key: string
	kind: 'built-in' | 'custom'
	/** What the row is called. */
	name: string
	/** Where it is shown, with its leading slash; null when it is not shown anywhere yet. */
	path: string | null
	/** The page's own name, for a custom page that is not shown yet (`/name` is where Show puts it). */
	proposedPath: string | null
	status: SitePageStatus
	/** A short reason a custom page cannot be shown, when it cannot. */
	blockedNote: string | null
	/** Who signed it, when that is not the signed-in admin. */
	byLabel: string | null
	/**
	 * The top-menu switch. `fixed` rows (the homepage) are reached through the
	 * logo and have no switch; `unavailable` rows must be shown first.
	 */
	menu: { state: 'on' | 'off' } | { state: 'fixed' } | { state: 'unavailable' }
	/** The menu label, for a custom page in the menu (editable in place). */
	menuLabel: string | null
	/** Custom page only: the coordinate its route intents point at. */
	target: { author: string; d: string; title: string | null } | null
	/** Built-in page only: what its menu switch writes. */
	builtIn: BuiltInMenuKey | null
	/** The page editor can open it: it is the signed-in admin's own page. */
	canEdit: boolean
	/** Show / Hide is offered: a custom page with an address it may take or already has. */
	canToggleShown: boolean
}

/** The built-in pages the list shows, in the order a fresh site's menu uses. */
const BUILT_IN_ORDER: readonly (MenuBuiltInName | 'nostr')[] = [
	'products',
	'auctions',
	'community',
	'nostr',
	'faqs',
	'posts',
	'lists',
	'workshop',
]

export interface SitePagesInput {
	/** The signed-in admin. */
	me: string
	/** The app's own key, labelled as such rather than as a pubkey. */
	appPublicKey: string | undefined
	/** The site's `menuBuiltIns` setting, as stored. */
	menuBuiltIns: readonly string[] | undefined
	showNostrLink: boolean | undefined
	pages: readonly TeamPage[]
	bindings: readonly Binding[]
}

function byLabelFor(author: string, me: string, appPublicKey: string | undefined): string | null {
	if (author === me) return null
	if (appPublicKey && author === appPublicKey) return 'app key'
	return shortPubkey(author)
}

const BLOCKED_NOTE = {
	unpublished: 'Publish it first',
	taken: 'Address in use',
	reserved: 'Name kept by the app',
} as const

export function composeSitePages(input: SitePagesInput): SitePageRow[] {
	const { me, appPublicKey, pages, bindings } = input
	const inMenu = new Set<string>(builtInMenuNames({ menuBuiltIns: input.menuBuiltIns ? [...input.menuBuiltIns] : undefined }))
	if (input.showNostrLink) inMenu.add('nostr')

	const rows: SitePageRow[] = []

	// The homepage: one row, whichever team copy is newest (the same rule `/`
	// uses, `chooseHomePage`). Older copies are not separate pages.
	const homes = pages.filter((page) => page.d === HOME_PAGE_D_TAG)
	const liveHome = homes.filter((page) => page.enabled).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? homes[0]
	rows.push({
		key: 'home',
		kind: 'custom',
		name: 'Home',
		path: '/',
		proposedPath: null,
		status: 'live',
		blockedNote: null,
		byLabel: liveHome ? byLabelFor(liveHome.author, me, appPublicKey) : null,
		menu: { state: 'fixed' },
		menuLabel: null,
		target: liveHome ? { author: liveHome.author, d: HOME_PAGE_D_TAG, title: liveHome.title } : null,
		builtIn: null,
		// Edit opens the signed-in admin's own `home`; publishing it makes it the newest.
		canEdit: true,
		canToggleShown: false,
	})

	// Built-in pages. A custom page bound at a built-in's name replaces it, so
	// the custom row speaks for that address and the built-in row is left out.
	const boundPaths = new Set(bindings.map((binding) => binding.path))
	const menuOrder = [...inMenu]
	const builtIns = [...BUILT_IN_ORDER].sort((a, b) => {
		const ai = menuOrder.indexOf(a)
		const bi = menuOrder.indexOf(b)
		if (ai >= 0 && bi >= 0) return ai - bi
		if (ai >= 0) return -1
		if (bi >= 0) return 1
		return BUILT_IN_ORDER.indexOf(a) - BUILT_IN_ORDER.indexOf(b)
	})
	for (const name of builtIns) {
		const label = name === 'nostr' ? 'Nostr' : BUILT_IN_NAV_ITEMS[name].label
		if (boundPaths.has(name)) continue
		rows.push({
			key: `built-in:${name}`,
			kind: 'built-in',
			name: label,
			path: `/${name}`,
			proposedPath: null,
			status: 'live',
			blockedNote: null,
			byLabel: null,
			menu: { state: inMenu.has(name) ? 'on' : 'off' },
			menuLabel: null,
			target: null,
			builtIn: name === 'nostr' ? { kind: 'nostr' } : { kind: 'builtIn', name },
			canEdit: false,
			canToggleShown: false,
		})
	}

	// Custom pages: every team page, then any page a binding shows that the team
	// read did not return (another author's page, bound in the old Routes table).
	const seen = new Set<string>()
	const custom: SitePageRow[] = []
	for (const page of pages) {
		if (page.d === HOME_PAGE_D_TAG || page.d === STOREFRONT_PAGE_D_TAG) continue
		seen.add(`${page.author}:${page.d}`)
		const address = describePageAddress({ author: page.author, d: page.d, enabled: page.enabled }, bindings)
		const shown = address.kind === 'shown'
		const blocked = address.kind === 'unpublished' || address.kind === 'taken' || address.kind === 'reserved' ? address.kind : null
		custom.push({
			key: `page:${page.author}:${page.d}`,
			kind: 'custom',
			name: page.title?.trim() || page.d,
			path: shown ? `/${address.path}` : null,
			proposedPath: shown ? null : `/${page.d}`,
			status: shown ? 'live' : address.kind === 'unpublished' ? 'draft' : 'hidden',
			blockedNote: blocked ? BLOCKED_NOTE[blocked] : null,
			byLabel: byLabelFor(page.author, me, appPublicKey),
			menu: shown ? { state: address.nav ? 'on' : 'off' } : { state: 'unavailable' },
			menuLabel: shown && address.nav ? address.nav.label : null,
			target: { author: page.author, d: page.d, title: page.title },
			builtIn: null,
			canEdit: page.author === me,
			canToggleShown: shown || address.kind === 'off',
		})
	}
	for (const binding of bindings) {
		if (binding.target.type !== 'page') {
			// A series or renderer address made in the old Routes table: listed so
			// it is not invisible, and it can be taken down, but it is not a page.
			custom.push({
				key: `bound:${binding.path}`,
				kind: 'custom',
				name: binding.path,
				path: `/${binding.path}`,
				proposedPath: null,
				status: 'live',
				blockedNote: null,
				byLabel: null,
				menu: { state: 'unavailable' },
				menuLabel: null,
				target: null,
				builtIn: null,
				canEdit: false,
				canToggleShown: true,
			})
			continue
		}
		const { author, d } = binding.target
		if (seen.has(`${author}:${d}`)) continue
		seen.add(`${author}:${d}`)
		const nav = binding.nav && typeof binding.nav.label === 'string' ? binding.nav : null
		custom.push({
			key: `bound:${binding.path}`,
			kind: 'custom',
			name: d,
			path: `/${binding.path}`,
			proposedPath: null,
			status: 'live',
			blockedNote: null,
			byLabel: byLabelFor(author, me, appPublicKey),
			menu: { state: nav ? 'on' : 'off' },
			menuLabel: nav ? nav.label : null,
			target: { author, d, title: null },
			builtIn: null,
			canEdit: author === me,
			canToggleShown: true,
		})
	}
	// Live pages first, then the rest; the team read is already newest first.
	const rank = (row: SitePageRow) => (row.status === 'live' ? 0 : row.status === 'hidden' ? 1 : 2)
	custom.sort((a, b) => rank(a) - rank(b))

	return [...rows, ...custom]
}

export type SitePagesFilter = 'all' | 'built-in' | 'custom' | 'menu'

export function filterSitePages(rows: readonly SitePageRow[], filter: SitePagesFilter, query: string): SitePageRow[] {
	const q = query.trim().toLowerCase()
	return rows.filter((row) => {
		if (filter === 'built-in' && row.kind !== 'built-in') return false
		if (filter === 'custom' && row.kind !== 'custom') return false
		if (filter === 'menu' && !(row.menu.state === 'on')) return false
		if (!q) return true
		return row.name.toLowerCase().includes(q) || (row.path ?? row.proposedPath ?? '').toLowerCase().includes(q)
	})
}

export function countSitePages(rows: readonly SitePageRow[]): Record<SitePagesFilter, number> {
	return {
		all: rows.length,
		'built-in': rows.filter((row) => row.kind === 'built-in').length,
		custom: rows.filter((row) => row.kind === 'custom').length,
		menu: rows.filter((row) => row.menu.state === 'on').length,
	}
}
