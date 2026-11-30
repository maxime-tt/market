/**
 * Self-hosted image thumbnails (ADR-0067).
 *
 * `GET /api/img?u=<https URL>&w=<width>` fetches a listing's image from where
 * the seller hosted it, resizes it to the width the page shows, re-encodes it as
 * WebP and caches the result on disk. Measured on 2026-11-30 the home page pulled
 * 2–5.5 MB originals from nostr.build, nostrcheck.me and primal.net into 96–292 px
 * cards. A thumbnail is 10–60 KB.
 *
 * The visitor's browser only ever talks to this instance, so no third-party host
 * sees the visitor at all, which also removes a tracker surface.
 *
 * Guards (this route fetches URLs a stranger chose):
 *  - `https:` only, default port, no credentials in the URL;
 *  - every address the host resolves to must be public: loopback, private,
 *    link-local, CGNAT, multicast and unique-local ranges are refused, and each
 *    redirect hop is checked again (at most 3 hops);
 *  - 8 s to fetch, 15 MB at most, `image/*` only. SVG is never proxied, because
 *    an SVG served from our own origin could carry script;
 *  - widths are snapped to a short list, so the cache cannot be filled with
 *    every integer width.
 *
 * When the image cannot be resized (no decoder, a format sharp does not read)
 * the route redirects to the original URL, so the page still shows the image.
 */
import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'
import type { BunRoutes } from './types'

/** The widths a page may ask for. A request snaps up to the next one. */
export const IMAGE_PROXY_WIDTHS = [96, 160, 320, 480, 640, 960, 1280] as const
const MAX_BYTES = 15 * 1024 * 1024
const FETCH_TIMEOUT_MS = 8_000
const MAX_REDIRECTS = 3
const CACHE_HEADER = 'public, max-age=604800, immutable'

export function snapImageWidth(raw: string | null): number {
	const asked = Number.parseInt(raw ?? '', 10)
	if (!Number.isFinite(asked) || asked <= 0) return 640
	return IMAGE_PROXY_WIDTHS.find((w) => w >= asked) ?? IMAGE_PROXY_WIDTHS[IMAGE_PROXY_WIDTHS.length - 1]
}

/** Is this IPv4/IPv6 address one a public fetch may reach? */
export function isPublicAddress(address: string): boolean {
	const family = isIP(address)
	if (family === 4) {
		const [a, b] = address.split('.').map(Number)
		if (a === 0 || a === 10 || a === 127) return false
		if (a === 100 && b >= 64 && b <= 127) return false // CGNAT
		if (a === 169 && b === 254) return false
		if (a === 172 && b >= 16 && b <= 31) return false
		if (a === 192 && b === 168) return false
		if (a === 192 && b === 0) return false
		if (a === 198 && (b === 18 || b === 19)) return false
		if (a >= 224) return false // multicast and reserved
		return true
	}
	if (family === 6) {
		const lower = address.toLowerCase()
		if (lower === '::' || lower === '::1') return false
		const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
		if (mapped) return isPublicAddress(mapped[1])
		if (/^f[cd]/.test(lower)) return false // unique local
		if (/^fe[89ab]/.test(lower)) return false // link-local
		if (lower.startsWith('ff')) return false // multicast
		return true
	}
	return false
}

/** The URL, if it is one this route may fetch; `null` otherwise. */
export function parseProxyTarget(raw: string | null): URL | null {
	if (!raw) return null
	let url: URL
	try {
		url = new URL(raw)
	} catch {
		return null
	}
	if (url.protocol !== 'https:') return null
	if (url.username || url.password) return null
	if (url.port !== '' && url.port !== '443') return null
	if (/\.svgz?$/i.test(url.pathname)) return null
	const host = url.hostname.replace(/^\[|\]$/g, '')
	if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null
	if (isIP(host) && !isPublicAddress(host)) return null
	return url
}

type Resolver = (host: string) => Promise<string[]>
const defaultResolver: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address)

async function hostIsPublic(url: URL, resolve: Resolver): Promise<boolean> {
	const host = url.hostname.replace(/^\[|\]$/g, '')
	if (isIP(host)) return isPublicAddress(host)
	try {
		const addresses = await resolve(host)
		return addresses.length > 0 && addresses.every(isPublicAddress)
	} catch {
		return false
	}
}

export class ImageProxyRefusal extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message)
	}
}

/** Fetch the original, following at most {@link MAX_REDIRECTS} checked hops. */
export async function fetchProxyImage(
	start: URL,
	options: { resolve?: Resolver; fetchImpl?: typeof fetch } = {},
): Promise<{ bytes: Uint8Array; contentType: string }> {
	const resolve = options.resolve ?? defaultResolver
	const fetchImpl = options.fetchImpl ?? fetch
	let url = start
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		if (!(await hostIsPublic(url, resolve))) throw new ImageProxyRefusal(400, 'host is not public')
		const response = await fetchImpl(url, {
			redirect: 'manual',
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			headers: { accept: 'image/avif,image/webp,image/*;q=0.8' },
		})
		if (response.status >= 300 && response.status < 400) {
			const location = response.headers.get('location')
			const next = location ? parseProxyTarget(new URL(location, url).toString()) : null
			if (next === null) throw new ImageProxyRefusal(400, 'redirect target refused')
			url = next
			continue
		}
		if (!response.ok) throw new ImageProxyRefusal(502, `upstream ${response.status}`)
		const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
		if (!contentType.startsWith('image/') || contentType.includes('svg')) throw new ImageProxyRefusal(415, 'not a raster image')
		const declared = Number(response.headers.get('content-length') ?? '0')
		if (declared > MAX_BYTES) throw new ImageProxyRefusal(413, 'image too large')
		const reader = response.body?.getReader()
		if (!reader) throw new ImageProxyRefusal(502, 'no body')
		const chunks: Uint8Array[] = []
		let size = 0
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			size += value.byteLength
			if (size > MAX_BYTES) {
				await reader.cancel()
				throw new ImageProxyRefusal(413, 'image too large')
			}
			chunks.push(value)
		}
		const bytes = new Uint8Array(size)
		let offset = 0
		for (const chunk of chunks) {
			bytes.set(chunk, offset)
			offset += chunk.byteLength
		}
		return { bytes, contentType }
	}
	throw new ImageProxyRefusal(400, 'too many redirects')
}

type Resize = (bytes: Uint8Array, width: number) => Promise<Uint8Array>

let sharpResize: Resize | null | undefined
/** Sharp, loaded once. `null` when it cannot load on this host. */
async function loadResize(): Promise<Resize | null> {
	if (sharpResize !== undefined) return sharpResize
	try {
		const sharp = (await import('sharp')).default
		sharpResize = async (bytes, width) =>
			new Uint8Array(
				await sharp(bytes, { limitInputPixels: 80_000_000, failOn: 'none' })
					.rotate()
					.resize({ width, withoutEnlargement: true })
					.webp({ quality: 74, effort: 3 })
					.toBuffer(),
			)
	} catch (error) {
		console.warn('[img] sharp is not available; thumbnails redirect to the original:', error)
		sharpResize = null
	}
	return sharpResize
}

const inflight = new Map<string, Promise<Uint8Array | null>>()

export interface ImageProxyOptions {
	cacheDir?: string
	resolve?: Resolver
	fetchImpl?: typeof fetch
	resize?: Resize | null
}

function imageResponse(bytes: Uint8Array): Response {
	return new Response(bytes as unknown as BodyInit, {
		headers: {
			'content-type': 'image/webp',
			'cache-control': CACHE_HEADER,
			'x-content-type-options': 'nosniff',
			'content-security-policy': "default-src 'none'",
		},
	})
}

export async function handleImageProxy(request: Request, options: ImageProxyOptions = {}): Promise<Response> {
	const params = new URL(request.url).searchParams
	const target = parseProxyTarget(params.get('u'))
	if (target === null) return new Response('refused', { status: 400 })
	const width = snapImageWidth(params.get('w'))
	const cacheDir = options.cacheDir ?? process.env.IMAGE_CACHE_DIR ?? './data/img-cache'
	const key = createHash('sha256').update(`${width}|${target.toString()}`).digest('hex')
	const file = join(cacheDir, key.slice(0, 2), `${key}.webp`)

	try {
		return imageResponse(new Uint8Array(await readFile(file)))
	} catch {
		// Not cached yet.
	}

	let job = inflight.get(key)
	if (!job) {
		job = (async () => {
			const resize = options.resize !== undefined ? options.resize : await loadResize()
			if (resize === null) return null
			const { bytes } = await fetchProxyImage(target, options)
			const out = await resize(bytes, width)
			await mkdir(join(cacheDir, key.slice(0, 2)), { recursive: true })
			const tmp = `${file}.${process.pid}.tmp`
			await writeFile(tmp, out)
			await rename(tmp, file)
			return out
		})().finally(() => inflight.delete(key))
		inflight.set(key, job)
	}

	try {
		const out = await job
		if (out === null) return Response.redirect(target.toString(), 302)
		return imageResponse(out)
	} catch (error) {
		if (error instanceof ImageProxyRefusal && error.status === 400) return new Response('refused', { status: 400 })
		// Anything else (upstream down, a format sharp cannot read): let the
		// browser try the original, as it did before this route existed.
		return Response.redirect(target.toString(), 302)
	}
}

export function buildImageProxyRoutes(options: ImageProxyOptions = {}): BunRoutes {
	return { '/api/img': { GET: (request) => handleImageProxy(request, options) } }
}
