import type { Result } from '../../core/result'
import { failure, success } from '../../core/result'

export type ListMembershipError = 'already-listed' | 'not-listed' | 'out-of-range'

/**
 * Append an item to a list, preserving order. An item already on the list is a no-op
 * failure — membership is a set of coordinates, never a multiset (they dedup).
 */
export function addItem(items: readonly string[], item: string): Result<string[], ListMembershipError> {
	return items.includes(item) ? failure('already-listed') : success([...items, item])
}

/** Remove an item; an item not on the list is a no-op failure. */
export function removeItem(items: readonly string[], item: string): Result<string[], ListMembershipError> {
	return items.includes(item) ? success(items.filter((existing) => existing !== item)) : failure('not-listed')
}

/** Move the item at `from` to sit at index `to`, keeping every other item's relative order. */
export function reorderItems(items: readonly string[], from: number, to: number): Result<string[], ListMembershipError> {
	if (from < 0 || from >= items.length || to < 0 || to >= items.length) return failure('out-of-range')
	const next = [...items]
	const [moved] = next.splice(from, 1)
	next.splice(to, 0, moved)
	return success(next)
}
