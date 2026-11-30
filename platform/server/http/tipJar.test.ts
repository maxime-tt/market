import { beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { buildTipJarRoutes, MAX_UNFUNDED, type AddressFunds, type TipJarDeps } from './tipJar'
import { NIP98_KIND } from './nip98'

// BIP84's published test account ("abandon … about", m/84'/0'/0').
const ZPUB = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs'
const FIRST = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'
const base = 'https://reckless.example'
const sk = generateSecretKey()
const pk = getPublicKey(sk)

type Handler = (req: Request) => Response | Promise<Response>
type Methods = Record<string, Handler>

function auth(path: string, method: string) {
	const event = finalizeEvent(
		{
			kind: NIP98_KIND,
			created_at: Math.floor(Date.now() / 1000),
			tags: [
				['u', `${base}${path}`],
				['method', method],
			],
			content: '',
		},
		sk,
	)
	return `Nostr ${btoa(JSON.stringify(event))}`
}

let file: string
let funded: Map<string, AddressFunds>
let added: boolean
let xpub: string | undefined

function routes(extra: Partial<TipJarDeps> = {}) {
	return buildTipJarRoutes({
		isAdded: () => added,
		xpub: () => xpub,
		file: () => file,
		funds: async (address) => funded.get(address) ?? { sats: 0, pendingSats: 0, confirmedAt: null },
		...extra,
	}) as Record<string, Methods>
}

const post = (r: Record<string, Methods>, body: unknown, headers: Record<string, string> = {}, ip = '1.1.1.1') =>
	r['/api/tip/onchain-address'].POST(
		new Request(`${base}/api/tip/onchain-address`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...headers },
			body: JSON.stringify(body),
		}),
	)

beforeEach(() => {
	file = join(mkdtempSync(join(tmpdir(), 'tipjar-')), 'onchain.json')
	funded = new Map()
	added = true
	xpub = ZPUB
})

describe('tip jar routes', () => {
	test('404 until the plugin is added', async () => {
		added = false
		const r = routes()
		expect((await r['/api/tip/status'].GET(new Request(`${base}/api/tip/status`))).status).toBe(404)
		expect((await post(r, {})).status).toBe(404)
		expect((await r['/api/tip/onchain'].GET(new Request(`${base}/api/tip/onchain`))).status).toBe(404)
	})

	test('status says whether onchain is set up', async () => {
		expect(await (await routes()['/api/tip/status'].GET(new Request(`${base}/api/tip/status`))).json()).toEqual({
			onchain: true,
			network: 'mainnet',
		})
		xpub = undefined
		expect(await (await routes()['/api/tip/status'].GET(new Request(`${base}/api/tip/status`))).json()).toEqual({
			onchain: false,
			network: null,
		})
		xpub = 'zprvAWgYBBk7JR8Gjrh4UJQ2uJdG1r3WNRRfURiABBE3RvMXYSrRJL62XuezvGdPvG6GFBZduosCc1YP5wixPox7zhZLfiUm8aunE96BBa4Kei5'
		expect((await post(routes(), {})).status).toBe(503)
	})

	test('hands out fresh addresses and names a signed-in tipper', async () => {
		const r = routes()
		const first = await (
			await post(r, { amount: 21_000, message: 'for the timer fix' }, { authorization: auth('/api/tip/onchain-address', 'POST') })
		).json()
		expect(first).toEqual({ address: FIRST, uri: `bitcoin:${FIRST}?amount=0.00021`, tipper: pk, amount: 21_000 })
		const second = await (await post(r, { anon: true }, { authorization: auth('/api/tip/onchain-address', 'POST') })).json()
		expect(second.address).not.toBe(FIRST)
		expect(second.tipper).toBeNull()
		const stored = JSON.parse(readFileSync(file, 'utf8'))
		expect(stored.nextIndex).toBe(2)
		expect(stored.addresses[0]).toMatchObject({ index: 0, tipper: pk, message: 'for the timer fix' })
		expect(statSync(file).mode & 0o777).toBe(0o600)
	})

	test('a bad signature is refused rather than silently dropped', async () => {
		expect((await post(routes(), {}, { authorization: 'Nostr bm9wZQ==' })).status).toBe(401)
	})

	test('never keeps more than MAX_UNFUNDED unpaid addresses', async () => {
		const r = routes()
		const seen = new Set<string>()
		for (let i = 0; i < MAX_UNFUNDED + 3; i++) seen.add((await (await post(r, {}, {}, `10.0.0.${i}`)).json()).address)
		expect(seen.size).toBe(MAX_UNFUNDED)
		expect(JSON.parse(readFileSync(file, 'utf8')).nextIndex).toBe(MAX_UNFUNDED)
	})

	test('rate limits one address per caller', async () => {
		const r = routes()
		let last = 0
		for (let i = 0; i < 21; i++) last = (await post(r, {})).status
		expect(last).toBe(429)
	})

	test('lists only addresses that received money', async () => {
		const r = routes()
		await post(r, { message: 'gm' })
		await post(r, {})
		funded.set(FIRST, { sats: 50_000, pendingSats: 0, confirmedAt: 1_700_000_000 })
		const fresh = routes()
		const { rows } = await (await fresh['/api/tip/onchain'].GET(new Request(`${base}/api/tip/onchain`))).json()
		expect(rows).toEqual([
			{
				address: FIRST,
				sats: 50_000,
				pendingSats: 0,
				tipper: null,
				message: 'gm',
				requestedAt: expect.any(Number),
				confirmedAt: 1_700_000_000,
			},
		])
	})
})
