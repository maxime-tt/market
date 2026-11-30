import { describe, expect, test } from 'bun:test'
import { createAdminFetch, type AdminMethod } from './adminFetch'

/** A fake server: 401 until a signed request arrives, then the "cookie" works. */
function setup() {
	let session = false
	const signs: Array<[string, AdminMethod, string?]> = []
	const calls: Array<{ url: string; init: RequestInit }> = []
	const fakeFetch = (async (url: string, init: RequestInit) => {
		calls.push({ url, init })
		const headers = init.headers as Record<string, string>
		if (headers.authorization) session = true
		else if (!session) return new Response('{"error":"missing-auth"}', { status: 401 })
		return new Response('{}', { status: init.method === 'POST' ? 202 : 200 })
	}) as unknown as typeof fetch
	const sign = async (url: string, method: AdminMethod, body?: string) => {
		signs.push(body === undefined ? [url, method] : [url, method, body])
		return 'Nostr e30='
	}
	const adminFetch = createAdminFetch(sign, fakeFetch, () => 'https://shop.example')
	return { adminFetch, signs, calls, expire: () => (session = false) }
}

describe('adminFetch', () => {
	test('signs once per visit: first request, then polls and Run ride the cookie', async () => {
		const { adminFetch, signs, calls } = setup()
		expect((await adminFetch('/api/admin/security', 'GET')).status).toBe(200)
		for (let i = 0; i < 5; i++) expect((await adminFetch('/api/admin/security', 'GET')).status).toBe(200)
		expect((await adminFetch('/api/admin/security/run', 'POST')).status).toBe(202)
		expect(signs).toEqual([['https://shop.example/api/admin/security', 'GET']])
		expect(calls).toHaveLength(8)
		for (const c of calls) {
			expect(c.init.credentials).toBe('same-origin')
			expect((c.init.headers as Record<string, string>)['x-security-audit']).toBe('1')
		}
	})
	test('no prompt at all while an earlier session is still valid', async () => {
		const { adminFetch, signs } = setup()
		await adminFetch('/api/admin/security', 'GET')
		signs.length = 0
		await adminFetch('/api/admin/security', 'GET')
		await adminFetch('/api/admin/security/run', 'POST')
		expect(signs).toEqual([])
	})
	test('signs again once when the session expires', async () => {
		const { adminFetch, signs, expire } = setup()
		await adminFetch('/api/admin/security', 'GET')
		expire()
		expect((await adminFetch('/api/admin/security/run', 'POST')).status).toBe(202)
		expect(signs.map((s) => s[1])).toEqual(['GET', 'POST'])
	})
	test("doesn't sign on other errors", async () => {
		const signs: string[] = []
		const adminFetch = createAdminFetch(
			async (url) => (signs.push(url), 'Nostr x'),
			(async () => new Response('{"error":"not-admin"}', { status: 403 })) as unknown as typeof fetch,
			() => 'https://shop.example',
		)
		expect((await adminFetch('/api/admin/security', 'GET')).status).toBe(403)
		expect(signs).toEqual([])
	})
	test('a PUT with a JSON body rides the session too, and keeps its body on the signed retry', async () => {
		const { adminFetch, signs, calls, expire } = setup()
		await adminFetch('/api/admin/security', 'GET')
		signs.length = 0
		expect((await adminFetch('/api/admin/security/schedule', 'PUT', { frequency: 'daily' })).status).toBe(200)
		expect(signs).toEqual([])
		const put = calls.at(-1)!
		expect(put.init.body).toBe('{"frequency":"daily"}')
		expect((put.init.headers as Record<string, string>)['content-type']).toBe('application/json')
		expire()
		await adminFetch('/api/admin/security/schedule', 'PUT', { frequency: 'monthly' })
		expect(signs).toEqual([['https://shop.example/api/admin/security/schedule', 'PUT', '{"frequency":"monthly"}']])
		expect(calls.at(-1)!.init.body).toBe('{"frequency":"monthly"}')
	})
})
