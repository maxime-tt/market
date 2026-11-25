import type { ComponentProps, ReactNode } from 'react'
import { useState } from 'react'
import {
	getProductImages,
	getProductPrice,
	getProductTitle,
	getProductVisibility,
	isNSFWProduct,
	productStockState,
	type ProductReadEvent,
} from '@sdk/commerce/discovery'
import { isSafeMediaSrc } from '@sdk/commerce/storefront/storefrontPage'
import { UiImage } from '../provider/UiProvider'
import { cn } from '../utils/cn'

export type ProductCardViewEvent = ProductReadEvent & { id: string }

export interface ProductCardViewProps extends Omit<ComponentProps<'div'>, 'children'> {
	product: ProductCardViewEvent
	isOwnProduct: boolean
	isInCart: boolean
	cartQuantity: number
	isAddingToCart: boolean
	showConfirmation: boolean
	onAddToCart: () => void
	/** The seller's resolved display name — shown as the frosted chip over the shot. Omit and no chip renders. */
	sellerName?: string
	/** The seller's resolved profile picture; the tinted initial disc is the fallback. */
	sellerPicture?: string | null
	renderImage?: (imageUrl: string, title: string) => ReactNode
	renderPrice?: (priceTag: string[]) => ReactNode
	renderNotice?: ReactNode
	renderSecondaryAction?: ReactNode
}

/**
 * The seller, on a frosted strip over the bottom of the shot — the storefront
 * pinboard's chip (`ZineBlocks`' SellerChip) in the card's own class vocabulary.
 */
function ProductCardSellerChip({ name, picture }: { name: string; picture?: string | null }) {
	const [broken, setBroken] = useState(false)
	const label = name.trim() || 'Seller'
	const showPicture = !!picture && isSafeMediaSrc(picture) && !broken
	return (
		<span className="pp-card__who" data-testid="product-card-seller-chip">
			{showPicture ? (
				<img
					className="pp-card__who-av"
					src={picture}
					alt=""
					loading="lazy"
					decoding="async"
					referrerPolicy="no-referrer"
					onError={() => setBroken(true)}
				/>
			) : (
				<span className="pp-card__who-av pp-card__who-in" aria-hidden="true">
					{label.charAt(0).toUpperCase()}
				</span>
			)}
			<span className="pp-card__who-n">{label}</span>
		</span>
	)
}

/** Product presentation from SDK read data; app behavior is provided through props. */
export function ProductCardView({
	product,
	isOwnProduct,
	isInCart,
	cartQuantity,
	isAddingToCart,
	showConfirmation,
	onAddToCart,
	sellerName,
	sellerPicture,
	renderImage,
	renderPrice,
	renderNotice,
	renderSecondaryAction,
	className,
	...props
}: ProductCardViewProps) {
	const title = getProductTitle(product)
	const imageUrl = getProductImages(product)[0]?.[1]
	const priceTag = getProductPrice(product)
	const stockState = productStockState(product)
	const stockQuantity = stockState.kind === 'in-stock' ? stockState.quantity : undefined
	const visibility = getProductVisibility(product)?.[1] || 'on-sale'
	const isOutOfStock = stockState.kind === 'out-of-stock'
	// No stock tag is not `stock: 0`: the card states the absence and leaves the
	// item unpurchasable until the seller provides a count.
	const canOrder = stockState.kind === 'in-stock' || stockState.kind === 'pre-order'
	const isNsfw = isNSFWProduct(product)
	const cartAtLimit = stockQuantity !== undefined && cartQuantity >= stockQuantity

	const handleAddClick = (event: React.MouseEvent<HTMLButtonElement>) => {
		event.preventDefault()
		event.stopPropagation()
		onAddToCart()
	}

	// ADR-0044 + the zine pinboard: the polaroid card — paper frame, serif title,
	// mono price row, frosted seller chip, ink/lime action pill.
	return (
		<div className={cn('pp-card h-full', className)} {...props}>
			<div className="pp-card__media">
				{imageUrl ? (
					(renderImage?.(imageUrl, title) ?? <UiImage src={imageUrl} alt={title} className="h-full w-full object-cover" />)
				) : (
					<div className="flex h-full w-full items-center justify-center text-sm text-text-mid">No image</div>
				)}
				{isNsfw && (
					<div className="absolute top-2 left-2 rounded bg-warning px-1.5 py-0.5 text-[10px] font-bold text-warning-foreground">NSFW</div>
				)}
				{sellerName ? <ProductCardSellerChip name={sellerName} picture={sellerPicture} /> : null}
				{renderNotice}
			</div>

			<div className="pp-card__body">
				<h2 className="pp-card__title">{title}</h2>

				<div className="pp-card__row">
					{priceTag &&
						(renderPrice?.(priceTag) ?? (
							<span className="pp-price-card__sats">
								{priceTag[1]} {priceTag[2] || 'SATS'}
							</span>
						))}
					{visibility === 'pre-order' ? (
						<span className="pp-card__stock pp-card__stock--pre">Pre-order</span>
					) : isOutOfStock ? (
						<span className="pp-card__stock pp-card__stock--out">Out of stock</span>
					) : stockQuantity !== undefined ? (
						<span className="pp-card__stock">{stockQuantity} in stock</span>
					) : null}
				</div>

				<div className="flex-grow" />

				<div className="pp-card__actions">
					{isOwnProduct ? (
						<button type="button" disabled className="pp-card__btn">
							Your Product
						</button>
					) : isInCart ? (
						<>
							<span className="pp-card__qty">{cartQuantity}</span>
							<button
								type="button"
								onClick={handleAddClick}
								disabled={isAddingToCart || visibility === 'hidden' || cartAtLimit}
								className="pp-card__btn"
							>
								{isAddingToCart ? 'Adding...' : showConfirmation ? 'Added' : cartAtLimit ? 'Max' : 'Add'}
							</button>
						</>
					) : (
						<button
							type="button"
							onClick={handleAddClick}
							disabled={isOwnProduct || isAddingToCart || visibility === 'hidden' || !canOrder}
							className={cn('pp-card__btn', isAddingToCart && 'scale-95 opacity-75')}
						>
							{visibility === 'hidden'
								? 'Not Available'
								: isOutOfStock
									? 'Out of Stock'
									: !canOrder
										? 'Stock not stated'
										: showConfirmation
										? 'Added!'
										: isAddingToCart
											? 'Adding...'
											: visibility === 'pre-order'
												? 'Pre-order'
												: 'Add to Cart'}
						</button>
					)}
					{renderSecondaryAction}
				</div>
			</div>
		</div>
	)
}
