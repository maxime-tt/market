import type { ReactNode } from 'react'
import { getProductImages, getProductPrice, getProductTitle, type ProductReadEvent } from '@sdk/commerce/discovery'
import { ProductCard, type ProductCardProps } from '@ui/browse/product-card'

/**
 * Literal props for the one product card (`@ui/browse/product-card`).
 *
 * The card is presentational: hosts resolve the seller identity cluster and the
 * single price line. The harness has no profile or exchange-rate reads, so it
 * renders the same two nodes from literals — exactly the shape a host passes.
 */

/** The seller cluster: avatar disc + display name (the card's `identity` node). */
export function DemoIdentity({ name, tint = 0 }: { name: string; tint?: number }) {
	return (
		<span className="zn-id">
			<span className="zn-id-d" data-tint={tint} aria-hidden="true" />
			<span className="zn-id-n">{name}</span>
		</span>
	)
}

/** The single resolved price line (the card's `price` node). */
export function DemoPrice({ sats }: { sats: number }) {
	return (
		<>
			{sats.toLocaleString('en-GB')} <small className="text-[11px] font-normal text-muted-foreground">sats</small>
		</>
	)
}

/** A literal props-only card built from a product event — what a host wires. */
export function DemoCard({ product, ...props }: { product: ProductReadEvent } & Partial<ProductCardProps>): ReactNode {
	const price = getProductPrice(product)
	const amount = price ? Number.parseFloat(price[1]) : Number.NaN
	return (
		<ProductCard
			id={product.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''}
			title={getProductTitle(product)}
			image={getProductImages(product)[0]?.[1]}
			identity={<DemoIdentity name="atelier-norte" />}
			price={Number.isFinite(amount) ? <DemoPrice sats={amount} /> : undefined}
			{...props}
		/>
	)
}
