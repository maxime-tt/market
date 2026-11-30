/**
 * Host for the one product card (`@ui/browse/product-card`) on the surfaces
 * that are not Browse search: the storefront grids (ProductGrid / ProductRow /
 * FeaturedProduct), featured sections, orders previews, collections, the
 * category route and seller-profile grids. It resolves the listing's title,
 * shot, single resolved price line and seller identity, seeds the product
 * cache on navigation, and marks test-listed items. The card itself reads no
 * profiles, relays or carts.
 */
import { productPath } from '@sdk/commerce/products/productUrls'
import { uiActions } from '@platform/web/app/uiStore'
import { productQueryOptions } from './productQuery'
import { getProductImages, getProductPrice, getProductTitle } from '@sdk/commerce/discovery'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { getItemTestLabelCoordinate } from '@sdk/config/testLabelFilters'
import { TestListingNoticeHost } from '@platform/web/config/testListingNoticeHost'
import { materialForPubkey } from '@platform/web/browse/browseProductMap'
import type { NDKEvent } from '@platform/web/readContext'
import { ProductCard } from '@ui/browse/product-card'
import { ProductCardIdentityHost } from './ProductCardIdentityHost'
import { ProductCardPriceHost } from './ProductCardPriceHost'

export interface ProductCardHostProps extends React.HTMLAttributes<HTMLDivElement> {
	product: NDKEvent
}

export function ProductCardHost({ product, className }: ProductCardHostProps) {
	const location = useLocation()
	const queryClient = useQueryClient()

	const priceTag = getProductPrice(product)
	const priceValue = Number.parseFloat(priceTag?.[1] ?? '')
	const currency = priceTag?.[2] || 'SATS'

	// ADR-0009: coordinate used by the test-listing indicator. Cards normally
	// only carry test-labeled items when the viewer revealed them or is on the
	// seller's profile, so the marker explains what they are looking at.
	const testLabelCoordinate = getItemTestLabelCoordinate(product)

	const handleProductClick = () => {
		// Seed the product details cache so the product page can render immediately on navigation.
		queryClient.setQueryData(productQueryOptions(product.id).queryKey, product)

		// Store the current path as the source path
		// This will also store it as originalResultsPath if not already set
		uiActions.setProductSourcePath(location.pathname)
	}

	return (
		<ProductCard
			id={product.id}
			title={getProductTitle(product)}
			image={getProductImages(product)[0]?.[1]}
			material={materialForPubkey(product.pubkey)}
			identity={<ProductCardIdentityHost pubkey={product.pubkey} />}
			price={<ProductCardPriceHost priceValue={Number.isFinite(priceValue) ? priceValue : undefined} originalCurrency={currency} />}
			href={productPath(product)}
			onSelect={handleProductClick}
			notice={
				testLabelCoordinate ? (
					<TestListingNoticeHost coordinate={testLabelCoordinate} variant="icon" className="absolute top-2 right-2" />
				) : null
			}
			className={className}
		/>
	)
}
