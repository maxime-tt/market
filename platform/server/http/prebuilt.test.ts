import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { acceptsBrotli, loadPrebuiltShell, servePrebuiltAsset } from './prebuilt'

// ADR-0027: the production server serves the prebuilt split bundle when it exists.
const dir = mkdtempSync(join(tmpdir(), 'prebuilt-'))
mkdirSync(join(dir, '_app'))
writeFileSync(join(dir, 'index.html'), '<!doctype html><script type="module" src="/_app/index-abc.js"></script>')
writeFileSync(join(dir, '_app', 'index-abc.js'), 'console.log(1)')
writeFileSync(join(dir, '_app', 'index-abc.js.br'), brotliCompressSync('console.log(1)'))
writeFileSync(join(dir, '_app', 'plain-abc.js'), 'console.log(2)')
writeFileSync(join(dir, '_app', 'products.$productId-abc.js'), 'console.log(3)')
writeFileSync(join(dir, '_app', '$pubkey-abc.js'), 'console.log(4)')
writeFileSync(join(dir, '_app', '_dashboard-layout-abc.js'), 'console.log(5)')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('prebuilt bundle', () => {
	test('is used when dist/web/index.html exists', async () => {
		const shell = loadPrebuiltShell(dir, {})
		expect(shell).not.toBeNull()
		expect(await shell!.indexHtml.clone().text()).toContain('/_app/index-abc.js')
		expect(Object.keys(shell!.routes)).toEqual(['/_app/:file'])
	})

	test('falls back to runtime bundling when missing or switched off', () => {
		expect(loadPrebuiltShell(join(dir, 'nope'), {})).toBeNull()
		expect(loadPrebuiltShell(dir, { AR_PREBUILT: '0' })).toBeNull()
	})

	test('serves hashed chunks with an immutable cache', async () => {
		const res = await servePrebuiltAsset(dir, 'index-abc.js')
		expect(res.status).toBe(200)
		expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
	})

	test('serves route chunks named after route files', async () => {
		for (const name of ['products.$productId-abc.js', '$pubkey-abc.js', '_dashboard-layout-abc.js']) {
			expect((await servePrebuiltAsset(dir, name)).status).toBe(200)
		}
	})

	test('refuses traversal and unknown files', async () => {
		for (const name of ['../index.html', '..', '.hidden', 'missing.js', '']) {
			expect((await servePrebuiltAsset(dir, name)).status).toBe(404)
		}
	})

	// ADR-0037: the build writes `.br` copies; the server sends them to browsers that accept Brotli.
	test('sends the Brotli copy when the browser accepts it', async () => {
		const res = await servePrebuiltAsset(dir, 'index-abc.js', 'gzip, deflate, br, zstd')
		expect(res.headers.get('Content-Encoding')).toBe('br')
		expect(res.headers.get('Content-Type')).toContain('javascript')
		expect(res.headers.get('Vary')).toBe('Accept-Encoding')
	})

	test('sends the plain file without Brotli support or without a .br copy', async () => {
		expect((await servePrebuiltAsset(dir, 'index-abc.js', 'gzip')).headers.get('Content-Encoding')).toBeNull()
		expect((await servePrebuiltAsset(dir, 'index-abc.js')).headers.get('Content-Encoding')).toBeNull()
		const plain = await servePrebuiltAsset(dir, 'plain-abc.js', 'br')
		expect(plain.headers.get('Content-Encoding')).toBeNull()
		expect(await plain.text()).toBe('console.log(2)')
	})

	test('reads Accept-Encoding, including br;q=0', () => {
		expect(acceptsBrotli('gzip, br')).toBe(true)
		expect(acceptsBrotli('br;q=0.5')).toBe(true)
		expect(acceptsBrotli('br;q=0')).toBe(false)
		expect(acceptsBrotli('gzip, brx')).toBe(false)
		expect(acceptsBrotli(null)).toBe(false)
	})
})
