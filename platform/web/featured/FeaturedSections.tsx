import { CollectionCardHost as CollectionCard } from '@platform/web/collections/CollectionCardHost'
import { FeaturedUserCardHost as FeaturedUserCard } from '@platform/web/featured/FeaturedUserCardHost'
import { ItemGrid } from '@ui/shared/item-grid'
import { ProductCardHost as ProductCard } from '@platform/web/products/ProductCardHost'
import { CatalogueCards } from '@ui/auctions/catalogue/catalogue-view'
import { arenaAuctionHref } from '@platform/web/auctions/relay/ArenaAuctionsListHost'
import { Button } from '@ui/primitives/button'
import { cn } from '@ui/utils/cn'
import { collectionByATagQueryOptions } from '@platform/web/collections/collectionQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useFeaturedAuctions, useFeaturedCollections, useFeaturedProducts, useFeaturedUsers } from '@platform/web/featured/featuredQueries'
import { useArenaSurfacesRead } from '@platform/web/auctions/relay/auctionSurfacesRead'
import { featuredCardsFromIndex, isAuctionIndexEnabled, useAuctionIndexRead } from '@platform/web/auctions/relay/arenaIndexRead'
import { featuredAuctionCards } from '@platform/web/featured/featuredAuctionLots'
import { productByATagQueryOptions } from '@platform/web/products/productQuery'
import type { NDKEvent } from '@platform/web/readContext'
import { isProductIndexEnabled, useProductCoordinateIndex } from '@platform/web/storefront/productIndexRead'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, FolderOpen, Gavel, Package, Users } from 'lucide-react'

interface FeaturedSectionsProps {
	className?: string
	maxItemsPerSection?: number
}

// Component for displaying a featured product
function FeaturedProductItem({ productCoords, ...props }: { productCoords: string } & React.HTMLAttributes<HTMLDivElement>) {
	// Extract pubkey and dTag from coordinates (format: kind:pubkey:dtag)
	const [, pubkey, dTag] = productCoords.split(':')

	const { product, isLoading } = useFeaturedProduct(pubkey ?? '', dTag ?? '')

	if (isLoading) {
		return (
			<div className="animate-pulse">
				<div className="bg-gray-200 aspect-square rounded-lg mb-2"></div>
				<div className="bg-gray-200 h-4 rounded mb-1"></div>
				<div className="bg-gray-200 h-3 rounded w-2/3"></div>
			</div>
		)
	}

	if (!product) return null

	return <ProductCard product={product} {...props} />
}

/**
 * One curated featured product, resolved from its own coordinate.
 *
 * The relay read is `productByATagQueryOptions` — a bounded author + `#d`
 * fetch. When the instance has the products index the same coordinate goes
 * through `/resolve` instead: the curation list names listings by other sellers,
 * which this app's own relay set often does not carry, so the strip read as
 * empty while the listing was live. The relay read is what answers when the
 * provider is off, unchanged.
 */
function useFeaturedProduct(pubkey: string, dTag: string) {
	const indexEnabled = isProductIndexEnabled()
	const index = useProductCoordinateIndex(pubkey && dTag ? `30402:${pubkey}:${dTag}` : '')
	const relay = useQuery({
		...productByATagQueryOptions(pubkey, dTag),
		enabled: !indexEnabled && !!(pubkey && dTag),
	})
	if (indexEnabled) return { product: index.event as unknown as NDKEvent | null, isLoading: index.isLoading }
	return { product: relay.data ?? null, isLoading: relay.isLoading }
}

// Component for displaying a featured collection
function FeaturedCollectionItem({ collectionCoords, ...props }: { collectionCoords: string } & React.HTMLAttributes<HTMLDivElement>) {
	// Extract pubkey and dTag from coordinates (format: kind:pubkey:dtag)
	const coordsParts = collectionCoords.split(':')
	const pubkey = coordsParts[1] || ''
	const dTag = coordsParts[2] || ''

	const { data: collection, isLoading } = useQuery({
		...collectionByATagQueryOptions(pubkey, dTag),
		enabled: !!(pubkey && dTag),
	})

	if (isLoading) {
		return (
			<div className="animate-pulse">
				<div className="bg-gray-200 aspect-square rounded-lg mb-2"></div>
				<div className="bg-gray-200 h-4 rounded mb-1"></div>
				<div className="bg-gray-200 h-3 rounded w-2/3"></div>
			</div>
		)
	}

	if (!collection) return null

	return <CollectionCard collection={collection} {...props} />
}

// FeaturedUserItem has been replaced with FeaturedUserCard component

// Main component for displaying all featured sections
export function FeaturedSections({ className, maxItemsPerSection = 5 }: FeaturedSectionsProps) {
	const { data: config } = useConfigQuery()
	const { data: featuredProducts } = useFeaturedProducts(config?.appPublicKey || '')
	const { data: featuredAuctions } = useFeaturedAuctions(config?.appPublicKey || '')
	const { data: featuredCollections } = useFeaturedCollections(config?.appPublicKey || '')
	const { data: featuredUsers } = useFeaturedUsers(config?.appPublicKey || '')

	// The featured auctions strip is a view of the arena read: an entry names a live
	// `1440:<seller>:<d>`, and only the read can say whether that lot is published.
	// With the lots index selected the strip resolves those coordinates against
	// the index instead — the index carries the same summary fields the card
	// renders — and the relay read is not opened at all.
	const indexEnabled = isAuctionIndexEnabled()
	const indexRead = useAuctionIndexRead()
	const arenaRead = useArenaSurfacesRead({ enabled: !indexEnabled })

	// One wall-clock instant for the strip, shared with the projection so the
	// countdown and the read are judged against the same `now`.
	const now = Math.floor(Date.now() / 1000)

	// Limit items per section
	const displayProducts = featuredProducts?.featuredProducts?.slice(0, maxItemsPerSection) || []
	const displayAuctions = featuredAuctions?.featuredAuctions?.slice(0, maxItemsPerSection) || []
	const auctionCards = indexEnabled
		? featuredCardsFromIndex(displayAuctions, indexRead.hits, now)
		: featuredAuctionCards(displayAuctions, arenaRead, now)
	const auctionStatus = indexEnabled ? indexRead.status : arenaRead.status
	const auctionRelayHealth = indexEnabled ? indexRead.relayHealth : arenaRead.relayHealth
	const displayCollections = featuredCollections?.featuredCollections?.slice(0, maxItemsPerSection) || []
	const displayUsers = featuredUsers?.featuredUsers?.slice(0, maxItemsPerSection) || []

	// Track section index for alternating backgrounds
	let sectionIndex = 0
	let classNameDark = 'bg-foreground text-background color-background'
	let classNameLight = 'bg-background text-foreground color-foreground'

	return (
		<div className={cn('w-full max-w-full overflow-hidden', className)}>
			{/* Featured Products */}
			{displayProducts.length > 0 && (
				<section className={cn('w-full max-w-full py-12 overflow-hidden', sectionIndex++ /* Increment section index */)}>
					<div className="px-4 sm:px-8 max-w-full">
						<div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6 gap-2">
							<div className="flex items-center gap-3">
								<Package className="w-6 h-6 shrink-0" />
								<h2 className="text-xl sm:text-2xl font-heading">Featured Products</h2>
							</div>
							{featuredProducts?.featuredProducts && featuredProducts.featuredProducts.length > maxItemsPerSection && (
								<div className="w-full sm:w-auto flex justify-end">
									<Link to="/products" className="flex items-center gap-2 hover:underline">
										<Button variant="ghost" size="sm" className="gap-2">
											View All <ArrowRight className="w-4 h-4" />
										</Button>
									</Link>
								</div>
							)}
						</div>
						<ItemGrid className="gap-4 sm:gap-8">
							{displayProducts.map((productCoords: string) => (
								<FeaturedProductItem key={productCoords} productCoords={productCoords} />
							))}
						</ItemGrid>
					</div>
				</section>
			)}

			{/* Featured Auctions */}
			{auctionCards.length > 0 && (
				<section className={cn('w-full max-w-full py-12 overflow-hidden', sectionIndex++ % 2 === 0 ? 'bg-transparent' : classNameDark)}>
					<div className="px-4 sm:px-8 max-w-full">
						<div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6 gap-2">
							<div className="flex items-center gap-3">
								<Gavel className="w-6 h-6 shrink-0" />
								<h2 className="text-xl sm:text-2xl font-heading">Featured Auctions</h2>
							</div>
							{featuredAuctions?.featuredAuctions && featuredAuctions.featuredAuctions.length > maxItemsPerSection && (
								<div className="w-full sm:w-auto flex justify-end">
									<Link to="/auctions" className="flex items-center gap-2 text-primary hover:underline">
										<Button variant="ghost" size="sm" className="gap-2">
											View All <ArrowRight className="w-4 h-4" />
										</Button>
									</Link>
								</div>
							)}
						</div>
						<CatalogueCards
							cards={auctionCards}
							status={auctionStatus}
							relayHealth={auctionRelayHealth}
							now={now}
							hrefFor={(card) => arenaAuctionHref(card.d, card.seller)}
						/>
					</div>
				</section>
			)}

			{/* Featured Collections */}
			{displayCollections.length > 0 && (
				<section className={cn('w-full max-w-full py-12 overflow-hidden', sectionIndex++ % 2 === 0 ? 'bg-transparent' : classNameDark)}>
					<div className="px-4 sm:px-8 max-w-full">
						<div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6 gap-2">
							<div className="flex items-center gap-3">
								<FolderOpen className="w-6 h-6 shrink-0" />
								<h2 className="text-xl sm:text-2xl font-heading">Featured Collections</h2>
							</div>
							{featuredCollections?.featuredCollections && featuredCollections.featuredCollections.length > maxItemsPerSection && (
								<div className="w-full sm:w-auto flex justify-end">
									<Link to="/collections" className="flex items-center gap-2 hover:underline">
										<Button variant="ghost" size="sm" className="gap-2">
											View All <ArrowRight className="w-4 h-4" />
										</Button>
									</Link>
								</div>
							)}
						</div>
						<ItemGrid className="gap-4 sm:gap-8">
							{displayCollections.map((collectionCoords: string) => (
								<FeaturedCollectionItem key={collectionCoords} collectionCoords={collectionCoords} className={classNameLight} />
							))}
						</ItemGrid>
					</div>
				</section>
			)}

			{/* Featured Users */}
			{displayUsers.length > 0 && (
				<section className={cn('w-full max-w-full py-12 overflow-hidden', sectionIndex++ % 2 === 0 ? 'bg-transparent' : classNameDark)}>
					<div className="px-4 sm:px-8 max-w-full">
						<div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6 gap-2">
							<div className="flex items-center gap-3">
								<Users className="w-6 h-6 shrink-0" />
								<h2 className="text-xl sm:text-2xl font-heading">Featured Sellers</h2>
							</div>
						</div>
						<div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
							{displayUsers.map((userPubkey: string) => (
								<FeaturedUserCard key={userPubkey} userPubkey={userPubkey} className={classNameLight} />
							))}
						</div>
					</div>
				</section>
			)}
		</div>
	)
}
