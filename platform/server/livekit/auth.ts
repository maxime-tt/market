/**
 * Seller authentication for the live-stream routes.
 *
 * The app has no session cookie. The only identity it trusts is a signed Nostr
 * event, so a seller proves ownership of the auction's seller pubkey by signing
 * a NIP-98-shaped kind-27235 event for the exact request:
 *
 *   kind: 27235
 *   tags: [["u", "<origin><path>"], ["method", "POST"], ["auction", "1440:<seller>:<d>"]]
 *   content: ""
 *
 * The event is short-lived (five minutes), names the method and URL, and its
 * `pubkey` must equal the seller in the auction coordinate. The relay is not
 * involved: this is the same "the signature is the identity" rule the rest of
 * the app's write paths use.
 */

import { verifyEvent, type Event } from 'nostr-tools/pure'

export const LIVEKIT_AUTH_KIND = 27235
export const LIVEKIT_AUTH_MAX_AGE_SECONDS = 300

export interface AuctionCoordinate {
	/** The whole `1440:<seller>:<d>` coordinate. */
	coordinate: string
	seller: string
	d: string
}

/** Parse `1440:<seller>:<d>`; returns `null` when it is not that shape. */
export function parseAuctionCoordinate(value: unknown): AuctionCoordinate | null {
	if (typeof value !== 'string') return null
	const match = /^1440:([0-9a-f]{64}):(.+)$/.exec(value)
	if (!match) return null
	return { coordinate: value, seller: match[1]!, d: match[2]! }
}

export type LiveKitAuthResult = { ok: true; event: Event } | { ok: false; reason: string }

/**
 * Verify one seller auth event for one request.
 *
 * `requestUrl` is the full URL the browser called. The `u` tag must name the
 * same path — an origin difference is tolerated because a reverse proxy may
 * rewrite the scheme/host, but the path is what the signature authorizes.
 */
export function verifyLiveKitAuth(
	event: unknown,
	auction: AuctionCoordinate,
	requestUrl: string,
	now: number = Math.floor(Date.now() / 1000),
): LiveKitAuthResult {
	if (!event || typeof event !== 'object') return { ok: false, reason: 'missing-event' }
	const candidate = event as Partial<Event>
	if (candidate.kind !== LIVEKIT_AUTH_KIND) return { ok: false, reason: 'bad-kind' }
	if (typeof candidate.created_at !== 'number' || Math.abs(now - candidate.created_at) > LIVEKIT_AUTH_MAX_AGE_SECONDS) {
		return { ok: false, reason: 'stale' }
	}
	if (candidate.pubkey !== auction.seller) return { ok: false, reason: 'not-seller' }
	if (!verifyEvent(candidate as Event)) return { ok: false, reason: 'bad-signature' }

	const tags = Array.isArray(candidate.tags) ? candidate.tags : []
	const tag = (name: string): string | undefined => tags.find((row) => Array.isArray(row) && row[0] === name)?.[1]
	const method = tag('method')
	if (method !== 'POST') return { ok: false, reason: 'bad-method' }
	const namedAuction = tag('auction')
	if (namedAuction !== auction.coordinate) return { ok: false, reason: 'bad-auction' }
	const u = tag('u')
	if (!u) return { ok: false, reason: 'missing-url' }
	let signedPath: string
	try {
		signedPath = new URL(u).pathname
	} catch {
		return { ok: false, reason: 'bad-url' }
	}
	if (signedPath !== new URL(requestUrl).pathname) return { ok: false, reason: 'bad-url' }
	return { ok: true, event: candidate as Event }
}
