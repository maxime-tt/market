import { ARENA_AUCTION_CREATE_KIND } from '../auctions/constants'

/**
 * NIP-51 bookmark set — the single kind that carries a market list, public or private (D1).
 * Addressable, so the `d` discriminates lists and every write replaces the previous version.
 */
export const LIST_KIND = 30003

/**
 * The `l` marker on a public list. It is BOTH the read filter (`#l`) and the
 * public/private discriminator (D9): the `d` is random (D2) and reveals nothing,
 * so the marker is what tells our lists apart from a foreign 30003 bookmark set (R4).
 */
export const LIST_MARKER = 'market_list'

/** The `l` marker on a private list. Same role as {@link LIST_MARKER}. */
export const LIST_PRIVATE_MARKER = 'market_list_private'

/** Item kind: a NIP-99 product listing (D3). */
export const LIST_PRODUCT_KIND = 30402

/**
 * Item kind: an arena auction lot (D3). Sourced from the arena series — never a literal —
 * so a lot's coordinate is `1440:<seller>:<d>` (ADR-0050 / R5).
 */
export const LIST_AUCTION_KIND = ARENA_AUCTION_CREATE_KIND

/** The only item kinds a v1 list may carry. */
export const LIST_ITEM_KINDS = [LIST_PRODUCT_KIND, LIST_AUCTION_KIND] as const

/** A list is either public (items in `tags`) or private (metadata + items NIP-44-encrypted to self). */
export type ListVisibility = 'public' | 'private'

/** The `l` marker a list of the given class carries. */
export function listMarkerFor(visibility: ListVisibility): string {
	return visibility === 'private' ? LIST_PRIVATE_MARKER : LIST_MARKER
}

/** The class a marker denotes, or null for a marker we do not own (a foreign 30003 bookmark set). */
export function listVisibilityForMarker(marker: string | undefined): ListVisibility | null {
	if (marker === LIST_MARKER) return 'public'
	if (marker === LIST_PRIVATE_MARKER) return 'private'
	return null
}

/**
 * D2: the `d` is a random string for BOTH classes and reveals nothing about the contents.
 * Never derive it from a title, slug or prefix. Cosmetic only — addressability needs *a* value,
 * not a meaningful one.
 */
export function createListId(): string {
	return crypto.randomUUID()
}
