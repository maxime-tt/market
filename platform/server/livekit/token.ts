/**
 * LiveKit access tokens for the auction PoC.
 *
 * Two audiences, two grants:
 *
 *   - the **seller** joins the room and publishes camera + microphone. The
 *     token may publish, but may not record or administer the room.
 *   - the **server** asks Egress to record the room. That token needs
 *     `roomRecord` (LiveKit's Egress API refuses without it) and no publish
 *     rights.
 *
 * Tokens are HS256 JWTs signed with the LiveKit API secret. The `sub` claim is
 * the seller's Nostr pubkey, so the room's participant identity is the same
 * identity the auction is keyed by — not a second account.
 */

import { SignJWT } from 'jose'
import type { LiveKitConfig } from './config'

export interface LiveKitVideoGrant {
	room?: string
	roomJoin?: boolean
	roomCreate?: boolean
	roomList?: boolean
	roomAdmin?: boolean
	roomRecord?: boolean
	canPublish?: boolean
	canSubscribe?: boolean
	canPublishData?: boolean
	canPublishSources?: string[]
}

export interface LiveKitTokenInput {
	identity: string
	name?: string
	room: string
	grant: LiveKitVideoGrant
	ttlSeconds?: number
	now?: number
}

/** The seller's grant: join this room and publish, nothing more. */
export function sellerGrant(room: string): LiveKitVideoGrant {
	return {
		room,
		roomJoin: true,
		canPublish: true,
		canSubscribe: true,
		canPublishData: true,
	}
}

/** The server's grant: record this room. Egress needs `roomRecord`. */
export function egressGrant(room: string): LiveKitVideoGrant {
	return {
		room,
		roomJoin: true,
		roomRecord: true,
		canPublish: false,
		canSubscribe: false,
	}
}

/** Sign one LiveKit JWT. */
export async function signLiveKitToken(config: LiveKitConfig, input: LiveKitTokenInput): Promise<string> {
	const now = input.now ?? Math.floor(Date.now() / 1000)
	const ttl = input.ttlSeconds ?? 600
	return new SignJWT({ video: input.grant })
		.setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
		.setIssuer(config.apiKey)
		.setSubject(input.identity)
		.setIssuedAt(now)
		.setNotBefore(now - 10)
		.setExpirationTime(now + ttl)
		.setJti(crypto.randomUUID())
		.sign(new TextEncoder().encode(config.apiSecret))
}
