import type { EventReadContext } from '../../core/event-store/read'
import { readThroughStore } from '../../core/event-store/read'
import { isNewerVersion } from '../../core/event-store/mergeRules'
import type { NostrEventLike } from '../../core/nostr/eventLike'
import { LIST_KIND, LIST_MARKER, LIST_PRIVATE_MARKER, listMarkerFor, type ListVisibility } from './listConstants'
import { admitListEvent, admitListItems, type ListItemRejection } from './listAdmission'
import { readListMeta } from './listEvent'
import { decodePrivatePayload } from './listPrivate'

// A type alias (not interface) so it stays assignable to relay-client filters with `#${string}` index signatures.
export type ListsFilter = {
	kinds: number[]
	authors: string[]
	'#l'?: string[]
	'#d'?: string[]
	limit?: number
}

/**
 * Host-bound read dependencies. Extends the standard read context with a NIP-44
 * decrypt addressed to the reading user; private lists are unreadable without it,
 * while public lists still read.
 */
export interface ListReadContext<E extends NostrEventLike = NostrEventLike> extends EventReadContext<E> {
	decryptToSelf?(content: string): Promise<string>
}

/**
 * A list projected to what a surface renders. `items` holds only admitted coordinates
 * (R9: resolve each, skip the unresolvable with a notice); `rejectedItems` names every
 * coordinate the admission parser refused and why.
 */
export interface ListRecord<E extends NostrEventLike = NostrEventLike> {
	id: string
	visibility: ListVisibility
	title: string
	description: string
	image: string
	items: string[]
	rejectedItems: ListItemRejection[]
	createdAt: number
	/** False only when a private list's payload could not be decrypted (no NIP-44 signer). */
	contentReadable: boolean
	event: E
}

/**
 * The app's own lists for a pubkey: `#l` carries our markers, so a foreign 30003
 * bookmark set (which carries neither) never enters the query (R4). Omit `visibility`
 * for both classes; pass one to scope to public (e.g. the CMS picker) or private.
 */
export function buildListsFilter(pubkey: string, visibility?: ListVisibility): ListsFilter {
	const markers = visibility ? [listMarkerFor(visibility)] : [LIST_MARKER, LIST_PRIVATE_MARKER]
	return { kinds: [LIST_KIND], authors: [pubkey], '#l': markers }
}

/** One list by `d` (plus the marker filter, so a foreign `d` collision is impossible). */
export function buildListFilterByCoordinate(pubkey: string, dTag: string): ListsFilter {
	return { ...buildListsFilter(pubkey), '#d': [dTag] }
}

/** Newest per `d` (NIP-01: newer `created_at` wins, ties to the lower id). */
function latestPerD<E extends NostrEventLike>(events: readonly E[]): E[] {
	const byD = new Map<string, E>()
	for (const event of events) {
		const d = event.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''
		const current = byD.get(d)
		if (!current || isNewerVersion(event, current)) byD.set(d, event)
	}
	return [...byD.values()]
}

function newest<E extends NostrEventLike>(events: readonly E[]): E | undefined {
	return events.reduce<E | undefined>((best, event) => (!best || isNewerVersion(event, best) ? event : best), undefined)
}

/**
 * Project a list event into a record. Applies {@link admitListEvent} first (a list that is
 * not ours or is malformed is null), then decodes the private payload when the list is
 * private, decaying to an empty, `contentReadable: false` record when there is no NIP-44
 * decrypt or the payload cannot be read.
 */
export async function parseListEvent<E extends NostrEventLike>(
	event: E,
	decryptToSelf?: (content: string) => Promise<string>,
): Promise<ListRecord<E> | null> {
	const admission = admitListEvent(event)
	if (!admission.ok) return null
	const { id, visibility } = admission.value
	const createdAt = event.created_at ?? 0

	if (visibility === 'public') {
		const meta = readListMeta(event.tags)
		return {
			id,
			visibility,
			title: meta.title,
			description: meta.description ?? '',
			image: meta.image ?? '',
			items: admission.value.items,
			rejectedItems: admission.value.rejectedItems,
			createdAt,
			contentReadable: true,
			event,
		}
	}

	const unreadable: ListRecord<E> = {
		id,
		visibility,
		title: '',
		description: '',
		image: '',
		items: [],
		rejectedItems: [],
		createdAt,
		contentReadable: false,
		event,
	}
	if (!decryptToSelf) return unreadable

	try {
		const payload = decodePrivatePayload(await decryptToSelf(event.content))
		if (!payload) return unreadable
		const { accepted, rejected } = admitListItems(payload.items)
		return {
			id,
			visibility,
			title: payload.meta.title,
			description: payload.meta.description ?? '',
			image: payload.meta.image ?? '',
			items: accepted,
			rejectedItems: rejected,
			createdAt,
			contentReadable: true,
			event,
		}
	} catch {
		return unreadable
	}
}

/**
 * The user's lists: read through the store (so NIP-09 deletions and superseded versions
 * never surface), keep the newest version per `d`, drop anything the admission parser
 * rejects, and return newest list first.
 */
export async function readListsWorkflow<E extends NostrEventLike>(context: ListReadContext<E>, pubkey: string): Promise<ListRecord<E>[]> {
	const events = await readThroughStore(context, [buildListsFilter(pubkey)])
	const records = await Promise.all(latestPerD(events).map((event) => parseListEvent(event, context.decryptToSelf)))
	return records.filter((record): record is ListRecord<E> => record !== null).sort((a, b) => b.createdAt - a.createdAt)
}

/** One list by `d`: same read-through-store semantics as {@link readListsWorkflow}. */
export async function readListWorkflow<E extends NostrEventLike>(
	context: ListReadContext<E>,
	pubkey: string,
	dTag: string,
): Promise<ListRecord<E> | null> {
	if (!dTag) return null
	const events = await readThroughStore(context, [buildListFilterByCoordinate(pubkey, dTag)])
	const latest = newest(events)
	return latest ? await parseListEvent(latest, context.decryptToSelf) : null
}
