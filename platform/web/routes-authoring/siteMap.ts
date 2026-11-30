import { NO_LINKS, sitePathOf, type PageLinks } from './pageLinks'
import type { SitePageRow } from './sitePages'

/**
 * The site map on Pages (ADR-0061 §8): every page as a node, and the links
 * between them, found rather than authored.
 *
 * - **Top menu** — Home (the logo) to each page in the menu, in menu order.
 * - **Footer** — Home to each site page the footer links (always `/faqs`).
 * - **Inside a page** — a page to every site path its blocks link to, plus the
 *   product and auction pages a product or auction block lists.
 * - **Built in** — Products, Auctions and Posts to their item pages.
 *
 * Levels come from a walk out from Home: menu and footer pages are one level
 * down, what they link to is the next. A page no walk reaches is "not linked
 * from anywhere" — a visitor cannot click their way to it. Pure; tested.
 */

export type SiteMapEdgeKind = 'menu' | 'footer' | 'content' | 'builtIn'

export interface SiteMapNode {
	key: string
	/** The Pages row it stands for; null for a group of item pages. */
	rowKey: string | null
	kind: 'built-in' | 'custom' | 'group'
	name: string
	/** `/products`, or `/products/…` for a group. Null for a page not shown yet. */
	path: string | null
	status: SitePageRow['status']
}

export interface SiteMapEdge {
	from: string
	to: string
	kind: SiteMapEdgeKind
}

export interface SiteMap {
	/** Level 0 is Home; each next level is one click further. */
	levels: SiteMapNode[][]
	/** Every link found, one per (from, to, kind). */
	edges: SiteMapEdge[]
	/** Pages no link reaches. */
	unlinked: SiteMapNode[]
}

export interface SiteMapInput {
	rows: readonly SitePageRow[]
	/** The top menu as visitors see it: each entry's path, in order. */
	menuPaths: readonly string[]
	/** Site paths the footer links to. */
	footerPaths: readonly string[]
	/** Each team page's links, keyed `author:d` (`SitePageRow.linksKey`). */
	links: ReadonlyMap<string, PageLinks>
}

/** The footer's own site links (`ui/layout/footer.tsx`): FAQs, and terms when they live on this site. */
export function footerSitePaths(termsUrl: string | undefined, siteOrigin?: string): string[] {
	const paths = ['/faqs']
	const terms = termsUrl ? sitePathOf(termsUrl, siteOrigin) : null
	if (terms && !paths.includes(terms)) paths.push(terms)
	return paths
}

const GROUPS = [
	{ key: 'group:products', prefix: '/products/', owner: '/products', name: 'Product pages' },
	{ key: 'group:auctions', prefix: '/auctions/', owner: '/auctions', name: 'Auction lots' },
	{ key: 'group:posts', prefix: '/posts/', owner: '/posts', name: 'Post pages' },
] as const

const STRENGTH: Record<SiteMapEdgeKind, number> = { menu: 0, footer: 1, builtIn: 2, content: 3 }

function normalisePath(path: string): string {
	const clean = path.split(/[?#]/)[0] ?? path
	return clean.length > 1 ? clean.replace(/\/+$/, '') : clean
}

export function composeSiteMap(input: SiteMapInput): SiteMap {
	const nodes = new Map<string, SiteMapNode>()
	const byPath = new Map<string, string>()
	for (const row of input.rows) {
		nodes.set(row.key, { key: row.key, rowKey: row.key, kind: row.kind, name: row.name, path: row.path, status: row.status })
		if (row.path && row.status === 'live' && !byPath.has(row.path)) byPath.set(row.path, row.key)
	}
	const home = input.rows.find((row) => row.path === '/')?.key ?? null
	for (const group of GROUPS) {
		if (!byPath.has(group.owner)) continue
		nodes.set(group.key, { key: group.key, rowKey: null, kind: 'group', name: group.name, path: `${group.prefix}…`, status: 'live' })
	}

	/** The node a site path lands on: the page at it, else the item group it is under. */
	const nodeForPath = (raw: string): string | null => {
		const path = normalisePath(raw)
		const exact = byPath.get(path)
		if (exact) return exact
		for (const group of GROUPS) if (path.startsWith(group.prefix) && nodes.has(group.key)) return group.key
		return null
	}

	const edges: SiteMapEdge[] = []
	const seen = new Set<string>()
	const add = (from: string | null, to: string | null, kind: SiteMapEdgeKind) => {
		if (!from || !to || from === to) return
		const id = `${from}>${to}>${kind}`
		if (seen.has(id)) return
		seen.add(id)
		edges.push({ from, to, kind })
	}

	for (const path of input.menuPaths) add(home, nodeForPath(path), 'menu')
	for (const path of input.footerPaths) add(home, nodeForPath(path), 'footer')
	for (const group of GROUPS) add(byPath.get(group.owner) ?? null, nodes.has(group.key) ? group.key : null, 'builtIn')
	for (const row of input.rows) {
		const links = (row.linksKey && input.links.get(row.linksKey)) || NO_LINKS
		for (const path of links.paths) add(row.key, nodeForPath(path), 'content')
		if (links.showsProducts) add(row.key, nodes.has('group:products') ? 'group:products' : null, 'content')
		if (links.showsAuctions) add(row.key, nodes.has('group:auctions') ? 'group:auctions' : null, 'content')
	}

	// Walk out from Home: menu and footer first (level 1), then everything else
	// breadth-first, so a page sits at the fewest clicks it takes to reach.
	const level = new Map<string, number>()
	if (home) level.set(home, 0)
	const menuOrder = (key: string) => edges.findIndex((edge) => edge.from === home && edge.to === key && edge.kind === 'menu')
	let frontier = home ? [home] : []
	while (frontier.length > 0) {
		const next: string[] = []
		for (const from of frontier) {
			const out = edges
				.filter((edge) => edge.from === from)
				.sort((a, b) => STRENGTH[a.kind] - STRENGTH[b.kind] || menuOrder(a.to) - menuOrder(b.to))
			for (const edge of out) {
				if (level.has(edge.to)) continue
				level.set(edge.to, (level.get(from) ?? 0) + 1)
				next.push(edge.to)
			}
		}
		frontier = next
	}

	const levels: SiteMapNode[][] = []
	for (const [key, depth] of level) {
		const node = nodes.get(key)
		if (!node) continue
		;(levels[depth] ??= []).push(node)
	}
	const unlinked = [...nodes.values()].filter((node) => !level.has(node.key) && node.kind !== 'group')
	return { levels: levels.filter(Boolean), edges, unlinked }
}

/** For the side panel: who links here, and where this page links. */
export function linksOf(map: SiteMap, key: string) {
	return {
		from: map.edges.filter((edge) => edge.to === key),
		to: map.edges.filter((edge) => edge.from === key),
	}
}
