/**
 * Host for the one Browse card (`@ui/browse/product-card`) on the product
 * surfaces: `/products` and `/search/products`. It resolves the listing's
 * title, shot, single price row, seller identity and NIP-05 badge, and hands
 * the props-only card a host-supplied "Add to list" row — the card itself
 * reads no profiles, relays or lists.
 */
import { useState } from 'react'
import {
	getProductId,
	getProductImages,
	getProductPrice,
	getProductTitle,
	productStockState,
	type ProductStockState,
} from '@sdk/commerce/discovery'
import { productAddress, productPath } from '@sdk/commerce/products/productUrls'
import type { NDKEvent } from '@platform/web/readContext'
import { copyToClipboard } from '@platform/web/utils/clipboard'
import { getNormalizedProfileDisplayName, getNormalizedProfilePicture, useProfile } from '@platform/web/profiles/profileQuery'
import { Nip05BadgeHost } from '@platform/web/profiles/userCardHosts'
import { materialForPubkey } from '@platform/web/browse/browseProductMap'
import { AddToListMenuItem } from '@platform/web/lists/AddToListMenuItem'
import { ProductCard } from '@ui/browse/product-card'
import { useSelectedPriceLabel } from './PriceDisplayHost'

export interface ProductBrowseCardHostProps {
	product: NDKEvent
	/** The card's real destination; defaults to the listing's canonical product path. */
	href?: string
	/** The seller's profile link; defaults to `/profile/<pubkey>`. */
	sellerHref?: string
	/** Extra classes for the card root. */
	className?: string
}

/** The stock line a card states; an unstated count states nothing. */
function stockNoteFor(stock: ProductStockState): string | undefined {
	if (stock.kind === 'in-stock') return `${stock.quantity} in stock`
	if (stock.kind === 'out-of-stock') return 'out of stock'
	if (stock.kind === 'pre-order') return 'pre-order'
	return undefined
}

export function ProductBrowseCardHost({ product, href, sellerHref, className }: ProductBrowseCardHostProps) {
	const [menuOpen, setMenuOpen] = useState(false)

	const { data: profile } = useProfile(product.pubkey)
	const sellerName = getNormalizedProfileDisplayName(profile?.profile) ?? undefined
	const sellerPicture = getNormalizedProfilePicture(profile?.profile) || undefined

	const priceTag = getProductPrice(product)
	const priceValue = Number.parseFloat(priceTag?.[1] ?? '')
	const currency = priceTag?.[2] || 'SATS'
	const price = useSelectedPriceLabel(priceValue, currency)

	const resolvedHref = href ?? productPath(product)
	const coordinate = productAddress(product.pubkey, getProductId(product))

	return (
		<ProductCard
			id={product.id}
			title={getProductTitle(product)}
			image={getProductImages(product)[0]?.[1]}
			price={Number.isFinite(priceValue) ? priceValue : undefined}
			priceCurrency={currency}
			priceLabel={price?.label}
			priceUnit={price?.unit}
			stockNote={stockNoteFor(productStockState(product))}
			material={materialForPubkey(product.pubkey)}
			seller={product.pubkey.slice(0, 8)}
			sellerPubkey={product.pubkey}
			sellerName={sellerName}
			sellerPicture={sellerPicture}
			nip05Badge={<Nip05BadgeHost pubkey={product.pubkey} showAddress={false} size="sm" />}
			addToListSlot={<AddToListMenuItem coordinate={coordinate} />}
			href={resolvedHref}
			sellerHref={sellerHref ?? `/profile/${product.pubkey}`}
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
