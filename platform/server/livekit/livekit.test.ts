import { describe, expect, test } from 'bun:test'
import { finalizeEvent } from 'nostr-tools/pure'
import { hexToBytes } from 'nostr-tools/utils'
import { liveKitConfigFromEnv } from './config'
import { LIVEKIT_AUTH_KIND, parseAuctionCoordinate, verifyLiveKitAuth } from './auth'
import { buildLiveKitRoutes } from './routes'
import { roomNameForAuction } from './egress'
import { signLiveKitToken } from './token'

const SELLER_SECRET = hexToBytes('1'.repeat(64))
const OTHER_SECRET = hexToBytes('2'.repeat(64))
const SELLER = finalizeEvent({ kind: 1, created_at: 1, tags: [], content: '' }, SELLER_SECRET).pubkey
const COORDINATE = `1440:${SELLER}:lot-1`
const CONFIG = {
	url: 'ws://localhost:7880',
	apiUrl: 'http://localhost:7880',
	apiKey: 'devkey',
	apiSecret: 'devsecret',
	hlsDir: '/tmp/livekit-test-hls',
	hlsBasePath: '/api/livekit/hls',
}

function authEvent(over: { coordinate?: string; path?: string; method?: string; secret?: Uint8Array; kind?: number } = {}) {
	const coordinate = over.coordinate ?? COORDINATE
	const path = over.path ?? '/api/livekit/token'
	const method = over.method ?? 'POST'
	return finalizeEvent(
		{
			kind: over.kind ?? LIVEKIT_AUTH_KIND,
			created_at: Math.floor(Date.now() / 1000),
			tags: [
				['u', `http://localhost${path}`],
				['method', method],
				['auction', coordinate],
			],
			content: '',
		},
		over.secret ?? SELLER_SECRET,
	)
}

function request(path: string, body: unknown): Request {
	return new Request(`http://localhost${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})
}

describe('liveKitConfigFromEnv', () => {
	test('is off unless both API credentials are present', () => {
		expect(liveKitConfigFromEnv({})).toBeNull()
		expect(liveKitConfigFromEnv({ LIVEKIT_API_KEY: 'k' })).toBeNull()
		expect(liveKitConfigFromEnv({ LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's' })).toMatchObject({ apiKey: 'k' })
	})
})

describe('verifyLiveKitAuth', () => {
	test('accepts the seller signing the exact route and method', () => {
		const coordinate = parseAuctionCoordinate(COORDINATE)
		expect(coordinate).not.toBeNull()
		const result = verifyLiveKitAuth(authEvent(), coordinate!, 'http://localhost/api/livekit/token')
		expect(result).toMatchObject({ ok: true })
	})

	test('refuses another key, another path, another method, and another kind', () => {
		const coordinate = parseAuctionCoordinate(COORDINATE)!
		expect(verifyLiveKitAuth(authEvent({ secret: OTHER_SECRET }), coordinate, 'http://localhost/api/livekit/token')).toEqual({
			ok: false,
			reason: 'not-seller',
		})
		expect(verifyLiveKitAuth(authEvent({ path: '/api/livekit/start' }), coordinate, 'http://localhost/api/livekit/token')).toEqual({
			ok: false,
			reason: 'bad-url',
		})
		expect(verifyLiveKitAuth(authEvent({ method: 'GET' }), coordinate, 'http://localhost/api/livekit/token')).toEqual({
			ok: false,
			reason: 'bad-method',
		})
		expect(verifyLiveKitAuth(authEvent({ kind: 1 }), coordinate, 'http://localhost/api/livekit/token')).toEqual({
			ok: false,
			reason: 'bad-kind',
		})
	})
})

describe('LiveKit token', () => {
	test('carries the seller grant and the deterministic room', async () => {
		const room = roomNameForAuction(COORDINATE)
		expect(room).toMatch(/^auction-[0-9a-f]{32}$/)
		const token = await signLiveKitToken(CONFIG, {
			grant: { roomJoin: true, room, canPublish: true, canSubscribe: true },
			identity: SELLER,
			room,
		})
		const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'))
		expect(claims.iss).toBe('devkey')
		expect(claims.sub).toBe(SELLER)
		expect(claims.video.room).toBe(room)
		expect(claims.video.canPublish).toBe(true)
	})
})

describe('buildLiveKitRoutes', () => {
	const calls: string[] = []
	let running = false
	const egress = {
		start: async (room: string) => {
			calls.push(`start:${room}`)
			running = true
			return { egressId: 'EG_1', room, startedAt: 1 }
		},
		stop: async (egressId: string) => {
			calls.push(`stop:${egressId}`)
			running = false
			return { egressId, room: '', startedAt: 1 }
		},
		list: async (room: string) => {
			calls.push(`list:${room}`)
			return running ? [{ egressId: 'EG_1', room, startedAt: 1 }] : []
		},
	}

	test('mounts nothing when LiveKit is not configured', () => {
		expect(buildLiveKitRoutes({ config: null })).toEqual({})
	})

	test('mints a token for the seller and starts/stops Egress', async () => {
		const routes = buildLiveKitRoutes({ config: CONFIG, egress })
		const tokenRoute = routes['/api/livekit/token'] as { POST: (request: Request) => Promise<Response> }
		const startRoute = routes['/api/livekit/start'] as { POST: (request: Request) => Promise<Response> }
		const stopRoute = routes['/api/livekit/stop'] as { POST: (request: Request) => Promise<Response> }
		const statusRoute = routes['/api/livekit/status'] as { GET: (request: Request) => Promise<Response> }

		const tokenResponse = await tokenRoute.POST(request('/api/livekit/token', { auction: COORDINATE, event: authEvent() }))
		expect(tokenResponse.status).toBe(200)
		const tokenBody = (await tokenResponse.json()) as { token: string; url: string }
		expect(tokenBody.url).toBe('ws://localhost:7880')
		expect(tokenBody.token.split('.')).toHaveLength(3)

		const startResponse = await startRoute.POST(request('/api/livekit/start', { auction: COORDINATE, event: authEvent({ path: '/api/livekit/start' }) }))
		expect(startResponse.status).toBe(200)
		expect(await startResponse.json()).toMatchObject({ egressId: 'EG_1', hlsUrl: expect.stringMatching(/^\/api\/livekit\/hls\/auction-[0-9a-f]{32}\/live\.m3u8$/) })

		const statusResponse = await statusRoute.GET(new Request(`http://localhost/api/livekit/status?auction=${encodeURIComponent(COORDINATE)}`))
		expect(statusResponse.status).toBe(200)
		expect(await statusResponse.json()).toMatchObject({ live: true })

		const stopResponse = await stopRoute.POST(request('/api/livekit/stop', { auction: COORDINATE, event: authEvent({ path: '/api/livekit/stop' }) }))
		expect(stopResponse.status).toBe(200)
		expect(await stopResponse.json()).toEqual({ stopped: 1 })
		expect(calls).toContain(`start:${roomNameForAuction(COORDINATE)}`)
	})

	test('refuses a non-seller', async () => {
		const routes = buildLiveKitRoutes({ config: CONFIG, egress })
		const tokenRoute = routes['/api/livekit/token'] as { POST: (request: Request) => Promise<Response> }
		const response = await tokenRoute.POST(
			request('/api/livekit/token', { auction: COORDINATE, event: authEvent({ secret: OTHER_SECRET }) }),
		)
		expect(response.status).toBe(403)
	})
})
