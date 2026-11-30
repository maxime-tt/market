/**
 * `egress.test.ts` — the SFU-registration race in `start()`.
 *
 * A client's `publish_track` resolves as soon as the track is published
 * **locally**. The SFU reports it to `ListParticipants` a moment later — about
 * 200ms on this deployment. The start route used to look exactly once, so a
 * seller who published and immediately called start lost the race and got
 * `livekit-no-published-video-track`, intermittently.
 *
 * These tests drive the real `start()` against a stubbed `fetch` that behaves
 * the way the SFU does: empty for the first few looks, then a video track.
 */

import { afterEach, describe, expect, mock, test } from 'bun:test'
import { createLiveKitEgressClient } from './egress'

const CONFIG = {
	url: 'ws://localhost:7880',
	apiUrl: 'http://localhost:7880',
	apiKey: 'devkey',
	apiSecret: 'devsecret',
	hlsDir: '/tmp/livekit-egress-test-hls',
	hlsBasePath: '/api/livekit/hls',
}

const ROOM = 'auction-race'

interface FetchCall {
	url: string
	body: unknown
}

/** A stub SFU: `emptyLooks` empty replies, then a participant with a camera track. */
function stubSfu(emptyLooks: number) {
	const calls: FetchCall[] = []
	let looks = 0
	const realFetch = globalThis.fetch
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
		calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })

		if (url.includes('ListParticipants')) {
			looks += 1
			const participants =
				looks <= emptyLooks
					? [{ identity: 'seller', tracks: [] }]
					: [
							{
								identity: 'seller',
								tracks: [
									{ type: 'AUDIO', sid: 'TR_audio' },
									{ type: 'VIDEO', sid: 'TR_video' },
								],
							},
						]
			return new Response(JSON.stringify({ participants }), { status: 200 })
		}
		if (url.includes('StartTrackCompositeEgress')) {
			return new Response(JSON.stringify({ egress_id: 'EG_test', room_name: ROOM, status: 'EGRESS_STARTING' }), { status: 200 })
		}
		return new Response('{}', { status: 200 })
	}) as typeof globalThis.fetch
	return { calls, restore: () => { globalThis.fetch = realFetch }, looks: () => looks }
}

let restore: (() => void) | null = null
afterEach(() => {
	restore?.()
	restore = null
	mock.restore()
})

describe('createLiveKitEgressClient > start', () => {
	test('waits out the SFU lag instead of failing on the first look', async () => {
		// Three empty looks: exactly the window that used to fail the start.
		const sfu = stubSfu(3)
		restore = sfu.restore

		const info = await createLiveKitEgressClient(CONFIG).start(ROOM)

		expect(info.egressId).toBe('EG_test')
		expect(sfu.looks()).toBe(4)
	})

	test('passes the track the SFU finally reported, not the first empty answer', async () => {
		const sfu = stubSfu(2)
		restore = sfu.restore

		await createLiveKitEgressClient(CONFIG).start(ROOM)

		const start = sfu.calls.find((c) => c.url.includes('StartTrackCompositeEgress'))
		expect(start).toBeDefined()
		expect(start!.body).toMatchObject({ room_name: ROOM, video_track_id: 'TR_video', audio_track_id: 'TR_audio' })
	})

	test('succeeds immediately when the track is already there', async () => {
		const sfu = stubSfu(0)
		restore = sfu.restore

		const info = await createLiveKitEgressClient(CONFIG).start(ROOM)

		expect(info.egressId).toBe('EG_test')
		expect(sfu.looks()).toBe(1)
	})

	test('still fails, after a bounded wait, when the seller never publishes', async () => {
		// The deadline is 4s; this asserts the error survives the retry loop.
		const sfu = stubSfu(Number.MAX_SAFE_INTEGER)
		restore = sfu.restore

		const started = Date.now()
		await expect(createLiveKitEgressClient(CONFIG).start(ROOM)).rejects.toThrow('livekit-no-published-video-track')
		const elapsed = Date.now() - started
		expect(elapsed).toBeGreaterThanOrEqual(3_000)
		expect(elapsed).toBeLessThan(8_000)
		expect(sfu.calls.some((c) => c.url.includes('StartTrackCompositeEgress'))).toBe(false)
	}, 15_000)

	test('a failing ListParticipants still surfaces its own error, not the race message', async () => {
		const realFetch = globalThis.fetch
		globalThis.fetch = (async () => new Response('nope', { status: 500 })) as unknown as typeof globalThis.fetch
		restore = () => { globalThis.fetch = realFetch }

		await expect(createLiveKitEgressClient(CONFIG).start(ROOM)).rejects.toThrow('livekit-list-participants: 500')
	})
})
