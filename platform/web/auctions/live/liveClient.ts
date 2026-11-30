/**
 * Browser half of the auction live-stream PoC.
 *
 * The seller signs one NIP-98-shaped event per request. The event is the
 * credential: the server checks the signature, the auction coordinate and the
 * signed URL path. No session cookie and no bearer secret is stored.
 *
 * The media path is LiveKit's: this module mints a token, joins the room and
 * publishes camera + microphone. Viewers do not join the room; they watch the
 * HLS output Egress writes, served by the app itself.
 */

import type { Event } from 'nostr-tools/pure'
import { getActiveSignerCapability } from '@platform/web/auth/authStore'

export const LIVE_TOKEN_PATH = '/api/livekit/token'
export const LIVE_START_PATH = '/api/livekit/start'
export const LIVE_STOP_PATH = '/api/livekit/stop'
export const LIVE_STATUS_PATH = '/api/livekit/status'

export interface LiveKitStatus {
	live: boolean
	room: string | null
	egressId: string | null
	startedAt: number | null
	hlsUrl: string | null
}

export interface LiveKitToken {
	url: string
	token: string
	room: string
	identity: string
	/**
	 * TURN relays, minted server-side with a short expiry. Present only when the
	 * deployment configured TURN; a seller on the server's own network does not
	 * need them and a LAN publisher works without them.
	 */
	iceServers?: { urls: string[]; username: string; credential: string }[]
}

export interface LiveKitStart {
	room: string
	egressId: string
	hlsUrl: string
	startedAt: number | null
}

const origin = (): string => (typeof window === 'undefined' ? '' : window.location.origin)

/** Build the unsigned NIP-98 event for one live route. */
export function liveAuthTemplate(auction: string, path: string, now: number = Math.floor(Date.now() / 1000)): {
	kind: number
	created_at: number
	tags: string[][]
	content: string
} {
	return {
		kind: 27235,
		created_at: now,
		tags: [
			['u', `${origin()}${path}`],
			['method', 'POST'],
			['auction', auction],
		],
		content: '',
	}
}

/** Sign the event with the active Nostr signer. Throws when signed out. */
export async function signLiveAuth(auction: string, path: string): Promise<Event> {
	const capability = getActiveSignerCapability()
	if (!capability) throw new Error('not-signed-in')
	return (await capability.signEvent(liveAuthTemplate(auction, path))) as Event
}

async function postJson<T>(path: string, auction: string, body: Record<string, unknown> = {}): Promise<T> {
	const event = await signLiveAuth(auction, path)
	const response = await fetch(path, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ auction, event, ...body }),
	})
	const text = await response.text()
	const parsed = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
	if (!response.ok) {
		throw new Error(typeof parsed.message === 'string' ? parsed.message : `live-request-${response.status}`)
	}
	return parsed as T
}

export async function fetchLiveConfig(): Promise<{ enabled: boolean }> {
	const response = await fetch('/api/livekit/config', { headers: { accept: 'application/json' } })
	if (!response.ok) return { enabled: false }
	const body = (await response.json()) as { enabled?: unknown }
	return { enabled: body.enabled === true }
}

export async function fetchLiveStatus(auction: string): Promise<LiveKitStatus> {
	const response = await fetch(`${LIVE_STATUS_PATH}?auction=${encodeURIComponent(auction)}`, { headers: { accept: 'application/json' } })
	if (!response.ok) return { live: false, room: null, egressId: null, startedAt: null, hlsUrl: null }
	return (await response.json()) as LiveKitStatus
}

export const requestLiveToken = (auction: string): Promise<LiveKitToken> => postJson<LiveKitToken>(LIVE_TOKEN_PATH, auction)

export const startLiveEgress = (auction: string): Promise<LiveKitStart> => postJson<LiveKitStart>(LIVE_START_PATH, auction)

export const stopLiveEgress = (auction: string): Promise<{ stopped: number }> => postJson<{ stopped: number }>(LIVE_STOP_PATH, auction)

/**
 * Join the LiveKit room and publish camera + microphone. The dynamic import
 * keeps the LiveKit client out of the initial bundle; only a seller who opens
 * the live panel downloads it.
 */
export async function publishToLiveKit(token: LiveKitToken): Promise<import('livekit-client').Room> {
	const { Room } = await import('livekit-client')
	const room = new Room({
		adaptiveStream: true,
		dynacast: true,
		// The server hands out TURN relays only when the deployment has them and
		// the shared secret is readable. Without them we pass no `rtcConfig` at
		// all, so LiveKit's own default applies.
		...(token.iceServers && token.iceServers.length > 0
			? { rtcConfig: { iceServers: token.iceServers } }
			: {}),
	})
	await room.connect(token.url, token.token)
	await room.localParticipant.setCameraEnabled(true)
	await room.localParticipant.setMicrophoneEnabled(true)
	return room
}
