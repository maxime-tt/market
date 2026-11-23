import { isBitcoinCurrency, type PriceDisplayResolution } from '@sdk/commerce/products/priceDisplay'

export interface PriceDisplayViewProps {
	priceValue: number
	originalCurrency: string
	selectedCurrency: string
	price: PriceDisplayResolution
	isLoading: boolean
	className?: string
	showOriginalPrice?: boolean
	showSatsPrice?: boolean
	showRootCurrency?: boolean
	/**
	 * ADR-0044: `card` is one line (sats, then ≈ fiat) for product cards;
	 * `hero` is the large sats figure on the product page. Default is unchanged.
	 */
	variant?: 'default' | 'card' | 'hero'
}

const twoDecimals = { minimumFractionDigits: 2, maximumFractionDigits: 2 }

function formatSecondaryPrice(priceValue: number, originalCurrency: string, price: PriceDisplayResolution): string {
	if (!price.isBitcoinCurrency) return `${priceValue.toLocaleString(undefined, twoDecimals)} ${originalCurrency}`
	if (price.fiatValue) return `${price.fiatValue.value.toLocaleString(undefined, twoDecimals)} ${price.fiatValue.currency}`
	const digits = originalCurrency.toLowerCase() === 'btc' ? 8 : 0
	return `${priceValue.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${originalCurrency}`
}

export function PriceDisplayView({
	priceValue,
	originalCurrency,
	selectedCurrency,
	price,
	isLoading,
	className = '',
	showOriginalPrice = true,
	showSatsPrice = true,
	showRootCurrency = false,
	variant = 'default',
}: PriceDisplayViewProps) {
	// ADR-0044: a sats or BTC price needs no exchange rate, so the card and hero
	// show it straight away and only the fiat line waits for the rates.
	if (isLoading && variant !== 'default' && isBitcoinCurrency(originalCurrency)) {
		const sats = Math.round(originalCurrency.toUpperCase() === 'BTC' ? priceValue * 100_000_000 : priceValue).toLocaleString()
		// The skeleton sits inside the fiat line's own element, so the line is
		// as tall before the rates arrive as after (ADR-0048: the server-rendered
		// first paint must not shift when the ≈ fiat line fills in).
		const fiatSkeleton = <span className="inline-block animate-pulse bg-surface-hover h-3 w-14 rounded align-middle" />
		if (variant === 'card') {
			return (
				<div className={`pp-price-card ${className}`} data-testid="price-display">
					<span className="pp-price-card__sats">{sats} sats</span>
					{showOriginalPrice && (
						<span className="pp-price-card__fiat" aria-hidden="true">
							{fiatSkeleton}
						</span>
					)}
				</div>
			)
		}
		return (
			<div className={`pp-price-hero ${className}`} data-testid="price-display">
				<p className="pp-price-hero__sats">
					{sats}
					<span className="pp-price-hero__unit">sats</span>
				</p>
				{showOriginalPrice && (
					<p className="pp-price-hero__fiat" aria-hidden="true">
						{fiatSkeleton}
					</p>
				)}
			</div>
		)
	}

	if (isLoading) {
		return (
			<div className={`flex flex-col gap-1 ${className}`}>
				<div className="animate-pulse bg-surface-hover h-4 w-16 rounded"></div>
				<div className="animate-pulse bg-surface-hover h-3 w-12 rounded"></div>
			</div>
		)
	}

	if (variant !== 'default') {
		const sats = price.satsValue ? Math.round(price.satsValue).toLocaleString() : undefined
		const secondary = formatSecondaryPrice(priceValue, originalCurrency, price)
		const showSecondary = showOriginalPrice && (!sats || !secondary.endsWith(' SATS'))
		if (variant === 'card') {
			return (
				<div className={`pp-price-card ${className}`} data-testid="price-display">
					{sats && <span className="pp-price-card__sats">{sats} sats</span>}
					{showSecondary && <span className="pp-price-card__fiat">≈ {secondary}</span>}
				</div>
			)
		}
		return (
			<div className={`pp-price-hero ${className}`} data-testid="price-display">
				{sats && (
					<p className="pp-price-hero__sats">
						{sats}
						<span className="pp-price-hero__unit">sats</span>
					</p>
				)}
				{showSecondary && <p className="pp-price-hero__fiat">≈ {secondary}</p>}
				{showRootCurrency && !price.isBitcoinCurrency && <p className="pp-label">Listed in {originalCurrency}</p>}
			</div>
		)
	}

	return (
		<div className={`flex flex-col gap-1 ${className}`}>
			{showRootCurrency && (
				<div className="flex items-center gap-2 mb-1">
					<span className="text-xs font-medium text-text-mid uppercase tracking-wide">Listed in {originalCurrency}</span>
					<div className="h-1 w-1 bg-surface-hover rounded-full"></div>
					<span className="text-xs text-text-mid">{price.isBitcoinCurrency ? 'Bitcoin' : `Fiat currency: ${selectedCurrency}`}</span>
				</div>
			)}

			{showSatsPrice && price.satsValue && <p className="text-md font-bold">{Math.round(price.satsValue).toLocaleString()} sats</p>}

			{showOriginalPrice && <p className="text-sm text-text-mid">{formatSecondaryPrice(priceValue, originalCurrency, price)}</p>}
		</div>
	)
}
