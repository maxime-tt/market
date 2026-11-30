import { parseMiniMarkdown } from '@sdk/commerce/storefront/miniMarkdown'
import type { StorefrontPage } from '@sdk/commerce/storefront/storefrontPage'

/**
 * The links a page makes to the rest of the site (ADR-0061 §8), read from the
 * page document itself, so the site map draws them without anyone wiring
 * pages together by hand (the job the retired Routes table asked people to do).
 *
 * Three sources, all in the signed document:
 * - a link field on a block (`href`, `ctaHref`, `linkHref`, and each entry of a
 *   link list), whatever the block;
 * - a `[label](/path)` link in a text block's markdown;
 * - a block that shows products or auctions, which links to their pages.
 *
 * Only links into this site count: a path starting with one `/`, or an absolute
 * URL on `siteOrigin`. Query and fragment are dropped, so `/faqs#fees` is
 * `/faqs`. Pure: no network, no React.
 */

export interface PageLinks {
	/** Site paths this page links to, each once, in document order. */
	paths: string[]
	/** It has a block that lists products (so it links to product pages). */
	showsProducts: boolean
	/** It has a block that lists auctions (so it links to auction lots). */
	showsAuctions: boolean
}

export const NO_LINKS: PageLinks = { paths: [], showsProducts: false, showsAuctions: false }

const LINK_FIELDS = new Set(['href', 'ctaHref', 'linkHref'])
const PRODUCT_BLOCKS = new Set([
	'ProductGrid',
	'FeaturedProduct',
	'ProductRow',
	'Categories',
	'ProductSpread',
	'CollectionRow',
	'CategorySection',
	'ClosingPicks',
	'ProductBrowser',
])
const AUCTION_BLOCKS = new Set(['AuctionList', 'CoverAuction', 'AuctionBento', 'Ticker', 'AuctionBoard'])

/** A site path for `href`, or null when it leaves the site (or is not a link). */
export function sitePathOf(href: string, siteOrigin?: string): string | null {
	const value = href.trim()
	if (value.length === 0) return null
	let path: string
	if (value.startsWith('/') && !value.startsWith('//')) {
		path = value
	} else if (siteOrigin && /^https?:\/\//i.test(value)) {
		try {
			const url = new URL(value)
			if (url.origin !== new URL(siteOrigin).origin) return null
			path = url.pathname
		} catch {
			return null
		}
	} else {
		return null
	}
	path = path.split(/[?#]/)[0] ?? '/'
	if (path.length > 1) path = path.replace(/\/+$/, '')
	return path.length === 0 ? '/' : path
}

function markdownHrefs(source: string): string[] {
	const out: string[] = []
	const visit = (node: unknown) => {
		if (Array.isArray(node)) {
			for (const child of node) visit(child)
			return
		}
		if (!node || typeof node !== 'object') return
		const record = node as Record<string, unknown>
		if (record.kind === 'link' && typeof record.href === 'string') out.push(record.href)
		if (record.children) visit(record.children)
		if (record.items) visit(record.items)
	}
	visit(parseMiniMarkdown(source))
	return out
}

/** Every string under a link field, at any depth (link lists nest them). */
function fieldHrefs(value: unknown, key: string | null, out: string[], depth = 0) {
	if (depth > 6) return
	if (typeof value === 'string') {
		if (key && LINK_FIELDS.has(key)) out.push(value)
		return
	}
	if (Array.isArray(value)) {
		for (const entry of value) fieldHrefs(entry, key, out, depth + 1)
		return
	}
	if (value && typeof value === 'object') {
		for (const [childKey, child] of Object.entries(value)) fieldHrefs(child, childKey, out, depth + 1)
	}
}

export function extractPageLinks(page: StorefrontPage | null | undefined, siteOrigin?: string): PageLinks {
	if (!page) return NO_LINKS
	const hrefs: string[] = []
	let showsProducts = false
	let showsAuctions = false
	for (const block of page.content) {
		const props = (block as { props?: Record<string, unknown> }).props ?? {}
		fieldHrefs(props, null, hrefs)
		if (typeof props.markdown === 'string') hrefs.push(...markdownHrefs(props.markdown))
		if (PRODUCT_BLOCKS.has(block.type)) showsProducts = true
		if (AUCTION_BLOCKS.has(block.type)) showsAuctions = true
	}
	const paths: string[] = []
	for (const href of hrefs) {
		const path = sitePathOf(href, siteOrigin)
		if (path && !paths.includes(path)) paths.push(path)
	}
	return { paths, showsProducts, showsAuctions }
}
