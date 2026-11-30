/**
 * Host/binding for the pure `@ui/shared/price-display` view. It supplies the two
 * reads the legacy `src/components/PriceDisplay.tsx` owned — the ui-state selected
 * currency (`@sdk/config/ui` `uiState`, the same store `useStore(uiStore)` read) and
 * the exchange-rate/conversion queries — and renders the view unchanged. The legacy
 * component retired in batch 2 lane D; its last consumer (`src/components/CartItem.tsx`)
 * now imports this host.
 */
import { uiState } from '@sdk/config/ui'
import { isBitcoinCurrency, resolvePriceDisplay } from '@sdk/commerce/products/priceDisplay'
import { useBtcExchangeRates, useCurrencyConversion } from '@platform/web/payments/exchangeRatesQuery'
import { PriceDisplayView } from '@ui/shared/price-display'
import { useSyncExternalStore } from 'react'

interface PriceDisplayHostProps {
	priceValue: number
	originalCurrency: string
	className?: string
	showOriginalPrice?: boolean
	showSatsPrice?: boolean
	showRootCurrency?: boolean
	variant?: 'default' | 'card' | 'hero'
}

/** Stable `useSyncExternalStore` bindings; `uiState` is the same store `useStore(uiStore)` read. */
const subscribeSelectedCurrency = (onStoreChange: () => void) => uiState.subscribe(() => onStoreChange())
const getSelectedCurrency = () => uiState.get().selectedCurrency

/** The loading rule the legacy computed inline; exported so it has one behaviour test. */
export const isPriceDisplayLoading = (originalCurrency: string, ratesLoading: boolean, satsLoading: boolean): boolean =>
	ratesLoading || (!isBitcoinCurrency(originalCurrency) && satsLoading)

/**
 * The price-display read itself: the viewer's selected currency, the BTC rates
 * and the fiat→sats conversion, resolved by the shared `resolvePriceDisplay`.
 * Exported so a surface that renders its own price layout (the Browse card's
 * one-line row) uses the same resolution instead of a second implementation.
 */
export function usePriceDisplay(priceValue: number, originalCurrency: string) {
	const selectedCurrency = useSyncExternalStore(subscribeSelectedCurrency, getSelectedCurrency, () => 'USD')
	const { data: exchangeRates, isLoading: ratesLoading } = useBtcExchangeRates()
	const { data: satsFromFiat, isLoading: satsLoading } = useCurrencyConversion(originalCurrency, priceValue)

	const price = resolvePriceDisplay({ priceValue, originalCurrency, selectedCurrency, exchangeRates, satsFromFiat })
	const isLoading = isPriceDisplayLoading(originalCurrency, ratesLoading, satsLoading)

	return { price, isLoading, selectedCurrency }
}

/**
 * ONE figure for a compact card: the listing's price resolved into the viewer's
 * selected currency (sats, BTC, or a fiat rate from the same exchange-rate read
 * the full price display uses). A listing whose amount or rate cannot be
 * resolved falls back to its own amount and unit — never an invented rate.
 */
export function useSelectedPriceLabel(priceValue?: number, originalCurrency?: string): { label: string; unit: string } | undefined {
	const hasValue = typeof priceValue === 'number' && Number.isFinite(priceValue)
	const { price, selectedCurrency } = usePriceDisplay(hasValue ? priceValue : 0, originalCurrency || 'SATS')
	const { data: exchangeRates } = useBtcExchangeRates()

	if (!hasValue) return undefined

	const sats = price.satsValue
	const sel = selectedCurrency.toUpperCase()

	if (sel === 'SATS' && sats != null) return { label: Math.round(sats).toLocaleString(), unit: 'sats' }
	if (sel === 'BTC' && sats != null) {
		return { label: (sats / 100_000_000).toLocaleString(undefined, { maximumFractionDigits: 8 }), unit: 'BTC' }
	}

	const rate = exchangeRates?.[sel as keyof typeof exchangeRates]
	if (sats != null && rate) {
		return {
			label: ((sats / 100_000_000) * rate).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
			unit: sel,
		}
	}

	return {
		label: priceValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
		unit: (originalCurrency || 'SATS').toUpperCase(),
	}
}

export function PriceDisplayHost({ priceValue, originalCurrency = 'SATS', ...display }: PriceDisplayHostProps) {
	const { price, isLoading, selectedCurrency } = usePriceDisplay(priceValue, originalCurrency)

	return (
		<PriceDisplayView
			{...display}
			priceValue={priceValue}
			originalCurrency={originalCurrency}
			selectedCurrency={selectedCurrency}
			price={price}
			isLoading={isLoading}
		/>
	)
}
