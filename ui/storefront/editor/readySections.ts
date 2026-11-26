/**
 * Ready-made sections for the page editor (ADR-0057): a few blocks that work
 * well together, added in one click. Each block carries its full props, so a
 * section is valid on its own and needs nothing from the editor's config.
 *
 * Pure data and one pure helper. The platform builder dispatches the result
 * into Puck.
 */

export interface ReadySectionBlock {
	type: string
	props: Record<string, unknown>
}

export interface ReadySection {
	id: string
	title: string
	summary: string
	blocks: ReadySectionBlock[]
}

const productGrid = (title: string, limit: number, columns: number): ReadySectionBlock => ({
	type: 'ProductGrid',
	props: { title, source: 'all', collectionDTag: '', limit, columns, emptyMessage: 'Nothing listed here yet.' },
})

export const STOREFRONT_READY_SECTIONS: ReadySection[] = [
	{
		id: 'welcome',
		title: 'Welcome and products',
		summary: 'A big hello at the top, then everything you sell.',
		blocks: [
			{
				type: 'Hero',
				props: {
					title: 'Welcome to my shop',
					subtitle: 'Made with care, paid in sats.',
					imageUrl: '',
					ctaLabel: '',
					ctaHref: '',
					align: 'center',
					minHeight: 360,
				},
			},
			productGrid('In the shop', 12, 3),
		],
	},
	{
		id: 'story',
		title: 'Your story and three favourites',
		summary: 'A few words about you, then three products.',
		blocks: [
			{
				type: 'Text',
				props: {
					markdown: "## Hello, I'm the maker\n\nSay who you are, what you make and why. Keep it short and friendly.",
					align: 'left',
					width: 'normal',
				},
			},
			productGrid('A few favourites', 3, 3),
		],
	},
	{
		id: 'categories',
		title: 'Shop by category',
		summary: 'Category chips, then a wide grid of products.',
		blocks: [{ type: 'Categories', props: { title: 'Shop by category', categories: [] } }, productGrid('Everything', 12, 4)],
	},
	{
		id: 'auction',
		title: 'Headline auction',
		summary: 'Your next auction, big and bold.',
		blocks: [
			{
				type: 'CoverAuction',
				props: {
					source: 'auto',
					auctionCoordinates: [],
					kicker: 'Featured auction',
					deck: '',
					sticker: 'Lot of the week',
					ctaLabel: 'Open the arena',
					footnote: 'Signed listing · Sats held in Cashu ecash escrow',
				},
			},
		],
	},
	{
		id: 'about',
		title: 'About and links',
		summary: 'How you work, and where else to find you.',
		blocks: [
			{
				type: 'Text',
				props: {
					markdown:
						'## How I work\n\nTell buyers how long making and shipping take, and how they can pay: Lightning, Cashu ecash or on-chain Bitcoin.',
					align: 'center',
					width: 'normal',
				},
			},
			{ type: 'LinkList', props: { title: 'Find me elsewhere', links: [], layout: 'row' } },
		],
	},
]

export function readySection(id: string): ReadySection | undefined {
	return STOREFRONT_READY_SECTIONS.find((section) => section.id === id)
}

/**
 * The page's blocks with a section added: straight after the block at
 * `afterIndex`, or at the end when nothing is selected. Each new block gets a
 * fresh id from `makeId`. Returns the new list and where the section starts.
 */
export function insertReadySection<T extends { type: string; props: Record<string, unknown> }>(
	content: T[],
	section: ReadySection,
	afterIndex: number | null | undefined,
	makeId: (type: string) => string,
): { content: T[]; firstIndex: number } {
	const at = afterIndex == null || afterIndex < 0 || afterIndex >= content.length ? content.length : afterIndex + 1
	const added = section.blocks.map(
		(block) => ({ type: block.type, props: { ...structuredClone(block.props), id: makeId(block.type) } }) as unknown as T,
	)
	return { content: [...content.slice(0, at), ...added, ...content.slice(at)], firstIndex: at }
}
