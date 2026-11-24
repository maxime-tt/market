import { NDKEvent, NDKRelaySet, NDKUser, NDKZapper, profileFromEvent, type NDKFilter, type NDKSigner } from '@nostr-dev-kit/ndk'
import { verifyEvent, type Event } from 'nostr-tools'
import type { Filter as NostrFilter, NostrEvent as RawNostrEvent } from 'nostr-tools'

// NDKUser/NDKZapper: batch 2 lane B re-exports so the LightningPaymentProcessor
// host reads the zap surface through this seam instead of importing the kit.
export { NDKEvent, NDKRelaySet, NDKUser, NDKZapper }
export type { NDKFilter, NDKSigner }

export type NdkEventContext = ConstructorParameters<typeof NDKEvent>[0]

/** The one verb of the raw-event port `fetchNdkEventSet` needs (J-0: the legacy `NostrIo` port is retired). */
type RawFetchEventsPort = {
	fetchEvents(filter: NostrFilter | NostrFilter[]): Promise<RawNostrEvent[]>
}

/**
 * ADR-0048: an event from the server render's payload, as the app's queries
 * hold events. The server verified the signature before rendering; the page
 * that carries the payload is the same document the server signed off on.
 */
export function eventFromSsrPayload(event: Event, ndk?: NdkEventContext) {
	return new NDKEvent(ndk, event)
}

/** ADR-0048: a kind 0 from the payload, parsed by NDK as `user.fetchProfile()` parses it. */
export function profileFromSsrPayload(event: Event) {
	return profileFromEvent(new NDKEvent(undefined, event))
}

export function rehydrateVerifiedNdkEvent(ndk: NdkEventContext, event: Event): NDKEvent | null {
	try {
		if (!verifyEvent(event)) return null
		return new NDKEvent(ndk, event)
	} catch {
		return null
	}
}

/**
 * Latest-wins ordering for two versions of the same deduplication-key event.
 * Higher `created_at` wins; on an equal timestamp the lexicographically lower
 * id wins (NIP-01 replaceable-event tie-break), so the winner never depends on
 * relay-arrival order.
 */
function isNewerEvent(candidate: NDKEvent, existing: NDKEvent): boolean {
	const candidateTime = candidate.created_at ?? 0
	const existingTime = existing.created_at ?? 0
	if (candidateTime !== existingTime) return candidateTime > existingTime
	return candidate.id < existing.id
}

export async function fetchNdkEventSet(
	nostrIo: RawFetchEventsPort,
	ndk: NdkEventContext,
	filter: NDKFilter | NDKFilter[],
): Promise<Set<NDKEvent>> {
	const rawEvents = await nostrIo.fetchEvents(filter as NostrFilter | NostrFilter[])
	// Dedupe on NDK's coordinate-level identity, not the raw event id: replaceable
	// (kind 0/3/1e4-2e4 -> `kind:pubkey`) and parameterized replaceable
	// (kind 3e4-4e4 -> `kind:pubkey:d`) events are versions of one logical event,
	// so conflicting copies collected from different relays must collapse to a
	// single latest-wins winner instead of leaking in relay-arrival order.
	const eventsByKey = new Map<string, NDKEvent>()
	for (const event of rawEvents) {
		const ndkEvent = rehydrateVerifiedNdkEvent(ndk, event)
		if (!ndkEvent) continue
		const key = ndkEvent.deduplicationKey()
		const existing = eventsByKey.get(key)
		if (!existing || isNewerEvent(ndkEvent, existing)) eventsByKey.set(key, ndkEvent)
	}
	return new Set(eventsByKey.values())
}

export function mergeNdkEventSetsById(...eventSets: Set<NDKEvent>[]): Set<NDKEvent> {
	const eventsById = new Map<string, NDKEvent>()
	for (const eventSet of eventSets) {
		for (const event of eventSet) {
			if (!eventsById.has(event.id)) eventsById.set(event.id, event)
		}
	}
	return new Set(eventsById.values())
}
