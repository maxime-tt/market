/**
 * The web host's read/write bindings for the seller's live-stream presence
 * (ADR-0060, `sdk/core/nostr/live-presence.ts`).
 *
 * Publishing is the seller's own signed kind-30311 event on the relays the
 * auction read reads — the same set the create was offered to, so a viewer who
 * can see the lot can see its presence. No server route, no session cookie: the
 * seller's Nostr signer is the only credential.
 *
 * Reading is one bounded query filtered to the seller's pubkey and the lot's
 * `a` tag. Addressability means the relay keeps only the newest per
 * `(kind, pubkey, d)`, but a relay that ignores addressability leaves several
 * versions; the read takes the newest and the caller's author check rejects any
 * event that is not the seller's.
 */

import { getActiveSignerCapability } from '@platform/web/auth/authStore'
import { createWebNostrIo, createWebNostrIoForRelays } from '@platform/web/sdkNostrIo'
import { LIVE_ACTIVITY_KIND } from '@sdk/core/nostr/nip53'
import {
	buildLivePresenceTags,
	parseLivePresence,
	isSellerAuthoredPresence,
	type LivePresence,
} from '@sdk/core/nostr/live-presence'
import type { LiveActivityStatus } from '@sdk/core/nostr/nip53'
import type { Event } from '@sdk/core/nostr-io'

export interface PublishLivePresenceParams {
	auctionCoord: string
	sellerPubkey: string
	title: string
	summary: string
	image: string | undefined
	status: LiveActivityStatus
	startsAt: number
	maxEndAt: number
	relays: string[]
	streamingUrl: string | null
	recordingUrl: string | null
}

/** Publish one presence heartbeat. Returns the signed event's id. */
export async function publishLivePresence(params: PublishLivePresenceParams): Promise<string> {
	const capability = getActiveSignerCapability()
	if (!capability) throw new Error('not-signed-in')
	// The signer capability resolves its identity asynchronously; there is no
	// synchronous `pubkey` field. Refuse to publish for a lot that is not ours.
	if ((await capability.getPublicKey()) !== params.sellerPubkey) throw new Error('not-the-seller')

	const tags = buildLivePresenceTags(params)
	const signed = (await capability.signEvent({
		kind: LIVE_ACTIVITY_KIND,
		created_at: Math.floor(Date.now() / 1000),
		tags,
		content: '',
	})) as unknown as Event

	const outcome = await createWebNostrIo().publish(signed)
	// One accepted ack is enough: the relays the seller's write policy targets
	// are the same set the auction read reads. A total refusal is an error.
	if (!outcome.acks.some((ack) => ack.accepted)) {
		throw new Error('presence-not-accepted')
	}
	return signed.id
}

/**
 * The newest seller-authored presence for this lot, or `null`.
 *
 * A failed read is not an error to the caller: "no presence" is a legitimate
 * state (a lot that has never been streamed), so a read failure degrades to
 * `null` rather than throwing into the render.
 */
export async function readLivePresence(
	auctionCoord: string,
	sellerPubkey: string,
	relays: readonly string[],
	deadlineMs = 4000,
): Promise<LivePresence | null> {
	try {
		const io = relays.length > 0 ? createWebNostrIoForRelays(relays) : createWebNostrIo()
		const result = await io.query(
			{
				kinds: [LIVE_ACTIVITY_KIND],
				authors: [sellerPubkey],
				'#a': [auctionCoord],
			},
			{ deadlineMs },
		)
		const newest = result.events
			.filter((event) => isSellerAuthoredPresence(event, auctionCoord))
			.sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))[0]
		return newest ? parseLivePresence(newest) : null
	} catch {
		return null
	}
}
