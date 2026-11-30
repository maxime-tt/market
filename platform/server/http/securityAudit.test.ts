import { describe, expect, test, beforeEach } from 'bun:test'
import { mkdtempSync, writeFileSync, existsSync, readFileSync, statSync, readdirSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import {
	buildSecurityAuditRoutes,
	securityAuditPaths,
	outsideArgs,
	outsideDomain,
	readProgress,
	readSchedule,
	PROGRESS_STALE_SECONDS,
	writeSchedule,
} from './securityAudit'
import { nextDueAt, SCHEDULE_INTERVAL_SECONDS, SCHEDULE_SLACK_SECONDS } from '../../extensions/security-audit/schedule'
import { verifyNip98, NIP98_KIND, sha256Hex } from './nip98'
import { createAdminSessions, MAX_SESSIONS, sessionCookie, sessionToken, SESSION_TTL_SECONDS } from './adminSession'

type Handler = (req: Request) => Response | Promise<Response>

const sk = generateSecretKey()
const pk = getPublicKey(sk)
const base = 'https://reckless.example'

function sign(url: string, method: string, opts: { kind?: number; at?: number; key?: Uint8Array; body?: string } = {}) {
	const event = finalizeEvent(
		{
			kind: opts.kind ?? NIP98_KIND,
			created_at: opts.at ?? Math.floor(Date.now() / 1000),
			tags: [['u', url], ['method', method], ...(opts.body === undefined ? [] : [['payload', sha256Hex(opts.body)]])],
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

describe('security audit routes', () => {
	let dir: string
	let routes: Record<string, Record<string, Handler>>
	let added: boolean
	let outsideRuns: string[]
	let finishOutside: (code: number) => void
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'ca-'))
		added = true
		outsideRuns = []
		routes = buildSecurityAuditRoutes({
			paths: () => securityAuditPaths(join(dir, 'latest.json')),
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

describe('security audit progress', () => {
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
		routes = buildSecurityAuditRoutes({
			paths: () => securityAuditPaths(join(dir, 'latest.json')),
			isAdmin: (p) => p === pk,
			isAdded: () => true,
			siteUrl: () => 'https://shop.example.com',
			runOutside: () => new Promise(() => {}),
		}) as unknown as Record<string, Record<string, Handler>>
	})
	const get = (auth?: string) => routes['/api/admin/security'].GET(req('/api/admin/security', 'GET', auth))

	test('progress files sit next to the report, one per kind of run', () => {
		const p = securityAuditPaths('/data/ca/latest.json', '')
		expect(p.flag).toBe('/data/ca/run-requested')
		expect(p.schedule).toBe('/data/ca/schedule.json')
		expect(p.progress).toBe('/data/ca/progress.json')
		expect(p.outsideProgress).toBe('/data/ca/outside-progress.json')
		const args = outsideArgs('shop.example.com', p)
		expect(args.slice(args.indexOf('--progress'), args.indexOf('--progress') + 2)).toEqual(['--progress', '/data/ca/outside-progress.json'])
	})
	test('reads both deployment environment settings by default', () => {
		const oldReport = process.env.SECURITY_AUDIT_FILE
		const oldRequests = process.env.SECURITY_AUDIT_REQUEST_DIR
		try {
			process.env.SECURITY_AUDIT_FILE = '/data/published/latest.json'
			process.env.SECURITY_AUDIT_REQUEST_DIR = '/data/requests'
			expect(securityAuditPaths()).toMatchObject({ report: '/data/published/latest.json', flag: '/data/requests/run-requested' })
			delete process.env.SECURITY_AUDIT_REQUEST_DIR
			expect(securityAuditPaths().flag).toBe('/data/published/run-requested')
		} finally {
			if (oldReport === undefined) delete process.env.SECURITY_AUDIT_FILE
			else process.env.SECURITY_AUDIT_FILE = oldReport
			if (oldRequests === undefined) delete process.env.SECURITY_AUDIT_REQUEST_DIR
			else process.env.SECURITY_AUDIT_REQUEST_DIR = oldRequests
		}
	})
	test('split paths serve trusted full progress and keep web writes out of the report directory', async () => {
		const published = join(dir, 'published')
		const requests = join(dir, 'requests')
		const p = securityAuditPaths(join(published, 'latest.json'), requests)
		mkdirSync(published)
		mkdirSync(requests)
		writeFileSync(p.report, JSON.stringify({ source: 'full' }))
		writeFileSync(p.progress, progress({ done: 7 }))
		writeFileSync(join(requests, 'latest.json'), JSON.stringify({ source: 'app' }))
		writeFileSync(join(requests, 'progress.json'), progress({ done: 9 }))
		writeFileSync(p.outside, JSON.stringify({ source: 'outside' }))
		writeFileSync(p.outsideProgress, progress({ scope: 'outside', done: 2, total: 3 }))
		let outsideState: string | undefined
		const splitRoutes = buildSecurityAuditRoutes({
			paths: () => p,
			isAdmin: (key) => key === pk,
			isAdded: () => true,
			siteUrl: () => 'https://shop.example.com',
			runOutside: async (_domain, paths) => {
				outsideState = paths.outsideState
				return 0
			},
		}) as unknown as Record<string, Record<string, Handler>>
		const status = '/api/admin/security'
		const run = `${status}/run`
		const schedule = `${status}/schedule`
		const response = await splitRoutes[run].POST(req(run, 'POST', sign(`${base}${run}`, 'POST')))
		expect(response.status).toBe(202)
		expect(await response.json()).toMatchObject({ requested: true, outsideStarted: true })
		expect(outsideState).toBe(join(requests, 'outside-state'))
		const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? ''
		const scheduleResponse = await splitRoutes[schedule].PUT(
			new Request(`${base}${schedule}`, {
				method: 'PUT',
				headers: { cookie, 'x-security-audit': '1', 'content-type': 'application/json' },
				body: JSON.stringify({ frequency: 'daily' }),
			}),
		)
		expect(scheduleResponse.status).toBe(200)
		expect(existsSync(join(requests, 'run-requested'))).toBe(true)
		expect(JSON.parse(readFileSync(join(requests, 'schedule.json'), 'utf8'))).toMatchObject({ frequency: 'daily' })
		expect(readdirSync(published).sort()).toEqual(['latest.json', 'progress.json'])
		const body = await (await splitRoutes[status].GET(req(status, 'GET', sign(`${base}${status}`, 'GET')))).json()
		expect(body).toMatchObject({
			report: { source: 'full' },
			progress: { done: 7 },
			outside: { source: 'outside' },
			outsideProgress: { done: 2 },
		})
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
	test('serves the ids of the tests already done (scanner 1.4.1)', async () => {
		writeFileSync(join(dir, 'progress.json'), progress({ done: 2, current_id: 'egress', completed_ids: ['ports', 'firewall'] }))
		const body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(body.progress.completedIds).toEqual(['ports', 'firewall'])
	})
	test('completed ids: an empty list from older scanners, and only well-formed ids, once, up to the total', () => {
		const path = join(dir, 'progress.json')
		writeFileSync(path, progress())
		expect(readProgress(path)?.completedIds).toEqual([])
		writeFileSync(path, progress({ total: 3, completed_ids: ['ports', 'ports', '<script>', 7, 'ssh', 'tls', 'web', 'disk'] }))
		expect(readProgress(path)?.completedIds).toEqual(['ports', 'ssh', 'tls'])
		writeFileSync(path, progress({ completed_ids: 'ports' }))
		expect(readProgress(path)?.completedIds).toEqual([])
	})
	test('passes on only known fields', async () => {
		writeFileSync(join(dir, 'progress.json'), progress({ findings: [{ title: 'nsec1…' }], current_name: '<img src=x>', done: 99 }))
		const body = await (await get(sign(`${base}/api/admin/security`, 'GET'))).json()
		expect(Object.keys(body.progress).sort()).toEqual([
			'completedIds',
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
		routes = buildSecurityAuditRoutes({
			paths: () => securityAuditPaths(join(dir, 'latest.json')),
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
	const tokenOf = (res: Response) => /sa_session=([^;]*)/.exec(cookieOf(res))?.[1] ?? ''
	async function login() {
		const res = await call('/api/admin/security', 'GET', { authorization: sign(`${base}/api/admin/security`, 'GET') })
		expect(res.status).toBe(200)
		return tokenOf(res)
	}

	test('a good signature issues an HttpOnly, Secure, SameSite=Strict cookie for 30 minutes', async () => {
		const res = await call('/api/admin/security', 'GET', { authorization: sign(`${base}/api/admin/security`, 'GET') })
		const cookie = cookieOf(res)
		expect(cookie).toMatch(/^sa_session=[A-Za-z0-9_-]{43}; /)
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
		const res = await call('/api/admin/security', 'GET', { cookie: `other=1; sa_session=${token}` })
		expect(res.status).toBe(200)
		expect(res.headers.get('set-cookie')).toBeNull()
		expect((await res.json()).report).toBeNull()
	})
	test('Run now works with the cookie and the custom header', async () => {
		const token = await login()
		const res = await call('/api/admin/security/run', 'POST', { cookie: `sa_session=${token}`, 'x-security-audit': '1' })
		expect(res.status).toBe(202)
		expect(existsSync(join(dir, 'run-requested'))).toBe(true)
	})
	test('Run now with the cookie but without the custom header is refused', async () => {
		const token = await login()
		const res = await call('/api/admin/security/run', 'POST', { cookie: `sa_session=${token}` })
		expect(res.status).toBe(401)
		expect(existsSync(join(dir, 'run-requested'))).toBe(false)
		expect((await call('/api/admin/security/run', 'POST', { cookie: `sa_session=${token}`, 'x-security-audit': 'yes' })).status).toBe(401)
	})
	test('an expired cookie is refused', async () => {
		const token = await login()
		clock += SESSION_TTL_SECONDS * 1000 + 1
		const res = await call('/api/admin/security', 'GET', { cookie: `sa_session=${token}` })
		expect(res.status).toBe(401)
		expect(await res.json()).toEqual({ error: 'missing-auth' })
	})
	test('an unknown or malformed cookie is refused', async () => {
		expect((await call('/api/admin/security', 'GET', { cookie: `sa_session=${'A'.repeat(43)}` })).status).toBe(401)
		expect((await call('/api/admin/security', 'GET', { cookie: 'sa_session=../../etc' })).status).toBe(401)
	})
	test('removing the admin ends the session', async () => {
		const token = await login()
		admins.delete(pk)
		const res = await call('/api/admin/security', 'GET', { cookie: `sa_session=${token}` })
		expect(res.status).toBe(403)
		expect(cookieOf(res)).toContain('Max-Age=0')
		admins.add(pk)
		expect((await call('/api/admin/security', 'GET', { cookie: `sa_session=${token}` })).status).toBe(401)
	})
	test('removing the plugin refuses even a live session', async () => {
		const token = await login()
		added = false
		expect((await call('/api/admin/security', 'GET', { cookie: `sa_session=${token}` })).status).toBe(404)
		expect((await call('/api/admin/security/run', 'POST', { cookie: `sa_session=${token}`, 'x-security-audit': '1' })).status).toBe(404)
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
		expect(sessionToken(new Request(base, { headers: { cookie: `a=1; sa_session=${token}; b=2` } }))).toBe(token)
		expect(sessionToken(new Request(base, { headers: { cookie: `xsa_session=${token}` } }))).toBeNull()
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

describe('automatic check schedule', () => {
	let dir: string
	let routes: Record<string, Record<string, Handler>>
	let admins: Set<string>
	let added: boolean
	const path = '/api/admin/security/schedule'
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'ca-schedule-'))
		admins = new Set([pk])
		added = true
		routes = buildSecurityAuditRoutes({
			paths: () => securityAuditPaths(join(dir, 'latest.json')),
			isAdmin: (p) => admins.has(p),
			isAdded: () => added,
			siteUrl: () => undefined,
			runOutside: () => new Promise(() => {}),
			sessions: createAdminSessions(),
		}) as unknown as Record<string, Record<string, Handler>>
	})
	const call = (method: string, headers: Record<string, string> = {}, body?: string) =>
		routes[path][method](new Request(`${base}${path}`, { method, headers, body }))
	const json = { 'content-type': 'application/json' }
	async function login() {
		const res = await call('GET', { authorization: sign(`${base}${path}`, 'GET') })
		expect(res.status).toBe(200)
		return /sa_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? ''
	}
	const put = (token: string, body: unknown, headers: Record<string, string> = {}) =>
		call('PUT', { cookie: `sa_session=${token}`, 'x-security-audit': '1', ...json, ...headers }, JSON.stringify(body))
	const file = () => join(dir, 'schedule.json')

	test('GET defaults to weekly, with no last run, and says whether the server audit is installed', async () => {
		const res = await call('GET', { authorization: sign(`${base}${path}`, 'GET') })
		const body = await res.json()
		expect(body).toMatchObject({ frequency: 'weekly', updatedAt: null, updatedBy: null, lastRunAt: null, installed: false })
		expect(body.nextDueAt).toBeGreaterThan(body.now)
		writeFileSync(join(dir, 'latest.json'), JSON.stringify({ time: '2026-11-23T06:02:00+00:00' }))
		const after = await (await call('GET', { authorization: sign(`${base}${path}`, 'GET') })).json()
		expect(after.installed).toBe(true)
		expect(after.lastRunAt).toBe(Date.parse('2026-11-23T06:02:00Z') / 1000)
	})
	test('GET falls back to weekly for a broken or unknown file', async () => {
		const token = await login()
		for (const content of ['{nope', JSON.stringify({ frequency: 'hourly' }), JSON.stringify(['daily'])]) {
			writeFileSync(file(), content)
			const body = await (await call('GET', { cookie: `sa_session=${token}` })).json()
			expect(body.frequency).toBe('weekly')
			expect(body.updatedBy).toBeNull()
		}
	})
	test('PUT with the session and header saves atomically, mode 640, and answers with the new schedule', async () => {
		const token = await login()
		const res = await put(token, { frequency: 'daily' })
		expect(res.status).toBe(200)
		expect(res.headers.get('set-cookie')).toBeNull()
		const body = await res.json()
		expect(body.frequency).toBe('daily')
		expect(body.updatedBy).toBe(pk)
		const saved = JSON.parse(readFileSync(file(), 'utf8'))
		expect(Object.keys(saved).sort()).toEqual(['frequency', 'updated_at', 'updated_by'])
		expect(saved).toMatchObject({ frequency: 'daily', updated_by: pk })
		expect(Math.abs(saved.updated_at - Date.now() / 1000)).toBeLessThan(5)
		expect(statSync(file()).mode & 0o777).toBe(0o640)
		expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
		expect((await (await call('GET', { cookie: `sa_session=${token}` })).json()).frequency).toBe('daily')
	})
	test('PUT also works with a NIP-98 signature', async () => {
		const body = JSON.stringify({ frequency: 'monthly' })
		const res = await call('PUT', { authorization: sign(`${base}${path}`, 'PUT', { body }), ...json }, body)
		expect(res.status).toBe(200)
		expect(JSON.parse(readFileSync(file(), 'utf8')).frequency).toBe('monthly')
	})
	test('a signed schedule write requires a matching payload and must not start a session otherwise', async () => {
		const body = JSON.stringify({ frequency: 'daily' })
		for (const signed of [undefined, JSON.stringify({ frequency: 'weekly' })]) {
			const res = await call('PUT', { ...json, authorization: sign(`${base}${path}`, 'PUT', { body: signed }) }, body)
			expect(res.status).toBe(401)
			expect(res.headers.get('set-cookie')).toBeNull()
			expect(existsSync(file())).toBe(false)
		}
	})
	test.each([
		['an unknown frequency', { frequency: 'hourly' }],
		['extra keys', { frequency: 'daily', updated_by: 'f'.repeat(64) }],
		['a number', { frequency: 1 }],
		['an array', ['daily']],
		['no frequency', {}],
	])('PUT rejects %s', async (_name, body) => {
		const token = await login()
		const res = await put(token, body)
		expect(res.status).toBe(400)
		expect(existsSync(file())).toBe(false)
	})
	test('PUT rejects a body that is not JSON, or is too big', async () => {
		const token = await login()
		expect((await put(token, { frequency: 'daily' }, { 'content-type': 'text/plain' })).status).toBe(400)
		expect((await put(token, { frequency: 'daily', pad: 'x'.repeat(300) })).status).toBe(400)
		const raw = await call('PUT', { cookie: `sa_session=${token}`, 'x-security-audit': '1', ...json }, '{"frequency":')
		expect(raw.status).toBe(400)
		expect(existsSync(file())).toBe(false)
	})
	test('PUT with the cookie but without the custom header is refused', async () => {
		const token = await login()
		const res = await call('PUT', { cookie: `sa_session=${token}`, ...json }, JSON.stringify({ frequency: 'daily' }))
		expect(res.status).toBe(401)
		expect(existsSync(file())).toBe(false)
	})
	test('an admin removed after login can no longer read or change it', async () => {
		const token = await login()
		admins.clear()
		expect((await put(token, { frequency: 'daily' })).status).toBe(403)
		// …and that session is gone, so a signature is needed again (which fails the admin check too).
		expect((await call('GET', { cookie: `sa_session=${token}` })).status).toBe(401)
		expect((await call('GET', { authorization: sign(`${base}${path}`, 'GET') })).status).toBe(403)
		expect(existsSync(file())).toBe(false)
	})
	test('nothing without a login, and 404 once the plugin is removed', async () => {
		expect((await call('GET')).status).toBe(401)
		const token = await login()
		added = false
		expect((await put(token, { frequency: 'daily' })).status).toBe(404)
		expect((await call('GET', { cookie: `sa_session=${token}` })).status).toBe(404)
	})
	test('writeSchedule refuses anything but a known frequency and a hex pubkey', () => {
		expect(() => writeSchedule(file(), 'hourly' as never, pk)).toThrow()
		expect(() => writeSchedule(file(), 'daily', 'npub1nope')).toThrow()
		expect(existsSync(file())).toBe(false)
		writeSchedule(file(), 'weekly', pk, 1_800_000_000)
		expect(readSchedule(securityAuditPaths(join(dir, 'latest.json')), 1_800_000_000).updatedAt).toBe(1_800_000_000)
	})
})

describe('nextDueAt', () => {
	const hour = 3600
	const now = 1_800_000_000 - (1_800_000_000 % hour) + 600 // ten past an hour
	test('no run yet: the next hourly tick', () => {
		expect(nextDueAt(null, 'weekly', now)).toBe(now - 600 + hour)
	})
	test('interval less the slack, on the tick at or after it', () => {
		const last = now - 3 * 86400 - 120 // three days ago, two minutes earlier in the hour
		expect(nextDueAt(last, 'weekly', now)).toBe(Math.ceil((last + SCHEDULE_INTERVAL_SECONDS.weekly - SCHEDULE_SLACK_SECONDS) / hour) * hour)
		expect(nextDueAt(last, 'monthly', now) - nextDueAt(last, 'weekly', now)).toBe(23 * 86400)
	})
	test('overdue: the next tick from now', () => {
		expect(nextDueAt(now - 2 * 86400, 'daily', now)).toBe(now - 600 + hour)
	})
	test('a daily check stays at the same hour of the day', () => {
		const last = now - 600 + 180 // ran three minutes past the hour
		expect(nextDueAt(last, 'daily', now)).toBe(now - 600 + 86400)
	})
})
