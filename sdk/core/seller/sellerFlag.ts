/**
 * The seller-onboarding flag (ADR-0049, item 1) — the framework-free predicate that says
 * "this person has onboarded as a seller on THIS instance".
 *
 * Shape: NIP-78 application data (kind 30078), one per (person, instance). The person authors
 * it; the instance's app pubkey is the `d`-tag namespace (`plebeian:seller:<appPubkey>`) so the
 * same person is a seller on one market and not on another. The `l` label mirrors the invite
 * module's label convention (kind 30078 is shared app-wide, so the label keeps the app's other
 * 30078 records from colliding).
 *
 * It is INDEPENDENT of NIP-99 listings: a person can hold listings without the flag (an import
 * candidate) and can hold the flag without listings (onboarded, no products yet). Nothing in
 * this module inspects kind-30402 events.
 *
 * Everything here is pure except `readSellerFlagWorkflow`, which takes the host's `EventReadContext`
 * port as a parameter (the binding owns the connection).
 */
import { readThroughStore, type EventReadContext } from '../event-store/read'
import type { NostrEventLike } from '../nostr/eventLike'
import type { UnsignedEventData } from '../publishing'

export const SELLER_FLAG_KIND = 30078
export const SELLER_FLAG_LABEL = 'seller_onboarding'

const HEX_PUBKEY = /^[0-9a-f]{64}$/

/** The `d` tag of a person's seller flag on the instance named by `appPubkey`. */
export function sellerFlagDTag(appPubkey: string): string {
	if (!HEX_PUBKEY.test(appPubkey)) throw new Error('appPubkey must be a 64-char hex pubkey')
	return `plebeian:seller:${appPubkey}`
}

export interface SellerOnboardingSettings {
	seller: boolean
}

export const DEFAULT_SELLER_ONBOARDING_SETTINGS: SellerOnboardingSettings = { seller: false }

/** The person's own signed event data: defaults to the "onboarded" value. */
export function buildSellerFlagEventData(appPubkey: string, settings: SellerOnboardingSettings = { seller: true }): UnsignedEventData {
	return {
		kind: SELLER_FLAG_KIND,
		content: JSON.stringify(settings),
		tags: [
			['d', sellerFlagDTag(appPubkey)],
			['l', SELLER_FLAG_LABEL],
		],
	}
}

/**
 * Fail closed: malformed JSON (or anything but `seller === true`) reads as `{ seller: false }`,
 * and this never throws. The write path is permissive but the read path must not trust the wire.
 */
export function parseSellerFlagContent(content: string): SellerOnboardingSettings {
	try {
		const parsed = JSON.parse(content)
		return { seller: parsed?.seller === true }
	} catch {
		return { seller: false }
	}
}

// A type alias (not interface) so it stays assignable to relay-client filters with `#${string}` index signatures.
export type SellerFlagFilter = {
	kinds: number[]
	authors: string[]
	'#d': string[]
	limit: number
}

/** The discovery filter: the author's flag for this instance, one event. */
export function buildSellerFlagFilter(appPubkey: string, authorPubkey: string): SellerFlagFilter {
	return {
		kinds: [SELLER_FLAG_KIND],
		authors: [authorPubkey],
		'#d': [sellerFlagDTag(appPubkey)],
		limit: 1,
	}
}

/** First event with the highest positive `created_at`; events without one never win. */
function pickMostRecentTimestampedEvent<E extends { created_at?: number }>(events: Iterable<E>): E | undefined {
	let mostRecent: E | undefined
	let mostRecentTimestamp = 0
	for (const event of events) {
		if (event.created_at && event.created_at > mostRecentTimestamp) {
			mostRecent = event
			mostRecentTimestamp = event.created_at
		}
	}
	return mostRecent
}

/** Newest version wins; no usable event (or a malformed one) reads as `false`. */
export function parseSellerFlagEvents(events: Iterable<{ content: string; created_at?: number }>): boolean {
	const event = pickMostRecentTimestampedEvent(events)
	if (!event) return false
	return parseSellerFlagContent(event.content).seller
}

/** Query keys for the seller-flag read, shared by the SDK read model and the React binding. */
export const sellerFlagKeys = {
	all: ['seller-flag'] as const,
	user: (appPubkey: string, userPubkey: string) => [...sellerFlagKeys.all, appPubkey, userPubkey] as const,
} as const

/**
 * Discovery read: `true` when the person holds the instance's seller flag. Merged through the host's
 * `EventReadContext` (fetch + store) so superseded and author-deleted versions never surface. Takes
 * the port as a parameter; the binding owns the connection.
 */
export async function readSellerFlagWorkflow<E extends NostrEventLike>(
	context: EventReadContext<E>,
	appPubkey: string,
	userPubkey: string,
): Promise<boolean> {
	const events = await readThroughStore(context, [buildSellerFlagFilter(appPubkey, userPubkey)])
	return parseSellerFlagEvents(events)
}
