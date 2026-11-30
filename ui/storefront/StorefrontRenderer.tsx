import { getStorefrontPalette, getStorefrontTheme, storefrontThemeCssVars } from '@sdk/config/storefront/storefrontThemes'
import { cn } from '@ui/utils/cn'
import {
	WHOLE_SCREEN_LABELS,
	type StorefrontBlock,
	type StorefrontPage,
	type StorefrontRootProps,
	type WholeScreenBlockType,
} from '@sdk/commerce/storefront/storefrontPage'
import type { ReactNode } from 'react'
import { StorefrontProvider, useStorefrontContext } from './StorefrontContext'

// The tune variables this wrapper sets are consumed here and nowhere else.
import './storefront-theme.css'
import { FeaturedProductBlock, type FeaturedProductBlockProps } from './blocks/FeaturedProductBlock'
import { HeroBlock } from './blocks/HeroBlock'
import { ImageBlock } from './blocks/ImageBlock'
import { LinkListBlock } from './blocks/LinkListBlock'
import { ProductGridBlock, type ProductGridBlockProps } from './blocks/ProductGridBlock'
import { ProductRowBlock, type ProductRowBlockProps } from './blocks/ProductRowBlock'
import { SearchBlock, type SearchBlockProps } from './blocks/SearchBlock'
import { CategoriesBlock, type CategoriesBlockBlockProps } from './blocks/CategoriesBlock'
import { AuctionListBlock, type AuctionListBlockProps } from './blocks/AuctionListBlock'
import { ProfileHeaderBlock, type ProfileHeaderBlockProps } from './blocks/ProfileHeaderBlock'
import { TextBlock } from './blocks/TextBlock'
import { DividerBlock, SpacerBlock } from './blocks/SpacingBlocks'
import {
	CategorySectionBlock,
	CollectionRowBlock,
	CoverAuctionBlock,
	ProductSpreadBlock,
	TickerBlock,
	type CategorySectionBlockProps,
	type CollectionRowBlockProps,
	type CoverAuctionBlockProps,
	type ProductSpreadBlockProps,
} from './blocks/MagazineBlocks'
import {
	AuctionBentoBlock,
	ClosingPicksBlock,
	TickerBand,
	type AuctionBentoBlockProps,
	type ClosingPicksBlockProps,
} from './blocks/ZineBlocks'

/**
 * Turns a validated page document into elements.
 *
 * This is the only place a block type becomes a component, and the switch is
 * exhaustive over the schema's discriminated union — adding a block type
 * without a case here is a TypeScript error, not a blank space on somebody's
 * storefront.
 *
 * The same renderer draws the published page and the builder canvas. That is
 * deliberate: an editor with its own preview implementation drifts from
 * production, and the author discovers the difference after publishing.
 */

/**
 * The data-slot seam.
 *
 * Three block types are data-bound: `ProductGrid` and `FeaturedProduct` need
 * the author's listings, `ProfileHeader` needs the author's kind-0 profile.
 * `ui/` is props-only (ui/AGENTS.md hard boundary — no queries, no relay I/O),
 * so the renderer does NOT resolve them. Instead the caller supplies a slot
 * per data-bound block type: a render function that receives the block's
 * document-facing props and returns the element, having resolved the data
 * itself (batch 3's `platform/web/storefront/**` host). Everything the
 * document stores — and nothing it does not — reaches the slot.
 *
 * Every other block renders directly from the page document. A slot left
 * unfilled falls back to the props-only view in its "no data yet" state, so a
 * host that forgets one degrades visibly instead of throwing.
 */
/**
 * Whole-screen blocks (ADR-0062) carry no props the host needs: each slot
 * renders the whole screen of the built-in page it comes from.
 */
export type StorefrontWholeScreenSlots = Partial<Record<WholeScreenBlockType, () => ReactNode>>

export interface StorefrontDataSlots extends StorefrontWholeScreenSlots {
	ProductGrid?: (props: ProductGridBlockProps) => ReactNode
	FeaturedProduct?: (props: FeaturedProductBlockProps) => ReactNode
	ProfileHeader?: (props: ProfileHeaderBlockProps) => ReactNode
	ProductRow?: (props: ProductRowBlockProps) => ReactNode
	Search?: (props: SearchBlockProps) => ReactNode
	Categories?: (props: CategoriesBlockBlockProps) => ReactNode
	AuctionList?: (props: AuctionListBlockProps) => ReactNode
	Ticker?: (props: { messages: { text: string }[]; showLiveStats: boolean; style: 'strip' | 'band' }) => ReactNode
	CoverAuction?: (props: CoverAuctionBlockProps) => ReactNode
	ProductSpread?: (props: ProductSpreadBlockProps) => ReactNode
	CollectionRow?: (props: CollectionRowBlockProps) => ReactNode
	CategorySection?: (props: CategorySectionBlockProps) => ReactNode
	AuctionBento?: (props: AuctionBentoBlockProps) => ReactNode
	ClosingPicks?: (props: ClosingPicksBlockProps) => ReactNode
}

/**
 * Root-level page styling. Exported so every surface that renders a page —
 * the published page, the builder canvas, and the setup wizard's template/theme
 * previews — wraps its children in the identical element. Without this, a
 * theme the author picks would look different in each place, which is
 * exactly the preview drift this design exists to prevent.
 *
 * The theme is applied as CSS custom properties on this wrapper (ADR-0006
 * §"Theme Integration"), not as a Tailwind class switch: every block already
 * styles itself with token classes (`bg-card`, `text-primary`, …), so
 * overriding the token *values* here is enough — no block needs to know a
 * theme exists.
 */
export function StorefrontRoot({
	props,
	children,
	className,
	/** False for compact previews (wizard cards) that must not claim the viewport height they're scaled inside. */
	fullHeight = true,
}: {
	props: StorefrontRootProps
	children: ReactNode
	className?: string
	fullHeight?: boolean
}) {
	const { isEditing } = useStorefrontContext()
	const theme = getStorefrontTheme(props.theme)
	const palette = getStorefrontPalette(theme, props.palette)
	return (
		<div
			// Only the live page carries the marker. The editor canvas and wizard
			// previews render the same element, and a test asserting "the visitor
			// sees a storefront" must not be satisfied by either of those.
			data-testid={isEditing ? undefined : 'storefront-page'}
			data-storefront-theme={theme.id}
			data-storefront-palette={palette.key}
			className={cn('w-full bg-background text-foreground', fullHeight && 'min-h-screen', className)}
			style={storefrontThemeCssVars(theme, props.palette, props.tune)}
		>
			{children}
		</div>
	)
}

export function StorefrontBlockView({ block, slots }: { block: StorefrontBlock; slots?: StorefrontDataSlots }) {
	switch (block.type) {
		case 'ProfileHeader':
			return slots?.ProfileHeader ? (
				slots.ProfileHeader(block.props)
			) : (
				<ProfileHeaderBlock {...block.props} profile={null} isLoading={false} />
			)
		case 'Hero':
			return <HeroBlock {...block.props} />
		case 'Text':
			return <TextBlock {...block.props} />
		case 'ProductGrid':
			return slots?.ProductGrid ? (
				slots.ProductGrid(block.props)
			) : (
				<ProductGridBlock {...block.props} products={null} isLoading={false} isError={false} renderProduct={() => null} />
			)
		case 'FeaturedProduct':
			return slots?.FeaturedProduct ? (
				slots.FeaturedProduct(block.props)
			) : (
				<FeaturedProductBlock {...block.props} products={null} isLoading={false} isError={false} renderProduct={() => null} />
			)
		case 'LinkList':
			return <LinkListBlock {...block.props} />
		case 'Image':
			return <ImageBlock {...block.props} />
		case 'Divider':
			return <DividerBlock />
		case 'Spacer':
			return <SpacerBlock {...block.props} />
		case 'ProductRow':
			return slots?.ProductRow ? (
				slots.ProductRow(block.props)
			) : (
				<ProductRowBlock {...block.props} products={null} isLoading={false} isError={false} renderProduct={() => null} />
			)
		case 'Search':
			return slots?.Search ? slots.Search(block.props) : <SearchBlock {...block.props} query="" onChange={() => {}} onGo={() => {}} />
		case 'Categories': {
			// `id` is the block's own key, not a view prop: pass the two fields
			// the block actually renders.
			const { categories, title } = block.props
			return slots?.Categories ? (
				slots.Categories(block.props)
			) : (
				<CategoriesBlock categories={categories} title={title} categoryToPath={(key: string) => `/?q=${encodeURIComponent(key)}`} />
			)
		}
		case 'AuctionList':
			return slots?.AuctionList ? (
				slots.AuctionList(block.props)
			) : (
				// No host, no read: the honest state is "could not be loaded", not
				// an empty list, which would claim there are no auctions.
				<AuctionListBlock
					{...block.props}
					auctions={null}
					missing={[]}
					status="error"
					relayHealth={{ answered: 0, total: 0 }}
					auctionHref={(coordinate) => `/auctions/${encodeURIComponent(coordinate.split(':').slice(2).join(':'))}`}
				/>
			)
		// Magazine blocks (ADR-0028). With no host, each draws its honest
		// no-data state: the author's own ticker lines, and nothing read.
		case 'Ticker':
			return slots?.Ticker ? (
				slots.Ticker(block.props)
			) : block.props.style === 'band' ? (
				<TickerBand lines={block.props.messages.map((m) => m.text.trim()).filter(Boolean)} />
			) : (
				<TickerBlock entries={block.props.messages.filter((m) => m.text.trim()).map((m) => ({ label: m.text }))} />
			)
		case 'CoverAuction':
			return slots?.CoverAuction ? (
				slots.CoverAuction(block.props)
			) : (
				<CoverAuctionBlock
					{...block.props}
					item={null}
					status="error"
					now={0}
					auctionHref={(coordinate) => `/auctions/${encodeURIComponent(coordinate.split(':').slice(2).join(':'))}`}
				/>
			)
		case 'ProductSpread':
			return slots?.ProductSpread ? (
				slots.ProductSpread(block.props)
			) : (
				<ProductSpreadBlock {...block.props} products={null} isLoading={false} />
			)
		case 'CollectionRow':
			return slots?.CollectionRow ? (
				slots.CollectionRow(block.props)
			) : (
				<CollectionRowBlock {...block.props} collections={null} isLoading={false} />
			)
		case 'CategorySection':
			return slots?.CategorySection ? (
				slots.CategorySection(block.props)
			) : (
				<CategorySectionBlock {...block.props} products={null} isLoading={false} browseHref="/products" />
			)
		// Zine blocks (ADR-0029).
		case 'AuctionBento':
			return slots?.AuctionBento ? (
				slots.AuctionBento(block.props)
			) : (
				<AuctionBentoBlock
					{...block.props}
					items={[]}
					liveCount={0}
					status="error"
					now={0}
					auctionHref={(coordinate) => `/auctions/${encodeURIComponent(coordinate.split(':').slice(2).join(':'))}`}
				/>
			)
		case 'ClosingPicks':
			return slots?.ClosingPicks ? (
				slots.ClosingPicks(block.props)
			) : (
				<ClosingPicksBlock
					{...block.props}
					closing={[]}
					closingStatus="error"
					picks={null}
					picksLoading={false}
					now={0}
					auctionHref={(coordinate) => `/auctions/${encodeURIComponent(coordinate.split(':').slice(2).join(':'))}`}
				/>
			)
		case 'FaqList':
		case 'ProductBrowser':
		case 'WorkshopCatalogue':
		case 'ListsBrowser':
		case 'PostsFeed':
		case 'CommunityFeed':
		case 'AuctionBoard':
			return <WholeScreenBlockView type={block.type} slots={slots} />
		default: {
			// Unreachable while the switch matches the union. The assignment
			// makes that a compile-time guarantee; the `null` keeps a page that
			// somehow reached here rendering its other blocks at runtime.
			const exhaustive: never = block
			void exhaustive
			return null
		}
	}
}

/**
 * A whole-screen block (ADR-0062). In the editor the screen is shown but
 * inert, so a click selects the block instead of following a link out of the
 * editor. A host that supplied no slot gets a labelled placeholder, never a
 * blank gap.
 */
function WholeScreenBlockView({ type, slots }: { type: WholeScreenBlockType; slots?: StorefrontDataSlots }) {
	const { isEditing } = useStorefrontContext()
	const render = slots?.[type]
	if (!render) {
		return (
			<div className="mx-auto my-6 max-w-5xl rounded-lg border border-dashed border-border px-4 py-10 text-center text-muted-foreground text-sm">
				{WHOLE_SCREEN_LABELS[type]}
			</div>
		)
	}
	return (
		<div data-whole-screen={type} className={cn(isEditing && 'pointer-events-none select-none')} inert={isEditing || undefined}>
			{render()}
		</div>
	)
}

export interface StorefrontRendererProps {
	page: StorefrontPage
	/** The page author. Data-bound slots resolve their reads against this pubkey. */
	pubkey: string
	className?: string
	/** Data-bound block renderers supplied by the host; see `StorefrontDataSlots`. */
	slots?: StorefrontDataSlots
	/** In-app navigation for internal links, supplied by the client host. */
	navigate?: (href: string) => void
}

export function StorefrontRenderer({ page, pubkey, className, slots, navigate }: StorefrontRendererProps) {
	return (
		<StorefrontProvider value={{ pubkey, isEditing: false, navigate }}>
			<StorefrontRoot props={page.root.props} className={className}>
				{page.content.map((block) => (
					<StorefrontBlockView key={block.props.id} block={block} slots={slots} />
				))}
			</StorefrontRoot>
		</StorefrontProvider>
	)
}
