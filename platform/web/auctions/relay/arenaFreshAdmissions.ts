/**
 * One fresh read of a lot's bid admissions, taken just before a bid locks its
 * escrow (ADR-0076). The page's live read can fall behind; this read is what
 * stops a bid that only ties the chain's current top.
 *
 * Best effort by design: a failed read answers `null` and the bid proceeds on
 * the page's own check, so a relay problem never blocks bidding outright. A
 * read cut short by its deadline still answers what it collected — a partial
 * read can only raise the floor, never lower it (`withFreshArenaAdmissions`).
 */

import { ARENA_LOT_STATE_KIND } from '@sdk/commerce/auctions/constants'
import { readArenaBidAdmits, type ParsedArenaBidAdmit } from '@sdk/commerce/auctions/arena'
import { applesauceIo } from '@platform/web/applesauceIo'
import { webArenaRelays } from '@platform/web/auctions/relay/arenaRelays'

/** How long the pre-lock read may take before the bid proceeds on the page's own check. */
export const ARENA_FRESH_TOP_TIMEOUT_MS = 2500

export async function readFreshArenaAdmissions(coordinate: string): Promise<ParsedArenaBidAdmit[] | null> {
	try {
		const events = await applesauceIo.fetchEvents(
			{ kinds: [ARENA_LOT_STATE_KIND], '#auction': [coordinate], limit: 500 },
			{ relayUrls: webArenaRelays(), timeoutMs: ARENA_FRESH_TOP_TIMEOUT_MS },
		)
		return readArenaBidAdmits(events).admits
	} catch (error) {
		console.warn('[bid] Fresh read of the chain top failed; using the page read:', error instanceof Error ? error.message : String(error))
		return null
	}
}
