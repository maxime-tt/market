import { describe, expect, test, beforeEach } from 'bun:test'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import {
	buildClankerAuditRoutes,
	clankerAuditPaths,
	outsideArgs,
	outsideDomain,
	readProgress,
	PROGRESS_STALE_SECONDS,
} from './clankerAudit'
import { verifyNip98, NIP98_KIND } from './nip98'
import { createAdminSessions, MAX_SESSIONS, sessionCookie, sessionToken, SESSION_TTL_SECONDS } from './adminSession'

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

describe('clanker audit progress', () => {
	let dir: string
	let routes: Record<string, Record<string, Handler>>
	const now = () => Math.floor(Date.now() / 1000)
	const progress = (over: Record<string, unknown> = {}) =>
		JSON.stringify({
			run_id: '20261129-060000',
			scope: 'full',
			state: 'running',
			started_at: now() - 75,
			updated_at: now() - 3,
			total: 16,
			done: 9,
			current_id: 'secrets',
			current_name: 'Secrets in plain text',
			...over,
		})
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'ca-progress-'))
		routes = buildClankerAuditRoutes({
			paths: () => clankerAuditPaths(join(dir, 'latest.json')),
			isAdmin: (p) => p === pk,
			isAdded: () => true,
			siteUrl: () => 'https://shop.example.com',
			runOutside: () => new Promise(() => {}),
		}) as unknown as Record<string, Record<string, Handler>>
	})
	const get = (auth?: string) => routes['/api/admin/security'].GET(req('/api/admin/security', 'GET', auth))

	test('progress files sit next to the report, one per kind of run', () => {
		const p = clankerAuditPaths('/data/ca/latest.json')
		expect(p.progress).toBe('/data/ca/progress.json')
		expect(p.outsideProgress).toBe('/data/ca/outside-progress.json')
		const args = outsideArgs('shop.example.com', p)
		expect(args.slice(args.indexOf('--progress'), args.indexOf('--progress') + 2)).toEqual(['--progress', '/data/ca/outside-progress.json'])
	})
	test('null before any run', async () => {
		const body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(body.progress).toBeNull()
		expect(body.outsideProgress).toBeNull()
	})
	test('serves the running test, count and times', async () => {
		writeFileSync(join(dir, 'progress.json'), progress())
		writeFileSync(
			join(dir, 'outside-progress.json'),
			progress({ scope: 'outside', total: 3, done: 1, current_id: 'web', current_name: 'Web exposure' }),
		)
		const body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(body.progress).toMatchObject({
			state: 'running',
			total: 16,
			done: 9,
			currentId: 'secrets',
			currentName: 'Secrets in plain text',
			stale: false,
		})
		expect(body.progress.startedAt).toBe(now() - 75)
		expect(body.outsideProgress).toMatchObject({ total: 3, done: 1, currentName: 'Web exposure' })
	})
	test('passes on only known fields', async () => {
		writeFileSync(join(dir, 'progress.json'), progress({ findings: [{ title: 'nsec1…' }], current_name: '<img src=x>', done: 99 }))
		const body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(Object.keys(body.progress).sort()).toEqual([
			'currentId',
			'currentName',
			'done',
			'runId',
			'stale',
			'startedAt',
			'state',
			'total',
			'updatedAt',
		])
		expect(body.progress.currentName).toBeNull()
		expect(body.progress.done).toBe(16)
		expect(JSON.stringify(body.progress)).not.toContain('nsec')
	})
	test('a running file with no update for over 10 minutes is stale', () => {
		const path = join(dir, 'progress.json')
		writeFileSync(path, progress({ updated_at: now() - PROGRESS_STALE_SECONDS - 1 }))
		expect(readProgress(path)?.stale).toBe(true)
		writeFileSync(path, progress({ updated_at: now() - PROGRESS_STALE_SECONDS + 30 }))
		expect(readProgress(path)?.stale).toBe(false)
		writeFileSync(path, progress({ state: 'done', updated_at: 1 }))
		expect(readProgress(path)?.stale).toBe(false)
	})
	test('ignores a broken or partial file', () => {
		const path = join(dir, 'progress.json')
		writeFileSync(path, '{"state": "running"')
		expect(readProgress(path)).toBeNull()
		writeFileSync(path, JSON.stringify({ state: 'exploded', started_at: 1, total: 1 }))
		expect(readProgress(path)).toBeNull()
	})
	test('needs an admin like the rest', async () => {
		writeFileSync(join(dir, 'progress.json'), progress())
		const res = await get(sign(`${base}/api/admin/security`, 'GET', { key: generateSecretKey() }))
		expect(res.status).toBe(403)
		expect(JSON.stringify(await res.json())).not.toContain('Secrets in plain text')
	})
})

describe('admin session cookie', () => {
	let dir: string
	let routes: Record<string, Record<string, Handler>>
	let admins: Set<string>
	let added: boolean
	let clock: number
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'ca-session-'))
		admins = new Set([pk])
		added = true
		clock = 1_800_000_000_000
		routes = buildClankerAuditRoutes({
			paths: () => clankerAuditPaths(join(dir, 'latest.json')),
			isAdmin: (p) => admins.has(p),
			isAdded: () => added,
			siteUrl: () => undefined,
			runOutside: () => new Promise(() => {}),
			sessions: createAdminSessions({ now: () => clock }),
		}) as unknown as Record<string, Record<string, Handler>>
	})
	const call = (path: string, method: string, headers: Record<string, string> = {}) =>
		routes[path][method](new Request(`${base}${path}`, { method, headers }))
	const cookieOf = (res: Response) => res.headers.get('set-cookie') ?? ''
	const tokenOf = (res: Response) => /ca_session=([^;]*)/.exec(cookieOf(res))?.[1] ?? ''
	async function login() {
		const res = await call('/api/admin/security', 'GET', { authorization: sign(`${base}/api/admin/security`, 'GET') })
		expect(res.status).toBe(200)
		return tokenOf(res)
	}

	test('a good signature issues an HttpOnly, Secure, SameSite=Strict cookie for 30 minutes', async () => {
		const res = await call('/api/admin/security', 'GET', { authorization: sign(`${base}/api/admin/security`, 'GET') })
		const cookie = cookieOf(res)
		expect(cookie).toMatch(/^ca_session=[A-Za-z0-9_-]{43}; /)
		for (const part of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api/admin/security', `Max-Age=${SESSION_TTL_SECONDS}`])
			expect(cookie).toContain(part)
	})
	test('Secure is left off only for plain http on localhost', () => {
		const local = new Request('http://localhost:34567/api/admin/security')
		expect(sessionCookie('t', local)).not.toContain('Secure')
		expect(sessionCookie('t', new Request('http://shop.example.com/api/admin/security'))).toContain('Secure')
		expect(sessionCookie('t', new Request('http://localhost/x', { headers: { 'x-forwarded-proto': 'https' } }))).toContain('Secure')
	})
	test('the cookie alone then works, and issues no new cookie', async () => {
		const token = await login()
		const res = await call('/api/admin/security', 'GET', { cookie: `other=1; ca_session=${token}` })
		expect(res.status).toBe(200)
		expect(res.headers.get('set-cookie')).toBeNull()
		expect((await res.json()).report).toBeNull()
	})
	test('Run now works with the cookie and the custom header', async () => {
		const token = await login()
		const res = await call('/api/admin/security/run', 'POST', { cookie: `ca_session=${token}`, 'x-clanker-audit': '1' })
		expect(res.status).toBe(202)
		expect(existsSync(join(dir, 'run-requested'))).toBe(true)
	})
	test('Run now with the cookie but without the custom header is refused', async () => {
		const token = await login()
		const res = await call('/api/admin/security/run', 'POST', { cookie: `ca_session=${token}` })
		expect(res.status).toBe(401)
		expect(existsSync(join(dir, 'run-requested'))).toBe(false)
		expect((await call('/api/admin/security/run', 'POST', { cookie: `ca_session=${token}`, 'x-clanker-audit': 'yes' })).status).toBe(401)
	})
	test('an expired cookie is refused', async () => {
		const token = await login()
		clock += SESSION_TTL_SECONDS * 1000 + 1
		const res = await call('/api/admin/security', 'GET', { cookie: `ca_session=${token}` })
		expect(res.status).toBe(401)
		expect(await res.json()).toEqual({ error: 'missing-auth' })
	})
	test('an unknown or malformed cookie is refused', async () => {
		expect((await call('/api/admin/security', 'GET', { cookie: `ca_session=${'A'.repeat(43)}` })).status).toBe(401)
		expect((await call('/api/admin/security', 'GET', { cookie: 'ca_session=../../etc' })).status).toBe(401)
	})
	test('removing the admin ends the session', async () => {
		const token = await login()
		admins.delete(pk)
		const res = await call('/api/admin/security', 'GET', { cookie: `ca_session=${token}` })
		expect(res.status).toBe(403)
		expect(cookieOf(res)).toContain('Max-Age=0')
		admins.add(pk)
		expect((await call('/api/admin/security', 'GET', { cookie: `ca_session=${token}` })).status).toBe(401)
	})
	test('removing the plugin refuses even a live session', async () => {
		const token = await login()
		added = false
		expect((await call('/api/admin/security', 'GET', { cookie: `ca_session=${token}` })).status).toBe(404)
		expect((await call('/api/admin/security/run', 'POST', { cookie: `ca_session=${token}`, 'x-clanker-audit': '1' })).status).toBe(404)
	})
	test('a non-admin signature gets no cookie', async () => {
		const res = await call('/api/admin/security', 'GET', {
			authorization: sign(`${base}/api/admin/security`, 'GET', { key: generateSecretKey() }),
		})
		expect(res.status).toBe(403)
		expect(res.headers.get('set-cookie')).toBeNull()
	})
})

describe('admin sessions store', () => {
	test('caps its size, dropping the oldest, and sweeps expired ones', () => {
		let t = 0
		const s = createAdminSessions({ now: () => t, max: 3, ttlSeconds: 10 })
		const a = s.issue('a')
		s.issue('b')
		s.issue('c')
		s.issue('d')
		expect(s.lookup(a)).toBeNull()
		expect(s.size()).toBe(3)
		t = 10_001
		expect(s.size()).toBe(0)
		expect(MAX_SESSIONS).toBeGreaterThan(10)
	})
	test('tokens are random and 32 bytes', () => {
		const s = createAdminSessions()
		const a = s.issue('x')
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
		expect(s.issue('x')).not.toBe(a)
	})
	test('reads only its own cookie', () => {
		const token = 'B'.repeat(43)
		expect(sessionToken(new Request(base, { headers: { cookie: `a=1; ca_session=${token}; b=2` } }))).toBe(token)
		expect(sessionToken(new Request(base, { headers: { cookie: `xca_session=${token}` } }))).toBeNull()
		expect(sessionToken(new Request(base))).toBeNull()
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
