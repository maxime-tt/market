import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure'
import { buildPlan, DEFAULT_SETTINGS } from '../../extensions/fake-auctions/plan'
import { createFakeAuctionService, signLot, siteOrigin, type FakeAuctionDeps } from './fakeAuctions'
import { NIP98_KIND, sha256Hex } from './nip98'

const base = 'https://reckless.example'
const API = '/api/admin/fake-auctions'
const RELAY = 'wss://relay.reckless.example'
const MINT = 'https://reckless.example/mint'
const adminSk = generateSecretKey()
const adminPk = getPublicKey(adminSk)
const T0 = 1_800_000_000

type Handler = (req: Request) => Response | Promise<Response>
type Routes = Record<string, Record<string, Handler> | Handler>

function auth(path: string, method: string, body?: string, key = adminSk) {
	const tags = [
		['u', `${base}${path}`],
		['method', method],
	]
	if (body !== undefined) tags.push(['payload', sha256Hex(body)])
	const event = finalizeEvent({ kind: NIP98_KIND, created_at: Math.floor(Date.now() / 1000), tags, content: '' }, key)
	return `Nostr ${btoa(JSON.stringify(event))}`
}

let file: string
let added: boolean
let clock: number
let published: Event[]

function service(extra: Partial<FakeAuctionDeps> = {}) {
	const svc = createFakeAuctionService({
		autoStart: false,
		path: () => file,
		now: () => clock,
		random: () => 0.5,
		relayUrl: () => RELAY,
		publish: mock(async (event: Event) => {
			published.push(event)
		}),
		readMint: async () => MINT,
		isAdded: () => added,
		isAdmin: (pk) => pk === adminPk,
		siteUrl: () => base,
		...extra,
	})
	return { ...svc, r: svc.routes as Routes }
}

const method = (r: Routes, path: string, m: string) => (r[path] as Record<string, Handler>)[m]

async function start(r: Routes, settings: unknown = { count: 3, durations: [300, 420], spanSec: 3600 }, key = adminSk) {
	const body = JSON.stringify(settings)
	return method(
		r,
		`${API}/start`,
		'POST',
	)(
		new Request(`${base}${API}/start`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: auth(`${API}/start`, 'POST', body, key) },
			body,
		}),
	)
}
const stop = (r: Routes) =>
	method(
		r,
		`${API}/stop`,
		'POST',
	)(new Request(`${base}${API}/stop`, { method: 'POST', headers: { authorization: auth(`${API}/stop`, 'POST') } }))

beforeEach(() => {
	file = join(mkdtempSync(join(tmpdir(), 'fake-auctions-')), 'fake-auctions.json')
	added = true
	clock = T0
	published = []
})

describe('fake auction routes', () => {
	test('404 until the plugin is added', async () => {
		added = false
		const { r } = service()
		expect((await start(r)).status).toBe(404)
		expect((await method(r, API, 'GET')(new Request(`${base}${API}`))).status).toBe(404)
	})

	test('non-admins are refused', async () => {
		const { r } = service()
		expect((await start(r, undefined, generateSecretKey())).status).toBe(403)
		expect((await method(r, API, 'GET')(new Request(`${base}${API}`))).status).toBe(401)
	})

	test('bad settings are refused in plain words', async () => {
		const { r } = service()
		const res = await start(r, { count: 0, durations: [300], spanSec: 0 })
		expect(res.status).toBe(400)
		expect(((await res.json()) as { error: string }).error).toContain('between')
	})

	test('start plans the lots, keeps the key private and sets a session cookie', async () => {
		const { r } = service()
		const res = await start(r)
		expect(res.status).toBe(201)
		expect(res.headers.get('set-cookie')).toContain(`Path=${API}`)
		const body = (await res.json()) as { runs: { lots: { status: string; startAt: number }[] }[]; sellerPubkey: string }
		expect(body.runs[0].lots).toHaveLength(3)
		expect(body.runs[0].lots.map((l) => l.startAt)).toEqual([T0, T0 + 1800, T0 + 3600])
		expect(JSON.stringify(body)).not.toContain('sellerSecret')
		expect(statSync(file).mode & 0o777).toBe(0o600)
	})

	test('tick publishes due lots, once, as kind 1440 on the site relay', async () => {
		const { r, tick } = service()
		await start(r)
		await tick()
		const lots = published.filter((e) => e.kind === 1440)
		expect(published.filter((e) => e.kind === 0)).toHaveLength(1)
		expect(lots).toHaveLength(1)
		expect(verifyEvent(lots[0])).toBe(true)
		const content = JSON.parse(lots[0].content) as Record<string, unknown>
		expect(JSON.stringify(content)).toContain(MINT)
		expect(JSON.stringify(lots[0])).toContain(RELAY)
		await tick()
		expect(published.filter((e) => e.kind === 1440)).toHaveLength(1)
		clock = T0 + 1800
		await tick()
		expect(published.filter((e) => e.kind === 1440)).toHaveLength(2)
	})

	test('lots missed while the server was down are skipped', async () => {
		const { r, tick } = service()
		await start(r, { count: 3, durations: [300], spanSec: 3600 })
		await tick() // the first lot goes out at Start
		clock = T0 + 5 * 3600
		await tick()
		expect(published.filter((e) => e.kind === 1440)).toHaveLength(1)
		const body = (await (
			await method(r, API, 'GET')(new Request(`${base}${API}`, { headers: { authorization: auth(API, 'GET') } }))
		).json()) as {
			runs: { lots: { status: string }[] }[]
		}
		expect(body.runs[0].lots.map((l) => l.status)).toEqual(['live', 'skipped', 'skipped'])
	})

	test('stop cancels the lots still waiting', async () => {
		const { r, tick } = service()
		await start(r)
		await tick()
		const body = (await (await stop(r)).json()) as { runs: { lots: { status: string }[] }[] }
		expect(body.runs[0].lots.map((l) => l.status)).toEqual(['live', 'cancelled', 'cancelled'])
		clock = T0 + 3600
		await tick()
		expect(published.filter((e) => e.kind === 1440)).toHaveLength(1)
	})

	test('the lot photos are served, nothing else', async () => {
		const { r } = service()
		const image = r['/plugins/fake-auctions/:file'] as (req: Request & { params?: Record<string, string> }) => Promise<Response>
		const ok = await image(
			Object.assign(new Request(`${base}/plugins/fake-auctions/laser-gnome.jpg`), { params: { file: 'laser-gnome.jpg' } }),
		)
		expect(ok.status).toBe(200)
		expect(ok.headers.get('content-type')).toBe('image/jpeg')
		const bad = await image(Object.assign(new Request(`${base}/plugins/fake-auctions/x`), { params: { file: '../manifest.ts' } }))
		expect(bad.status).toBe(404)
	})
})

describe('signLot', () => {
	test('every planned lot passes the chain create rules', () => {
		const secret = generateSecretKey()
		for (const lot of buildPlan({ ...DEFAULT_SETTINGS, count: 30 }, T0, Math.random)) {
			const event = signLot(lot, secret, { mintUrl: MINT, relayUrl: RELAY, imageBase: base, now: T0 })
			expect(event.kind).toBe(1440)
			expect(verifyEvent(event)).toBe(true)
		}
	})
})

describe('siteOrigin', () => {
	test('settings first, then the https host, never plain http elsewhere', () => {
		expect(siteOrigin('https://shop.example/x', new Request('http://a/'))).toBe('https://shop.example')
		expect(siteOrigin(undefined, new Request('http://a/', { headers: { host: 'b.example' } }))).toBe('https://b.example')
		expect(siteOrigin('http://shop.example', new Request('http://a/', { headers: { host: '' } }))).toBe(null)
	})
})
