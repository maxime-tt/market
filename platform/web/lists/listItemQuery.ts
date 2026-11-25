/**
 * `platform/web/lists/listItemQuery.ts` — resolve a list's item coordinates into display models.
 *
 * A list stores addresses (`30402:<seller>:<d>` products, `1440:<seller>:<d>` arena lots), not the
 * items themselves, so a surface that renders membership must resolve each one (R9). Products are
 * resolved through the shared product read; an unresolvable product is reported as `missing`, never
 * rendered as a broken card. Arena lots are labelled from the coordinate alone — this file does not
 * claim a lot exists, only what the list points at (its link goes to the lot address that
 * coordinate names).
 */
import { LIST_AUCTION_KIND, LIST_PRODUCT_KIND } from '@sdk/commerce/lists'
import { lotHref } from '@sdk/commerce/auctions/arena'
import { productPath } from '@sdk/commerce/products/productUrls'
import type { ListEditorItemModel } from '@ui/lists'
import { getProductImages, getProductTitle, productByATagQueryOptions } from '@platform/web/products/productQuery'
import { useQueries } from '@tanstack/react-query'

interface ParsedCoordinate {
	kind: number
	author: string
	dTag: string
}

/** Split `kind:author:d`; `null` when the string is not a three-part coordinate. */
function parseCoordinate(coordinate: string): ParsedCoordinate | null {
	const parts = coordinate.split(':')
	if (parts.length !== 3) return null
	const [kindRaw, author, dTag] = parts
	const kind = Number(kindRaw)
	if (!Number.isInteger(kind) || !author || !dTag) return null
	return { kind, author, dTag }
}

/**
 * Resolve the coordinates in a list to editor items. Product coordinates are read through
 * `productByATagQueryOptions`; a coordinate we cannot place is `missing`, and a product still in
 * flight is `loading`, so no row flashes "unavailable" before the read answers.
 */
export function useListItemModels(items: readonly string[]): ListEditorItemModel[] {
	const productTargets = items
		.map((coordinate) => ({ coordinate, parsed: parseCoordinate(coordinate) }))
		.filter((entry): entry is { coordinate: string; parsed: ParsedCoordinate } => entry.parsed?.kind === LIST_PRODUCT_KIND)

	const productResults = useQueries({
		queries: productTargets.map((entry) => productByATagQueryOptions(entry.parsed.author, entry.parsed.dTag)),
	})

	const productByCoordinate = new Map(productTargets.map((entry, index) => [entry.coordinate, productResults[index]]))

	return items.map((coordinate): ListEditorItemModel => {
		const parsed = parseCoordinate(coordinate)
		if (!parsed) return { coordinate, title: '', status: 'missing' }

		if (parsed.kind === LIST_PRODUCT_KIND) {
			const result = productByCoordinate.get(coordinate)
			if (!result || result.isLoading) return { coordinate, title: '', status: 'loading' }
			if (!result.data) return { coordinate, title: '', status: 'missing' }
			return {
				coordinate,
				title: getProductTitle(result.data),
				subtitle: 'Product',
				status: 'ready',
				imageUrl: getProductImages(result.data)[0]?.[1],
				href: productPath(result.data),
			}
		}

		if (parsed.kind === LIST_AUCTION_KIND) {
			return {
				coordinate,
				title: 'Auction lot',
				subtitle: `${parsed.author.slice(0, 8)}… / ${parsed.dTag}`,
				status: 'ready',
				href: lotHref(parsed.dTag, parsed.author),
			}
		}

		return { coordinate, title: '', status: 'missing' }
	})
}
