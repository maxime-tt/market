/**
 * The lot page's read of the seller's live-stream presence (ADR-0060).
 *
 * This is the protocol half of the two facts the lot page needs. It asks the
 * relays for the seller's kind-30311 activity at this lot, author-checks it and
 * derives the view. The app's own `/api/livekit/status` stays the other half —
 * *media readiness* — and is read separately by `useLiveStream`.
 *
 * Presence never implies a stream: a fresh `streaming` tag says the seller says
 * they are live; whether the player has a picture is the app's answer.
 */

import { useCallback, useEffect, useState } from 'react'
import { deriveLivePresenceView, type LivePresence, type LivePresenceView } from '@sdk/core/nostr/live-presence'
import { readLivePresence } from './livePresence'

export interface UseLivePresence {
	presence: LivePresence | null
	view: LivePresenceView
	refresh: () => Promise<void>
}

/**
 * Poll interval for the seller's series. The heartbeat is 30 s and the
 * freshness window 90 s, so a 10 s poll notices a drop within one heartbeat
 * without hammering the relay.
 */
const DEFAULT_POLL_MS = 10_000

export function useLivePresence(
	auctionCoord: string | null,
	sellerPubkey: string | null,
	relays: readonly string[],
	windowEnded: boolean,
	pollMs = DEFAULT_POLL_MS,
): UseLivePresence {
	const [presence, setPresence] = useState<LivePresence | null>(null)
	const relayKey = relays.join('|')

	const refresh = useCallback(async () => {
		if (auctionCoord === null || sellerPubkey === null) {
			setPresence(null)
			return
		}
		setPresence(await readLivePresence(auctionCoord, sellerPubkey, relays))
	}, [auctionCoord, sellerPubkey, relayKey])

	useEffect(() => {
		if (auctionCoord === null || sellerPubkey === null) return
		let cancelled = false
		const tick = async () => {
			const next = await readLivePresence(auctionCoord, sellerPubkey, relays)
			if (!cancelled) setPresence(next)
		}
		void tick()
		const timer = setInterval(() => void tick(), pollMs)
		return () => {
			cancelled = true
			clearInterval(timer)
		}
	}, [auctionCoord, sellerPubkey, relayKey, pollMs])

	const view = deriveLivePresenceView({ presence, windowEnded })
	return { presence, view, refresh }
}
