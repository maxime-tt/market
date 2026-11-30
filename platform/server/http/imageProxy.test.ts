import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchProxyImage, handleImageProxy, isPublicAddress, parseProxyTarget, snapImageWidth } from './imageProxy'

const cacheDir = mkdtempSync(join(tmpdir(), 'img-cache-'))
afterAll(() => rmSync(cacheDir, { recursive: true, force: true }))
const publicDns = async () => ['93.184.216.34']

describe('image proxy guards (ADR-0067)', () => {
	test('only public https raster URLs', () => {
		expect(parseProxyTarget('https://i.nostr.build/a.jpg')).not.toBeNull()
		expect(parseProxyTarget('http://i.nostr.build/a.jpg')).toBeNull()
		expect(parseProxyTarget('https://user:pw@host.example/a.jpg')).toBeNull()
		expect(parseProxyTarget('https://host.example:8443/a.jpg')).toBeNull()
		expect(parseProxyTarget('https://host.example/a.svg')).toBeNull()
		expect(parseProxyTarget('https://localhost/a.jpg')).toBeNull()
		expect(parseProxyTarget('https://127.0.0.1/a.jpg')).toBeNull()
		expect(parseProxyTarget('https://[::1]/a.jpg')).toBeNull()
		expect(parseProxyTarget('javascript:alert(1)')).toBeNull()
	})
	test('private, loopback, link-local and CGNAT addresses are not public', () => {
		for (const a of [
			'10.0.0.1',
			'127.0.0.1',
			'169.254.169.254',
			'172.16.0.1',
			'192.168.1.1',
			'100.64.0.1',
			'0.0.0.0',
			'::1',
			'fd00::1',
			'fe80::1',
			'::ffff:10.0.0.1',
		])
			expect(isPublicAddress(a)).toBe(false)
		expect(isPublicAddress('93.184.216.34')).toBe(true)
		expect(isPublicAddress('2606:4700::1111')).toBe(true)
	})
	test('widths snap to the list', () => {
		expect(snapImageWidth('300')).toBe(320)
		expect(snapImageWidth('5000')).toBe(1280)
		expect(snapImageWidth('x')).toBe(640)
	})
	test('a host resolving to a private address is refused', async () => {
		await expect(fetchProxyImage(new URL('https://evil.example/a.jpg'), { resolve: async () => ['10.1.2.3'] })).rejects.toThrow(
			'not public',
		)
	})
	test('a redirect to a private host is refused', async () => {
		const fetchImpl = (async () =>
			new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/x.jpg' } })) as unknown as typeof fetch
		await expect(fetchProxyImage(new URL('https://ok.example/a.jpg'), { resolve: publicDns, fetchImpl })).rejects.toThrow('redirect')
	})
	test('non-image content is refused', async () => {
		const fetchImpl = (async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
		await expect(fetchProxyImage(new URL('https://ok.example/a.jpg'), { resolve: publicDns, fetchImpl })).rejects.toThrow('raster')
	})
	test('resizes, caches and serves WebP', async () => {
		let calls = 0
		const fetchImpl = (async () => {
			calls++
			return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } })
		}) as unknown as typeof fetch
		const resize = async () => new Uint8Array([9, 9])
		const req = new Request('https://app.example/api/img?u=' + encodeURIComponent('https://ok.example/a.jpg') + '&w=300')
		const first = await handleImageProxy(req, { cacheDir, resolve: publicDns, fetchImpl, resize })
		expect(first.headers.get('content-type')).toBe('image/webp')
		expect(new Uint8Array(await first.arrayBuffer())).toEqual(new Uint8Array([9, 9]))
		await handleImageProxy(req, { cacheDir, resolve: publicDns, fetchImpl, resize })
		expect(calls).toBe(1)
	})
	test('falls back to the original when it cannot resize', async () => {
		const req = new Request('https://app.example/api/img?u=' + encodeURIComponent('https://ok.example/b.jpg'))
		const res = await handleImageProxy(req, { cacheDir, resize: null })
		expect(res.status).toBe(302)
		expect(res.headers.get('location')).toBe('https://ok.example/b.jpg')
	})
})
