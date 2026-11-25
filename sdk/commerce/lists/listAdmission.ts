import type { NostrEventLike } from '../../core/nostr/eventLike'
import type { Result } from '../../core/result'
import { failure, success } from '../../core/result'
import { LIST_ITEM_KINDS, LIST_KIND, listVisibilityForMarker, type ListVisibility } from './listConstants'
import { readListId, readListMarker, readPublicListItems } from './listEvent'

/**
 * The admission gate for list items and list events (AGENTS "Event Validation Before
 * Surfacing"). This module is the single definition of a valid list; a surface applies
 * it BEFORE rendering a list or resolving one of its items, and every rejection names
 * the constraint that failed.
 */

/** Plausible `d` bounds: our random ids are 36 chars; wide enough for other NIP-51 clients' ids. */
export const LIST_ID_MIN_LENGTH = 8
export const LIST_ID_MAX_LENGTH = 128

export type ListItemRejectionReason = 'unknown-item-kind' | 'malformed-coordinate' | 'invalid-author' | 'missing-d'

export interface ListItemRejection {
	item: string
	reason: ListItemRejectionReason
}

/**
 * Admit one item coordinate. A valid item is `30402:<hex-pubkey>:<d>` (product) or
 * `1440:<hex-pubkey>:<d>` (an arena lot — a regular kind whose `a` value is resolved by
 * author + `#d`, ADR-0050 / R5), never a bare event id.
 */
export function admitListItem(item: string): Result<string, ListItemRejection> {
	const parts = item.split(':')
	if (parts.length !== 3) return failure({ item, reason: 'malformed-coordinate' })
	const [kind, author, dTag] = parts
	if (!/^\d+$/.test(kind)) return failure({ item, reason: 'malformed-coordinate' })
	if (!(LIST_ITEM_KINDS as readonly number[]).includes(Number(kind))) return failure({ item, reason: 'unknown-item-kind' })
	if (!/^[0-9a-f]{64}$/i.test(author)) return failure({ item, reason: 'invalid-author' })
	if (!dTag) return failure({ item, reason: 'missing-d' })
	return success(item)
}

/**
 * Partition item coordinates into the admitted ones and the rejected ones, each with its
 * failing constraint (R9: an unresolvable item is skipped with a notice, never rendered
 * as a broken card, and never takes the whole list down with it).
 */
export function admitListItems(items: readonly string[]): { accepted: string[]; rejected: ListItemRejection[] } {
	const accepted: string[] = []
	const rejected: ListItemRejection[] = []
	for (const item of items) {
		const verdict = admitListItem(item)
		if (verdict.ok) accepted.push(verdict.value)
		else rejected.push(verdict.error)
	}
	return { accepted, rejected }
}

export type ListEventRejectionReason = 'not-a-list' | 'unknown-marker' | 'invalid-id'

export type ListEventRejection =
	| { reason: 'not-a-list'; kind: number }
	| { reason: 'unknown-marker'; marker: string | undefined }
	| { reason: 'invalid-id'; id: string }

export interface AdmittedList {
	id: string
	visibility: ListVisibility
	/** Admitted public item coordinates; a private list carries none here (they are encrypted). */
	items: string[]
	/** Public coordinates that failed {@link admitListItem}, each with its constraint (R9). */
	rejectedItems: ListItemRejection[]
}

/**
 * Admit a kind-30003 list event. Validates the list itself — kind, one of our `l` markers
 * (R4: a foreign bookmark set carries neither and is rejected), and a plausible random `d`.
 * A list with zero items is **valid**; a malformed item is reported (never fatal) in
 * `rejectedItems` so the list still surfaces.
 */
export function admitListEvent(event: Pick<NostrEventLike, 'kind' | 'tags'>): Result<AdmittedList, ListEventRejection> {
	if (event.kind !== LIST_KIND) return failure({ reason: 'not-a-list', kind: event.kind })
	const marker = readListMarker(event.tags)
	const visibility = listVisibilityForMarker(marker)
	if (!visibility) return failure({ reason: 'unknown-marker', marker })
	const id = readListId(event.tags)
	if (id.length < LIST_ID_MIN_LENGTH || id.length > LIST_ID_MAX_LENGTH) return failure({ reason: 'invalid-id', id })
	const { accepted, rejected } = admitListItems(readPublicListItems(event.tags))
	return success({ id, visibility, items: accepted, rejectedItems: rejected })
}
