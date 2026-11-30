/**
 * The single price line for the one product card (`@ui/browse/product-card`).
 * It resolves the listing's amount into the viewer's selected currency through
 * the shared `useSelectedPriceLabel`, and renders nothing when the listing
 * carries no resolvable price — never an invented "0 sats".
 */
import { useSelectedPriceLabel } from './PriceDisplayHost'

export interface ProductCardPriceHostProps {
	/** The listing's amount, in its own currency. */
	priceValue?: number
	/** The listing's own currency (`price` tag's third element); `SATS`/absent spell as `sats`. */
	originalCurrency?: string
}

export function ProductCardPriceHost({ priceValue, originalCurrency }: ProductCardPriceHostProps) {
	const price = useSelectedPriceLabel(priceValue, originalCurrency)

	if (!price) return null

	return (
		<>
			{price.label} <small className="text-[11px] font-normal text-muted-foreground">{price.unit}</small>
		</>
	)
}
