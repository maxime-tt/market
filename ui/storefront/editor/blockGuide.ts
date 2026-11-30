import type { StorefrontBlockType } from '@sdk/commerce/storefront/storefrontPage'

/**
 * Plain-words guide to every block the page editor offers (ADR-0055).
 *
 * Pure data, so the drawer cards, the "What's this?" hints and the tests read
 * one source. `summary` is the one line under a block's picture card; `help`
 * is what "What's this?" says: what the block shows a buyer, and where its
 * content comes from.
 */
export interface StorefrontBlockGuide {
	summary: string
	help: string
}

export const STOREFRONT_BLOCK_GUIDE: Record<StorefrontBlockType, StorefrontBlockGuide> = {
	ProfileHeader: {
		summary: 'Your banner, picture and name',
		help: 'Shows the banner, profile picture, name and about text from your Nostr profile. Change those in your profile and this block follows.',
	},
	Hero: {
		summary: 'A big welcome with a button',
		help: 'A large picture with a headline and an optional button. Good as the first thing people see.',
	},
	Ticker: {
		summary: 'A scrolling strip of short lines',
		help: 'A moving strip of short messages, with live auction figures if you want them. Good for news and offers.',
	},
	ProductGrid: {
		summary: 'All your products in a grid',
		help: 'Shows your listings as cards with prices. New products appear on their own, so you never edit this block to add one.',
	},
	FeaturedProduct: {
		summary: 'One product, shown big',
		help: 'Puts a single product in the spotlight with its picture, price and a buy button.',
	},
	ProductRow: {
		summary: 'A row of products you pick',
		help: 'A sideways row of products in the order you choose, or taken from one of your lists.',
	},
	ProductSpread: {
		summary: 'Three products, magazine style',
		help: 'One big card and two smaller ones, with a pull quote. Uses the featured list or products you pick.',
	},
	CollectionRow: {
		summary: 'Your collections as cards',
		help: 'Shows your collections as collage cards or colour tiles, each linking to its products.',
	},
	CategorySection: {
		summary: 'Products from one category',
		help: 'Shows products that carry the tags you name, as a row or a bento with one big pick.',
	},
	Text: {
		summary: 'Words, headings and links',
		help: 'A block of writing. Use the formatting bar for headings, bold, lists and links.',
	},
	Image: {
		summary: 'One picture, optionally a link',
		help: 'A single picture. Add a link and it becomes something people can tap.',
	},
	LinkList: {
		summary: 'Buttons to your other places',
		help: 'A set of buttons that send people to your other sites, socials or pages.',
	},
	Search: {
		summary: 'A search box for buyers',
		help: 'Lets people search the marketplace from your page.',
	},
	Categories: {
		summary: 'Chips for each category',
		help: 'A row of chips. Each one opens a search for that word, so buyers can jump straight to a kind of thing.',
	},
	AuctionList: {
		summary: 'Your live auctions',
		help: 'Shows auctions with their current bid in sats and time left. Yours, hand-picked, or all marketplace auctions.',
	},
	CoverAuction: {
		summary: 'One auction as the cover story',
		help: 'Puts one auction front and centre, with a countdown and a button to bid. Picks the busiest lot unless you choose one.',
	},
	AuctionBento: {
		summary: 'Four auctions, one big',
		help: 'A grid of up to four auctions with the first one large, plus a live count of auctions running.',
	},
	ClosingPicks: {
		summary: 'Closing soon, plus your picks',
		help: 'A list of auctions about to end beside a pinboard of products you pick.',
	},
	Divider: {
		summary: 'A thin line between sections',
		help: 'A simple line to separate two parts of the page.',
	},
	Spacer: {
		summary: 'Empty space',
		help: 'Adds breathing room between blocks. Choose how much.',
	},
	FaqList: {
		summary: 'The site’s questions and answers',
		help: 'The whole FAQ page from /faqs: common questions about buying, selling, auctions and sats. It can go on any page, once.',
	},
	AuctionBoard: {
		summary: 'Every auction, with sorting and the featured lot',
		help: 'The whole auctions screen from /auctions: every lot on the market, sort and hide-ended filters, and the featured lot. It can go on any page, once.',
	},
	CommunityFeed: {
		summary: 'Featured sellers and collections',
		help: 'The whole community screen from /community: featured collections, sellers and the people behind the market. It can go on any page, once.',
	},
	PostsFeed: {
		summary: 'Recent Nostr posts',
		help: 'The whole posts screen from /posts: recent Nostr posts from the market. It can go on any page, once.',
	},
	ListsBrowser: {
		summary: 'Lists of products people have made',
		help: 'The whole lists screen from /lists: the lists people have made, and your own. It can go on any page, once.',
	},
	WorkshopCatalogue: {
		summary: 'Plugins and apps for your shop',
		help: 'The whole Workshop screen from /workshop: plugins that add features to your shop, and apps made by the community. It can go on any page, once.',
	},
	ProductBrowser: {
		summary: 'Every product, with categories and filters',
		help: 'The whole browse screen from /products: category tiles, filters and every listing on the market. It can go on any page, once.',
	},
}

/**
 * Drawer groups named by what the author wants to do rather than by where a
 * block came from (the retired Identity / Magazine / Zine headings). Every
 * block appears in exactly one group, which the tests pin.
 */
export const STOREFRONT_BLOCK_GROUPS: { key: string; title: string; components: StorefrontBlockType[] }[] = [
	{ key: 'hello', title: 'Say hello', components: ['ProfileHeader', 'Hero', 'Ticker'] },
	{
		key: 'products',
		title: 'Show products',
		components: ['ProductGrid', 'FeaturedProduct', 'ProductRow', 'ProductSpread', 'CollectionRow', 'CategorySection'],
	},
	{ key: 'story', title: 'Tell your story', components: ['Text', 'Image', 'LinkList'] },
	{ key: 'browse', title: 'Help people browse', components: ['Search', 'Categories'] },
	{ key: 'auctions', title: 'Run an auction', components: ['AuctionList', 'CoverAuction', 'AuctionBento', 'ClosingPicks'] },
	{ key: 'space', title: 'Space things out', components: ['Divider', 'Spacer'] },
	{
		key: 'screens',
		title: 'Whole screens',
		components: ['ProductBrowser', 'FaqList', 'AuctionBoard', 'CommunityFeed', 'PostsFeed', 'ListsBrowser', 'WorkshopCatalogue'],
	},
]

export function storefrontBlockGuide(type: string): StorefrontBlockGuide | null {
	return Object.prototype.hasOwnProperty.call(STOREFRONT_BLOCK_GUIDE, type) ? STOREFRONT_BLOCK_GUIDE[type as StorefrontBlockType] : null
}
