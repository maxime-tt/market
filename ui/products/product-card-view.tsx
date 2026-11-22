import type { ComponentProps, ReactNode } from 'react'
import {
	getProductImages,
	getProductPrice,
	getProductStock,
	getProductTitle,
	getProductVisibility,
	isNSFWProduct,
	isProductInStock,
	type ProductReadEvent,
} from '@sdk/commerce/discovery'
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
	renderImage?: (imageUrl: string, title: string) => ReactNode
	renderPrice?: (priceTag: string[]) => ReactNode
	renderNotice?: ReactNode
	renderSecondaryAction?: ReactNode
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
	const stockTag = getProductStock(product)
	const parsedStock = stockTag ? Number.parseInt(stockTag[1], 10) : undefined
	const stockQuantity = parsedStock !== undefined && Number.isFinite(parsedStock) ? parsedStock : undefined
	const visibility = getProductVisibility(product)?.[1] || 'on-sale'
	const isOutOfStock = visibility !== 'pre-order' && !isProductInStock(product)
	const isNsfw = isNSFWProduct(product)
	const cartAtLimit = stockQuantity !== undefined && cartQuantity >= stockQuantity

	const handleAddClick = (event: React.MouseEvent<HTMLButtonElement>) => {
		event.preventDefault()
		event.stopPropagation()
		onAddToCart()
	}

	// ADR-0043: Arena card — rounded image, title, sats in lime, rounded buttons.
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
							disabled={isOwnProduct || isAddingToCart || visibility === 'hidden' || isOutOfStock}
							className={cn('pp-card__btn', isAddingToCart && 'scale-95 opacity-75')}
						>
							{visibility === 'hidden'
								? 'Not Available'
								: isOutOfStock
									? 'Out of Stock'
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
