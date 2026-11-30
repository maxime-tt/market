/**
 * `/api/livekit/*` — the server half of the auction live-stream PoC.
 *
 * Routes are mounted only when `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` are
 * set. Without them the app behaves exactly as before: the auction's "live"
 * gallery slot stays a URL field and no new network path exists.
 *
 * The server owns three things the browser cannot:
 *
 *   1. it mints LiveKit tokens (the API secret never reaches the client);
 *   2. it starts and stops Egress (the seller's token may publish, not record);
 *   3. it serves the HLS segments same-origin (no CORS, no public bucket).
 *
 * The auction event remains the authority. These routes never write to a relay.
 */

import { existsSync, mkdirSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'
import type { BunRoutes } from '../http/types'
import { liveKitConfigFromEnv, type LiveKitConfig } from './config'
import { parseAuctionCoordinate, verifyLiveKitAuth, type AuctionCoordinate } from './auth'
import { createLiveKitEgressClient, roomNameForAuction, type LiveKitEgressClient } from './egress'
import { sellerGrant, signLiveKitToken } from './token'
import { sellerTurnCredentials, turnConfigFromEnv, type TurnConfig } from './turn'

export interface LiveKitRoutesDeps {
	config?: LiveKitConfig | null
	egress?: LiveKitEgressClient
	/** TURN for sellers behind a NAT; `null` disables it, `undefined` reads the env. */
	turn?: TurnConfig | null
	now?: () => number
}

const json = (body: unknown, status = 200): Response =>
	Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

const error = (status: number, code: string, message?: string): Response => json({ error: code, message }, status)

const CONTENT_TYPES: Record<string, string> = {
	'.m3u8': 'application/vnd.apple.mpegurl',
	'.ts': 'video/mp2t',
	'.m4s': 'video/iso.segment',
	'.mp4': 'video/mp4',
	'.aac': 'audio/aac',
}

/** Serve one HLS file from the configured directory. */
export function serveHlsFile(config: LiveKitConfig, room: string, file: string): Response {
	if (!/^[a-z0-9-]+$/.test(room)) return error(400, 'bad-room')
	if (!/^[A-Za-z0-9._-]+$/.test(file) || file.includes('..')) return error(400, 'bad-file')
	const root = resolve(config.hlsDir)
	const target = resolve(join(root, room, file))
	if (!target.startsWith(`${root}/`)) return error(400, 'bad-path')
	if (!existsSync(target)) return error(404, 'not-found')
	const extension = target.slice(target.lastIndexOf('.'))
	return new Response(Bun.file(target), {
		headers: {
			'content-type': CONTENT_TYPES[extension] ?? 'application/octet-stream',
			'cache-control': 'no-store',
		},
	})
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
	try {
		const body = await request.json()
		return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null
	} catch {
		return null
	}
}

export function buildLiveKitRoutes(deps: LiveKitRoutesDeps = {}): BunRoutes {
	const config = deps.config === undefined ? liveKitConfigFromEnv() : deps.config
	if (config === null) return {}
	const egress = deps.egress ?? createLiveKitEgressClient(config)
	const turn = deps.turn === undefined ? turnConfigFromEnv() : deps.turn
	const now = deps.now ?? (() => Math.floor(Date.now() / 1000))
	if (!existsSync(config.hlsDir)) mkdirSync(config.hlsDir, { recursive: true })

	const authenticate = (request: Request, body: Record<string, unknown>): { auction: AuctionCoordinate; room: string } | Response => {
		const auction = parseAuctionCoordinate(body.auction)
		if (auction === null) return error(400, 'bad-auction')
		const result = verifyLiveKitAuth(body.event, auction, request.url, now())
		if (!result.ok) return error(403, 'unauthorized', result.reason)
		return { auction, room: roomNameForAuction(auction.coordinate) }
	}

	const hlsUrl = (room: string): string => `${config.hlsBasePath}/${room}/live.m3u8`

	return {
		'/api/livekit/config': {
			GET: () => json({ enabled: true, hlsBasePath: config.hlsBasePath }),
		},

		'/api/livekit/status': {
			GET: async (request: Request) => {
				const auction = parseAuctionCoordinate(new URL(request.url).searchParams.get('auction'))
				if (auction === null) return error(400, 'bad-auction')
				const room = roomNameForAuction(auction.coordinate)
				try {
					const active = await egress.list(room)
					const first = active[0]
					return json({
						live: active.length > 0,
						room,
						egressId: first?.egressId ?? null,
						startedAt: first?.startedAt ?? null,
						hlsUrl: active.length > 0 ? hlsUrl(room) : null,
					})
				} catch (cause) {
					return error(502, 'egress-unavailable', cause instanceof Error ? cause.message : String(cause))
				}
			},
		},

		'/api/livekit/token': {
			POST: async (request: Request) => {
				const body = await readJson(request)
				if (body === null) return error(400, 'bad-request')
				const auth = authenticate(request, body)
				if (auth instanceof Response) return auth
				const token = await signLiveKitToken(config, {
					identity: auth.auction.seller,
					room: auth.room,
					grant: sellerGrant(auth.room),
					ttlSeconds: 600,
					now: now(),
				})
				// TURN is best-effort: without a usable secret the seller keeps the
				// LiveKit default ICE servers and a LAN publisher still works. The
				// response shape does not change, `iceServers` is simply absent.
				const turnCredentials = sellerTurnCredentials(turn, {
					name: auth.auction.seller.slice(0, 12),
					now: now(),
				})
				return json({
					url: config.url,
					token,
					room: auth.room,
					identity: auth.auction.seller,
					...(turnCredentials === null
						? {}
						: {
								iceServers: [
									{
										urls: turnCredentials.urls,
										username: turnCredentials.username,
										credential: turnCredentials.credential,
									},
								],
							}),
				})
			},
		},

		'/api/livekit/start': {
			POST: async (request: Request) => {
				const body = await readJson(request)
				if (body === null) return error(400, 'bad-request')
				const auth = authenticate(request, body)
				if (auth instanceof Response) return auth
				try {
					const active = await egress.list(auth.room)
					const info = active[0] ?? (await egress.start(auth.room))
					return json({ room: auth.room, egressId: info.egressId, hlsUrl: hlsUrl(auth.room), startedAt: info.startedAt ?? null })
				} catch (cause) {
					return error(502, 'egress-start-failed', cause instanceof Error ? cause.message : String(cause))
				}
			},
		},

		'/api/livekit/stop': {
			POST: async (request: Request) => {
				const body = await readJson(request)
				if (body === null) return error(400, 'bad-request')
				const auth = authenticate(request, body)
				if (auth instanceof Response) return auth
				try {
					const active = await egress.list(auth.room)
					for (const info of active) await egress.stop(info.egressId)
					return json({ stopped: active.length })
				} catch (cause) {
					return error(502, 'egress-stop-failed', cause instanceof Error ? cause.message : String(cause))
				}
			},
		},

		'/api/livekit/hls/:room/:file': {
			GET: (request: Request) => {
				const path = new URL(request.url).pathname.split('/').filter(Boolean)
				const [room, file] = [path[path.length - 2] ?? '', path[path.length - 1] ?? '']
				return serveHlsFile(config, room, file)
			},
		},
	}
}
