import { AlertTriangle, Edit, Minus, Plus } from 'lucide-react'
import type { ReactNode } from 'react'
import { Badge } from '../primitives/badge'
import { Button } from '../primitives/button'
import { Input } from '../primitives/input'
import { UiLink } from '../provider/UiProvider'
import { EmptyState } from '../shared/empty-state'
import { ErrorState } from '../shared/error-state'
import { LoadingState } from '../shared/loading-state'

const BACK_TO_PRODUCTS = '/products'

function BackToProductsLink() {
	return (
		<UiLink href={BACK_TO_PRODUCTS} className="inline-flex">
			<Button variant="outline">Back to products</Button>
		</UiLink>
	)
}

export function ProductLoadingState() {
	return <LoadingState label="Loading product…" className="h-[50vh] px-4" />
}

export function ProductLoadErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
	return (
		<div className="flex h-[50vh] flex-col items-center justify-center gap-4 px-4 text-center">
			<ErrorState title="Still loading product" message={message} onRetry={onRetry} retryLabel="Retry" />
			<BackToProductsLink />
		</div>
	)
}

export function ProductNotFoundState() {
	return (
		<EmptyState
			title="Product Not Found"
			description="The product you're looking for doesn't exist (or hasn't propagated to relays yet)."
			action={<BackToProductsLink />}
			className="h-[50vh]"
		/>
	)
}

/**
 * ADR-0054 D5: the index knew the listing but the relays holding it did not
 * answer, and the scans failed too. This is NOT "not found"; the copy must
 * never say so.
 */
export function ProductUnreachableState({ onRetry }: { onRetry?: () => void }) {
	return (
		<EmptyState
			title="Could not load this listing"
			description="The relays that hold it did not answer. Trying again may help."
			action={
				<div className="flex flex-wrap items-center justify-center gap-2">
					{onRetry && (
						<Button variant="secondary" onClick={onRetry}>
							Try again
						</Button>
					)}
					<BackToProductsLink />
				</div>
			}
			className="h-[50vh]"
		/>
	)
}

export function AdultContentGate({ onEnable }: { onEnable: () => void }) {
	return (
		<div className="flex h-[50vh] flex-col items-center justify-center gap-4 px-4 text-center">
			<AlertTriangle className="h-16 w-16 text-warning" />
			<h1 className="text-2xl font-bold">Adult Content</h1>
			<p className="max-w-md text-text-mid">
				This product contains adult or sensitive content. To view it, you need to enable adult content viewing in your settings.
			</p>
			<div className="flex gap-3">
				<BackToProductsLink />
				<Button onClick={onEnable} className="bg-warning hover:bg-warning/90">
					Enable adult content
				</Button>
			</div>
		</div>
	)
}

export type ProductPageVisibility = 'on-sale' | 'pre-order' | 'hidden' | (string & {})

export interface ProductPurchasePanelProps {
	visibility: ProductPageVisibility
	stock: number | undefined
	productType?: { product: string; delivery: string } | null
	quantity: number
	onQuantityChange: (quantity: number) => void
	isOutOfStock: boolean
	canAddToCart: boolean
	canEdit: boolean
	onAddToCart: () => void
	onEdit: () => void
	/** Host-rendered notice shown under the stock badge (e.g. curation labels). */
	notice?: ReactNode
	/**
	 * ADR-0044: `buy-box` leaves out the stock badge and type line (the page
	 * shows them as `ProductBuyPills`) and gives Add to cart the full row.
	 */
	layout?: 'classic' | 'buy-box'
}

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)

function addToCartLabel(visibility: ProductPageVisibility, isOutOfStock: boolean): string {
	if (visibility === 'hidden') return 'Not Available'
	if (isOutOfStock) return 'Out of Stock'
	if (visibility === 'pre-order') return 'Pre-order'
	return 'Add to cart'
}

/** Stock, product type, and cart/edit controls. Cart mutation and navigation stay with the host. */
export function ProductPurchasePanel({
	visibility,
	stock,
	productType,
	quantity,
	onQuantityChange,
	isOutOfStock,
	canAddToCart,
	canEdit,
	onAddToCart,
	onEdit,
	notice,
	layout = 'classic',
}: ProductPurchasePanelProps) {
	const showType = productType?.product === 'simple' || productType?.product === 'variable'
	const buyBox = layout === 'buy-box'

	return (
		<>
			{buyBox ? null : visibility === 'pre-order' ? (
				<Badge className="bg-info">Pre-order</Badge>
			) : stock === undefined ? (
				// No stock tag is not `stock: 0`: state the absence rather than
				// telling a visitor the item sold out.
				<Badge>Stock not stated</Badge>
			) : (
				<Badge>{stock > 0 ? `${stock} in stock` : 'Out of stock'}</Badge>
			)}

			{notice}

			{!buyBox && showType && productType && (
				<div>
					{capitalize(productType.product)} / {capitalize(productType.delivery)}
				</div>
			)}

			{stock !== undefined && (
				<div className={buyBox ? 'flex flex-wrap items-center gap-3' : 'flex items-center gap-4'}>
					{canAddToCart && (
						<div className={buyBox ? 'flex flex-1 flex-wrap items-center gap-3' : 'flex flex-wrap items-center gap-2'}>
							<div className="flex flex-shrink-0 items-center gap-2">
								<Button
									variant="outline"
									className="border-border-strong bg-transparent rounded-full text-text-high hover:text-fill-ink hover:border-fill-ink"
									size="icon"
									onClick={() => onQuantityChange(Math.max(1, quantity - 1))}
									disabled={quantity <= 1}
									aria-label="Decrease quantity"
								>
									<Minus className="h-6 w-6" />
								</Button>
								<Input
									className="bg-surface-sunken border-border-strong rounded-full w-14 font-medium text-text-high text-center"
									value={quantity}
									onChange={(event) => {
										const value = parseInt(event.target.value)
										if (!isNaN(value) && value > 0 && value <= (stock || Infinity)) onQuantityChange(value)
									}}
									min={1}
									max={stock}
									type="number"
									aria-label="Quantity"
								/>
								<Button
									variant="outline"
									className="border-border-strong bg-transparent rounded-full text-text-high hover:text-fill-ink hover:border-fill-ink"
									size="icon"
									onClick={() => onQuantityChange(Math.min(stock || quantity + 1, quantity + 1))}
									disabled={quantity >= (stock || quantity)}
									aria-label="Increase quantity"
								>
									<Plus className="h-6 w-6" />
								</Button>
							</div>
							<Button
								variant="secondary"
								className={
									buyBox
										? 'bg-fill-ink hover:bg-fill-ink-hover px-6 h-12 flex-1 min-w-[10rem] rounded-full font-semibold text-on-fill-ink text-sm'
										: 'bg-fill-ink hover:bg-fill-ink-hover px-6 rounded-full font-semibold text-on-fill-ink text-xs tracking-[0.06em]'
								}
								onClick={onAddToCart}
								disabled={isOutOfStock || visibility === 'hidden'}
							>
								{addToCartLabel(visibility, isOutOfStock)}
							</Button>
						</div>
					)}
					{canEdit && (
						<Button variant="secondary" onClick={onEdit} className="flex items-center gap-2 rounded-full">
							<Edit className="h-5 w-5" />
							<span>Edit Product</span>
						</Button>
					)}
				</div>
			)}
		</>
	)
}

export interface ProductBuyPillsProps {
	visibility: ProductPageVisibility
	stock: number | undefined
	productType?: { product: string; delivery: string } | null
	category?: string
}

/** ADR-0044: stock, category and type as small pills at the top of the buy card. */
export function ProductBuyPills({ visibility, stock, productType, category }: ProductBuyPillsProps) {
	const showType = productType?.product === 'simple' || productType?.product === 'variable'
	const stockLabel =
		visibility === 'pre-order'
			? 'Pre-order'
			: stock === undefined
				? 'Stock not stated'
				: stock > 0
					? `${stock} in stock`
					: 'Out of stock'
	const inStock = visibility === 'pre-order' || (stock !== undefined && stock > 0)
	return (
		<div className="pp-pills" data-testid="product-buy-pills">
			<span className={inStock ? 'pp-pill pp-pill--lime' : 'pp-pill'}>{stockLabel}</span>
			{category && <span className="pp-pill">{category}</span>}
			{showType && productType && (
				<span className="pp-pill">
					{capitalize(productType.product)} / {capitalize(productType.delivery)}
				</span>
			)}
		</div>
	)
}

export interface ProductFactsProps {
	/** e.g. "Physical, from the seller" or "Digital delivery". */
	delivery?: string
}

/** ADR-0044: how buying works, in three short lines. */
export function ProductFacts({ delivery }: ProductFactsProps) {
	return (
		<dl className="pp-facts" data-testid="product-facts">
			{delivery && (
				<div>
					<dt>Delivery</dt>
					<dd>{delivery}</dd>
				</div>
			)}
			<div>
				<dt>Pay with</dt>
				<dd>Lightning or Cashu ecash</dd>
			</div>
			<div>
				<dt>Listing</dt>
				<dd>Signed Nostr event</dd>
			</div>
		</dl>
	)
}
