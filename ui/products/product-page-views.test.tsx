import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import {
	AdultContentGate,
	ProductBuyPills,
	ProductFacts,
	ProductNotFoundState,
	ProductPurchasePanel,
	ProductUnreachableState,
	type ProductPurchasePanelProps,
} from './product-page-views'

const base: ProductPurchasePanelProps = {
	visibility: 'on-sale',
	stock: 3,
	productType: { product: 'simple', delivery: 'shipping' },
	quantity: 1,
	onQuantityChange: () => {},
	isOutOfStock: false,
	canAddToCart: true,
	canEdit: false,
	onAddToCart: () => {},
	onEdit: () => {},
}

describe('product page views', () => {
	test('purchase panel renders stock, type, notice, and add-to-cart for buyers', () => {
		const markup = renderToStaticMarkup(<ProductPurchasePanel {...base} notice={<em>curated</em>} />)
		expect(markup).toContain('3 in stock')
		expect(markup).toContain('Simple / Shipping')
		expect(markup).toContain('<em>curated</em>')
		expect(markup).toContain('Add to cart')
		expect(markup).not.toContain('Edit Product')
	})

	test('labels reflect visibility and stock without hiding the control', () => {
		expect(renderToStaticMarkup(<ProductPurchasePanel {...base} visibility="pre-order" />)).toContain('Pre-order')
		expect(renderToStaticMarkup(<ProductPurchasePanel {...base} visibility="hidden" />)).toContain('Not Available')
		expect(renderToStaticMarkup(<ProductPurchasePanel {...base} isOutOfStock />)).toContain('Out of Stock')
	})

	test('owners see edit instead of cart controls; no controls without stock data', () => {
		const owner = renderToStaticMarkup(<ProductPurchasePanel {...base} canAddToCart={false} canEdit />)
		expect(owner).toContain('Edit Product')
		expect(owner).not.toContain('Add to cart')
		expect(renderToStaticMarkup(<ProductPurchasePanel {...base} stock={undefined} />)).not.toContain('Add to cart')
	})

	test('an unstated stock count is stated as such, never as sold out', () => {
		const panel = renderToStaticMarkup(<ProductPurchasePanel {...base} stock={undefined} />)
		expect(panel).toContain('Stock not stated')
		expect(panel).not.toContain('Out of stock')

		const pill = renderToStaticMarkup(<ProductBuyPills visibility="on-sale" stock={undefined} />)
		expect(pill).toContain('Stock not stated')
		expect(pill).not.toContain('Out of stock')
	})

	test('status states link back to the product list through the host link', () => {
		expect(renderToStaticMarkup(<ProductNotFoundState />)).toContain('href="/products"')
		expect(renderToStaticMarkup(<AdultContentGate onEnable={() => {}} />)).toContain('Enable adult content')
	})

	test('ADR-0054: the unreachable state never says "not found"', () => {
		const markup = renderToStaticMarkup(<ProductUnreachableState />)
		expect(markup).toContain('Could not load this listing')
		expect(markup).toContain('The relays that hold it did not answer. Trying again may help.')
		expect(markup).toContain('href="/products"')
		expect(markup.toLowerCase()).not.toContain('not found')
	})
})

describe('product page buy box (ADR-0044)', () => {
	test('buy-box layout leaves stock and type to the pills', () => {
		const markup = renderToStaticMarkup(<ProductPurchasePanel {...base} layout="buy-box" />)
		expect(markup).not.toContain('3 in stock')
		expect(markup).not.toContain('Simple / Shipping')
		expect(markup).toContain('Add to cart')
	})

	test('pills show stock, category and type', () => {
		const markup = renderToStaticMarkup(
			<ProductBuyPills visibility="on-sale" stock={3} productType={{ product: 'simple', delivery: 'physical' }} category="Bitcoin" />,
		)
		expect(markup).toContain('3 in stock')
		expect(markup).toContain('pp-pill--lime')
		expect(markup).toContain('Bitcoin')
		expect(markup).toContain('Simple / Physical')
		expect(renderToStaticMarkup(<ProductBuyPills visibility="on-sale" stock={0} />)).toContain('Out of stock')
		expect(renderToStaticMarkup(<ProductBuyPills visibility="pre-order" stock={0} />)).toContain('Pre-order')
	})

	test('facts name Lightning and Cashu ecash', () => {
		const markup = renderToStaticMarkup(<ProductFacts delivery="Ships from the seller" />)
		expect(markup).toContain('Ships from the seller')
		expect(markup).toContain('Lightning or Cashu ecash')
		expect(markup).toContain('Signed Nostr event')
		expect(renderToStaticMarkup(<ProductFacts />)).not.toContain('Delivery')
	})
})
