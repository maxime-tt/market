import {
	STOREFRONT_PAGE_VERSION,
	StorefrontRootPropsSchema,
	type StorefrontBlock,
	type StorefrontPage,
} from '@sdk/commerce/storefront/storefrontPage'

/**
 * Default layouts of the built-in pages (ADR-0062).
 *
 * Each built-in page is a layout of blocks. Its route renders the blocks
 * below until someone on the team binds their own version to the address
 * (ADR-0046 `replacesBuiltIn`). Edit on a built-in page opens the editor
 * seeded with the same blocks, so the first edit starts from what visitors
 * see, not from a blank template.
 *
 * Pages are added here one at a time, each checked against a screenshot of
 * the hand-coded screen it replaces.
 */
export const BUILT_IN_PAGE_LAYOUTS = {
	faqs: [{ type: 'FaqList', props: { id: 'built-in-faqs-faq-list' } }],
	products: [{ type: 'ProductBrowser', props: { id: 'built-in-products-product-browser' } }],
	auctions: [{ type: 'AuctionBoard', props: { id: 'built-in-auctions-auction-board' } }],
	community: [{ type: 'CommunityFeed', props: { id: 'built-in-community-community-feed' } }],
	posts: [{ type: 'PostsFeed', props: { id: 'built-in-posts-posts-feed' } }],
	lists: [{ type: 'ListsBrowser', props: { id: 'built-in-lists-lists-browser' } }],
	workshop: [{ type: 'WorkshopCatalogue', props: { id: 'built-in-workshop-workshop-catalogue' } }],
} as const satisfies Record<string, readonly StorefrontBlock[]>

export type BuiltInLayoutName = keyof typeof BUILT_IN_PAGE_LAYOUTS

export function hasBuiltInLayout(name: string): name is BuiltInLayoutName {
	return Object.prototype.hasOwnProperty.call(BUILT_IN_PAGE_LAYOUTS, name)
}

/** The blocks a built-in page renders, or null for a name with no layout yet. */
export function builtInLayoutBlocks(name: string): StorefrontBlock[] | null {
	return hasBuiltInLayout(name)
		? BUILT_IN_PAGE_LAYOUTS[name].map((block) => ({ ...block, props: { ...block.props } }) as StorefrontBlock)
		: null
}

/**
 * A built-in page as an editable document. `root` carries the look to start
 * from (normally the site home page's theme, so the page matches the site);
 * without one it takes the schema defaults. Public and in app chrome, like
 * the built-in page it copies.
 */
export function builtInLayoutPage(name: string, root?: Partial<StorefrontPage['root']['props']>): StorefrontPage | null {
	const content = builtInLayoutBlocks(name)
	if (!content) return null
	return {
		version: STOREFRONT_PAGE_VERSION,
		enabled: true,
		chrome: 'app',
		root: { props: StorefrontRootPropsSchema.parse({ ...root, title: '' }) },
		content,
	}
}
