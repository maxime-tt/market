/**
 * The getting-started checklist (ADR-0057): four steps that tick themselves
 * off from the page as it is. Pure; the builder passes in what it knows.
 */

export type GettingStartedStepId = 'banner' | 'product' | 'colours' | 'live'

export interface GettingStartedStep {
	id: GettingStartedStepId
	title: string
	hint: string
	done: boolean
}

export interface GettingStartedInput {
	blocks: { type: string; props: Record<string, unknown> }[]
	root: { theme?: unknown; palette?: unknown }
	/** The seller's Nostr profile has a banner picture. */
	profileHasBanner: boolean
	/** How many products the seller has listed; null while unknown. */
	productCount: number | null
	live: boolean
}

/** Blocks that put the seller's products on the page. */
export const PRODUCT_BLOCK_TYPES = new Set([
	'ProductGrid',
	'ProductRow',
	'FeaturedProduct',
	'ProductSpread',
	'CategorySection',
	'CollectionRow',
])

const hasText = (value: unknown) => typeof value === 'string' && value.trim().length > 0

export function hasBannerPicture(input: Pick<GettingStartedInput, 'blocks' | 'profileHasBanner'>): boolean {
	return input.blocks.some(
		(block) =>
			(block.type === 'Hero' && hasText(block.props.imageUrl)) ||
			(block.type === 'Image' && hasText(block.props.url)) ||
			(block.type === 'ProfileHeader' && block.props.showBanner !== false && input.profileHasBanner),
	)
}

export function gettingStartedSteps(input: GettingStartedInput): GettingStartedStep[] {
	const hasProductBlock = input.blocks.some((block) => PRODUCT_BLOCK_TYPES.has(block.type))
	const theme = input.root.theme
	return [
		{
			id: 'banner',
			title: 'Add a banner picture',
			hint: 'A big picture at the top makes the page feel like yours.',
			done: hasBannerPicture(input),
		},
		{
			id: 'product',
			title: 'Show your first product',
			hint: 'List something, and put a product block on the page.',
			done: hasProductBlock && (input.productCount ?? 0) > 0,
		},
		{
			id: 'colours',
			title: 'Pick your colours',
			hint: 'Choose a look, or press Surprise me.',
			done: (hasText(theme) && theme !== 'default') || hasText(input.root.palette),
		},
		{
			id: 'live',
			title: 'Go live',
			hint: 'Publish so buyers can find you.',
			done: input.live,
		},
	]
}
