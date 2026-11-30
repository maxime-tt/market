/**
 * Host for the one Browse card (`@ui/browse/product-card`) on the product
 * surfaces: `/products` and `/search/products`. It resolves the listing's
 * title, shot, single resolved price line, seller identity and NIP-05 badge,
 * and hands the props-only card a host-supplied "Add to list" row — the card
 * itself reads no profiles, relays or lists.
 */
import { useState } from 'react'
import {
	getProductId,
	getProductImages,
	getProductPrice,
	getProductTitle,
} from '@sdk/commerce/discovery'
import { productAddress, productPath } from '@sdk/commerce/products/productUrls'
import type { NDKEvent } from '@platform/web/readContext'
import { copyToClipboard } from '@platform/web/utils/clipboard'
import { materialForPubkey } from '@platform/web/browse/browseProductMap'
import { AddToListMenuItem } from '@platform/web/lists/AddToListMenuItem'
import { ProductCard } from '@ui/browse/product-card'
import { ProductCardIdentityHost } from './ProductCardIdentityHost'
import { ProductCardPriceHost } from './ProductCardPriceHost'

export interface ProductBrowseCardHostProps {
	product: NDKEvent
	/** The card's real destination; defaults to the listing's canonical product path. */
	href?: string
	/** The seller's profile link; defaults to `/profile/<pubkey>`. */
	sellerHref?: string
	/** Extra classes for the card root. */
	className?: string
}

export function ProductBrowseCardHost({ product, href, sellerHref, className }: ProductBrowseCardHostProps) {
	const [menuOpen, setMenuOpen] = useState(false)

	const priceTag = getProductPrice(product)
	const priceValue = Number.parseFloat(priceTag?.[1] ?? '')
	const currency = priceTag?.[2] || 'SATS'

	const resolvedHref = href ?? productPath(product)
	const resolvedSellerHref = sellerHref ?? `/profile/${product.pubkey}`
	const coordinate = productAddress(product.pubkey, getProductId(product))

	return (
		<ProductCard
			id={product.id}
			title={getProductTitle(product)}
			image={getProductImages(product)[0]?.[1]}
			material={materialForPubkey(product.pubkey)}
			identity={<ProductCardIdentityHost pubkey={product.pubkey} sellerHref={resolvedSellerHref} />}
			price={<ProductCardPriceHost priceValue={Number.isFinite(priceValue) ? priceValue : undefined} originalCurrency={currency} />}
			addToListSlot={<AddToListMenuItem coordinate={coordinate} />}
			href={resolvedHref}
			menuOpen={menuOpen}
			onThreeDots={() => setMenuOpen((open) => !open)}
			onCopyLink={() => {
				void copyToClipboard(new URL(resolvedHref, window.location.origin).toString())
				setMenuOpen(false)
			}}
			className={className}
		/>
	)
}
