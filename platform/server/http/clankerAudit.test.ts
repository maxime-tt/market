import { describe, expect, test, beforeEach } from 'bun:test'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { buildClankerAuditRoutes, clankerAuditPaths, outsideDomain } from './clankerAudit'
import { verifyNip98, NIP98_KIND } from './nip98'

type Handler = (req: Request) => Response | Promise<Response>

const sk = generateSecretKey()
const pk = getPublicKey(sk)
const base = 'https://reckless.example'

function sign(url: string, method: string, opts: { kind?: number; at?: number; key?: Uint8Array } = {}) {
	const event = finalizeEvent(
		{
			kind: opts.kind ?? NIP98_KIND,
			created_at: opts.at ?? Math.floor(Date.now() / 1000),
			tags: [
				['u', url],
				['method', method],
			],
			content: '',
		},
		opts.key ?? sk,
	)
	return `Nostr ${btoa(JSON.stringify(event))}`
}

function req(path: string, method = 'GET', auth?: string) {
	return new Request(`${base}${path}`, { method, headers: auth ? { authorization: auth } : {} })
}

describe('verifyNip98', () => {
	test('accepts a fresh, matching signature', () => {
		const r = verifyNip98(req('/api/admin/security', 'GET', sign(`${base}/api/admin/security`, 'GET')))
		expect(r).toEqual({ ok: true, pubkey: pk })
	})
	test('ignores scheme and host differences from a proxy', () => {
		const r = verifyNip98(req('/api/admin/security', 'GET', sign('http://127.0.0.1:3000/api/admin/security', 'GET')))
		expect(r.ok).toBe(true)
	})
	test.each([
		['no header', undefined, 'missing-auth'],
		['wrong kind', sign(`${base}/api/admin/security`, 'GET', { kind: 1 }), 'wrong-kind'],
		['old event', sign(`${base}/api/admin/security`, 'GET', { at: 1 }), 'expired'],
		['other path', sign(`${base}/api/config`, 'GET'), 'wrong-url'],
		['other method', sign(`${base}/api/admin/security`, 'POST'), 'wrong-method'],
		['garbage', 'Nostr !!!', 'bad-encoding'],
	])('rejects %s', (_name, auth, reason) => {
		const r = verifyNip98(req('/api/admin/security', 'GET', auth))
		expect(r).toEqual({ ok: false, reason })
	})
	test('rejects a tampered event', () => {
		const event = JSON.parse(atob(sign(`${base}/api/admin/security`, 'GET').slice(6)))
		event.pubkey = 'f'.repeat(64)
		const r = verifyNip98(req('/api/admin/security', 'GET', `Nostr ${btoa(JSON.stringify(event))}`))
		expect(r).toEqual({ ok: false, reason: 'bad-signature' })
	})
})

describe('clanker audit routes', () => {
	let dir: string
	let routes: Record<string, Record<string, Handler>>
	let added: boolean
	let outsideRuns: string[]
	let finishOutside: (code: number) => void
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'ca-'))
		added = true
		outsideRuns = []
		routes = buildClankerAuditRoutes({
			paths: () => clankerAuditPaths(join(dir, 'latest.json')),
			isAdmin: (p) => p === pk,
			isAdded: () => added,
			siteUrl: () => 'https://shop.example.com',
			runOutside: (domain, paths) => {
				outsideRuns.push(domain)
				return new Promise((resolve) => {
					finishOutside = (code) => {
						writeFileSync(paths.outside, JSON.stringify({ scope: 'outside', code }))
						resolve(code)
					}
				})
			},
		}) as unknown as Record<string, Record<string, Handler>>
	})
	const get = (auth?: string) => routes['/api/admin/security'].GET(req('/api/admin/security', 'GET', auth))
	const run = (auth?: string) => routes['/api/admin/security/run'].POST(req('/api/admin/security/run', 'POST', auth))

	test('401 without a signature, 403 for a non-admin', async () => {
		expect((await get()).status).toBe(401)
		const other = generateSecretKey()
		expect((await get(sign(`${base}/api/admin/security`, 'GET', { key: other }))).status).toBe(403)
	})
	test('serves null before the first run, then the report', async () => {
		let body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(body.report).toBeNull()
		writeFileSync(join(dir, 'latest.json'), JSON.stringify({ score: 92 }))
		body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(body.report).toEqual({ score: 92 })
	})
	test('run writes the flag file', async () => {
		const res = await run(sign(`${base}/api/admin/security/run`, 'POST'))
		expect(res.status).toBe(202)
		expect(existsSync(join(dir, 'run-requested'))).toBe(true)
		const body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(typeof body.requestedAt).toBe('number')
	})
	test('run is refused without admin', async () => {
		expect((await run()).status).toBe(401)
		expect(existsSync(join(dir, 'run-requested'))).toBe(false)
	})

	test('404 until the site adds the plugin, even for an admin', async () => {
		added = false
		const res = await get(sign(`${base}/api/admin/security`, 'GET'))
		expect(res.status).toBe(404)
		expect(await res.json()).toEqual({ error: 'plugin-not-added' })
		expect((await run(sign(`${base}/api/admin/security/run`, 'POST'))).status).toBe(404)
		expect(existsSync(join(dir, 'run-requested'))).toBe(false)
	})
	test('run starts one outside-in check and serves its result', async () => {
		const first = await (await run(sign(`${base}/api/admin/security/run`, 'POST'))).json()
		expect(first.outsideStarted).toBe(true)
		const again = await (await run(sign(`${base}/api/admin/security/run`, 'POST'))).json()
		expect(again.outsideStarted).toBe(false)
		expect(outsideRuns).toEqual(['shop.example.com'])
		let body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(body.outsideRunning).toBe(true)
		expect(body.outside).toBeNull()
		finishOutside(1)
		await new Promise((r) => setTimeout(r, 5))
		body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(body.outsideRunning).toBe(false)
		expect(body.outside).toEqual({ scope: 'outside', code: 1 })
	})
})

describe('outsideDomain', () => {
	test('prefers the site URL, falls back to the Host header', () => {
		expect(outsideDomain('https://Reckless.Plebeian.app/', 'other.example')).toBe('reckless.plebeian.app')
		expect(outsideDomain(undefined, 'shop.example.com')).toBe('shop.example.com')
	})
	test('refuses ports, localhost, IPs-as-labels and junk', () => {
		expect(outsideDomain(undefined, 'localhost:3000')).toBeNull()
		expect(outsideDomain(undefined, 'localhost')).toBeNull()
		expect(outsideDomain('not a url', '--help')).toBeNull()
		expect(outsideDomain(undefined, null)).toBeNull()
	})
})
