/**
 * LiveKit Egress client for the auction PoC.
 *
 * Egress is the part that turns an interactive WebRTC room into an HLS
 * playlist a passive audience can watch. The seller publishes to LiveKit; the
 * server asks Egress to composite the room and write HLS segments into a local
 * directory; the app serves those segments same-origin.
 *
 * The request uses the unified `StartEgress` RPC (LiveKit server 1.13.5+).
 * Outputs are **local**: no S3 bucket is required, because no storage provider
 * is set on the segmented output and Egress falls back to its local store. That
 * is the one deployment detail a production install should change.
 */

import { createHash } from 'node:crypto'
import type { LiveKitConfig } from './config'
import { egressGrant, signLiveKitToken } from './token'

export interface EgressInfo {
	egressId: string
	roomName?: string
	status?: string
	startedAt?: number
	error?: string
}

export interface LiveKitEgressClient {
	start(room: string): Promise<EgressInfo>
	stop(egressId: string): Promise<EgressInfo>
	list(room: string): Promise<EgressInfo[]>
}

/** Deterministic, URL-safe room name for an auction coordinate. */
export function roomNameForAuction(coordinate: string): string {
	return `auction-${createHash('sha256').update(coordinate).digest('hex').slice(0, 32)}`
}

/** Map the protobuf EgressInfo to the small shape the app uses. */
function toEgressInfo(raw: Record<string, unknown>): EgressInfo {
	return {
		egressId: String(raw.egress_id ?? raw.egressId ?? ''),
		roomName: String(raw.room_name ?? raw.roomName ?? ''),
		status: String(raw.status ?? ''),
		startedAt: typeof raw.started_at === 'number' ? raw.started_at : undefined,
		error: typeof raw.error === 'string' && raw.error !== '' ? raw.error : undefined,
	}
}

async function twirp(config: LiveKitConfig, method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
	const token = await signLiveKitToken(config, {
		identity: 'auction-egress',
		room: typeof body.room_name === 'string' ? body.room_name : 'auction-egress',
		grant: egressGrant(typeof body.room_name === 'string' ? body.room_name : 'auction-egress'),
		ttlSeconds: 120,
	})
	const response = await fetch(`${config.apiUrl.replace(/\/+$/, '')}/twirp/livekit.Egress/${method}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
		body: JSON.stringify(body),
	})
	const text = await response.text()
	let parsed: Record<string, unknown> = {}
	try {
		parsed = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
	} catch {
		parsed = { raw: text }
	}
	if (!response.ok) {
		const message = typeof parsed.msg === 'string' ? parsed.msg : text || `HTTP ${response.status}`
		throw new Error(`livekit-egress-${method}: ${message}`)
	}
	return parsed
}

interface ParticipantTrack {
	sid: string
	type: string
}

interface Participant {
	identity?: string
	tracks?: ParticipantTrack[]
}

/**
 * Pick the seller's published tracks for a room.
 *
 * Track-composite egress is used instead of room-composite egress on purpose:
 * room composite renders the room in a headless Chrome page, which needs a
 * Chrome binary in the Egress image. Track composite runs on GStreamer alone,
 * so a self-hosted Egress worker without Chrome can still produce HLS. The
 * seller's camera and microphone are the whole auction stream, so there is no
 * layout to lose.
 */
/**
 * The seller's camera track, once the SFU will admit it exists.
 *
 * A client's `publish_track` resolves as soon as the track is published
 * *locally*; the SFU registers it a moment later. Measured on this deployment
 * that gap is about 200ms, so a single look straight after the client reports
 * success loses the race and fails the whole start with
 * `livekit-no-published-video-track` — intermittently, which is the worst way
 * for it to fail. Poll briefly instead of looking once.
 *
 * The deadline is bounded: a seller who never publishes still gets the error,
 * just after a short wait rather than instantly.
 */
const TRACK_WAIT_MS = 4_000
const TRACK_POLL_MS = 150

async function sellerTracks(config: LiveKitConfig, room: string): Promise<{ videoTrackId: string; audioTrackId?: string }> {
	const token = await signLiveKitToken(config, {
		identity: 'auction-egress',
		room,
		grant: { room, roomAdmin: true, roomRecord: true, canPublish: false, canSubscribe: false },
		ttlSeconds: 120,
	})
	const deadline = Date.now() + TRACK_WAIT_MS
	for (;;) {
		const response = await fetch(`${config.apiUrl.replace(/\/+$/, '')}/twirp/livekit.RoomService/ListParticipants`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
			body: JSON.stringify({ room }),
		})
		if (!response.ok) throw new Error(`livekit-list-participants: ${response.status} ${await response.text()}`)
		const parsed = (await response.json()) as { participants?: Participant[] }
		const participants = Array.isArray(parsed.participants) ? parsed.participants : []
		for (const participant of participants) {
			const tracks = Array.isArray(participant.tracks) ? participant.tracks : []
			const video = tracks.find((track) => track.type === 'VIDEO')
			if (!video) continue
			const audio = tracks.find((track) => track.type === 'AUDIO')
			return { videoTrackId: video.sid, audioTrackId: audio?.sid }
		}
		if (Date.now() >= deadline) throw new Error('livekit-no-published-video-track')
		await new Promise((resolve) => setTimeout(resolve, TRACK_POLL_MS))
	}
}

export function createLiveKitEgressClient(config: LiveKitConfig): LiveKitEgressClient {
	return {
		async start(room: string): Promise<EgressInfo> {
			const { videoTrackId, audioTrackId } = await sellerTracks(config, room)
			const info = await twirp(config, 'StartTrackCompositeEgress', {
				room_name: room,
				video_track_id: videoTrackId,
				...(audioTrackId ? { audio_track_id: audioTrackId } : {}),
				preset: 'H264_720P_30',
				segments: {
					filename_prefix: `${config.hlsDir.replace(/\/+$/, '')}/${room}/segment`,
					playlist_name: 'index.m3u8',
					live_playlist_name: 'live.m3u8',
					segment_duration: 2,
				},
			})
			return toEgressInfo(info)
		},
		async stop(egressId: string): Promise<EgressInfo> {
			return toEgressInfo(await twirp(config, 'StopEgress', { egress_id: egressId }))
		},
		async list(room: string): Promise<EgressInfo[]> {
			const response = await twirp(config, 'ListEgress', { room_name: room, active: true })
			const items = Array.isArray(response.items) ? response.items : Array.isArray(response.egress) ? response.egress : []
			return items.map((item) => toEgressInfo(item as Record<string, unknown>))
		},
	}
}
