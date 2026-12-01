/**
 * The lot events the server wrote into a lot page's shell (ADR-0069).
 *
 * `platform/server/http/auctionLotSeed.ts` reads the lot's filters from our
 * relay while it serves `/auctions/:d` and writes the signed events into
 * `<script type="application/json" id="__AR_LOT__">`. The lot read seeds its
 * accumulator from them, so the lot shows as soon as the app boots instead of
 * after the browser's own sockets and REQs. The live read then carries on as
 * before, and anything newer arrives through it.
 *
 * A seed is used once, only for the lot it names and only while it is fresh (a
 * page restored from cache must not show minutes-old bids as current). Every
 * event is signature-checked here, exactly like a relay event.
 */
import type { Event } from '@sdk/core/nostr-io'
import { verifyNostrEventSignature } from '@sdk/core/nostr/eventSignature'

export const ARENA_LOT_SEED_ID = '__AR_LOT__'
/** Oldest seed the page will use, in seconds. */
export const ARENA_LOT_SEED_MAX_AGE_SEC = 60

interface RawSeed {
	v?: unknown
	d?: unknown
	seller?: unknown
	at?: unknown
	events?: unknown
}

function isEventShape(value: unknown): value is Event {
	if (!value || typeof value !== 'object') return false
	const e = value as Record<string, unknown>
	return (
		typeof e.id === 'string' &&
		typeof e.pubkey === 'string' &&
		typeof e.sig === 'string' &&
		typeof e.kind === 'number' &&
		typeof e.created_at === 'number' &&
		typeof e.content === 'string' &&
		Array.isArray(e.tags)
	)
}

/**
 * The seed for this lot, or null. Removes the element, so a later read (another
 * lot after a client navigation, a remount) never reuses it.
 */
export function takeArenaLotSeed(d: string, seller: string | null, nowSec = Math.floor(Date.now() / 1000)): Event[] | null {
	if (typeof document === 'undefined') return null
	const element = document.getElementById(ARENA_LOT_SEED_ID)
	if (!element) return null
	element.remove()
	let seed: RawSeed
	try {
		seed = JSON.parse(element.textContent ?? '') as RawSeed
	} catch {
		return null
	}
	if (seed.v !== 1 || seed.d !== d || (seed.seller ?? null) !== seller) return null
	if (typeof seed.at !== 'number' || Math.abs(nowSec - seed.at) > ARENA_LOT_SEED_MAX_AGE_SEC) return null
	if (!Array.isArray(seed.events)) return null
	return seed.events.filter((event): event is Event => isEventShape(event) && verifyNostrEventSignature(event))
}
