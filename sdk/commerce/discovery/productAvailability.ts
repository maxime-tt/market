export interface ProductAvailabilityEvent {
	tags: string[][]
}

/**
 * What a listing says about its stock — and, crucially, whether it says
 * anything at all.
 *
 * A listing with no `stock` tag makes no inventory claim. That is NOT
 * `stock: 0`: the seller may simply not track a count. Callers that render a
 * badge need the difference, or they tell a visitor an item is sold out when
 * the seller never said so.
 */
export type ProductStockState =
	| { kind: 'pre-order' }
	| { kind: 'in-stock'; quantity: number }
	| { kind: 'out-of-stock' }
	| { kind: 'not-stated' }

/** The stock claim a listing makes, in one place. */
export function productStockState(event: ProductAvailabilityEvent): ProductStockState {
	const visibility = event.tags.find((tag) => tag[0] === 'visibility')?.[1] || 'on-sale'
	if (visibility === 'pre-order') return { kind: 'pre-order' }

	const stockTag = event.tags.find((tag) => tag[0] === 'stock')
	if (!stockTag) return { kind: 'not-stated' }

	const quantity = Number.parseInt(stockTag[1], 10)
	// Text that is not a number (`unknown`, empty) says nothing usable.
	if (Number.isNaN(quantity)) return { kind: 'not-stated' }
	return quantity > 0 ? { kind: 'in-stock', quantity } : { kind: 'out-of-stock' }
}

/**
 * Whether the listing is available to order.
 *
 * Missing stock data is not treated as zero: a seller who does not state a
 * count makes no sold-out claim, so the listing stays available (the buy
 * surfaces decide separately whether an unstated count may be ordered).
 * Only an explicit non-positive `stock` value is out of stock.
 */
export function isProductInStock(event: ProductAvailabilityEvent): boolean {
	return productStockState(event).kind !== 'out-of-stock'
}