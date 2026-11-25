import { resolveBrowseSearchSettings, type BrowseSearchEnv } from './browseSearch'
import type { BunRoutes } from './types'

/**
 * platform/server/http/resolve.ts — the same-origin proxy for the RabbitHole
 * `/resolve` endpoint (ADR-0054, P2).
 *
 * The browser cannot reach the service: it binds loopback on this box. This
 * proxy mounts `/api/resolve` under the app's own origin and forwards one JSON
 * document to `<upstream>/resolve`, exactly like the browse-search proxy —
 * mounted only when the instance selects the `rabbithole` provider, and
 * mounted at all otherwise. No request auth: the endpoint sits beside `/search`
 * with the same posture.
 *
 * Unlike `/search` (streamed NDJSON, unbuffered), `/resolve` answers one
 * bounded JSON document. The proxy therefore reads the request whole (400 on
 * invalid JSON) and hands the upstream response back with a hard deadline.
 */

/** The same-origin path the browser posts to. */
export const RESOLVE_PROXY_PATH = '/api/resolve'

/** Proxy deadline: the service's own resolution budget plus this hop's headroom. */
export const RESOLVE_UPSTREAM_TIMEOUT_MS = 8_000

/**
 * The proxy's routes: `POST /api/resolve`, mounted only when the provider is
 * `rabbithole`. An empty record otherwise, so an unconfigured instance owns no
 * resolve route and the browser's call fails fast into the relay fallback.
 */
export function buildResolveRoutes(env: BrowseSearchEnv = process.env): BunRoutes {
	const settings = resolveBrowseSearchSettings(env)
	if (settings.provider !== 'rabbithole' || !settings.upstream) return {}

	const upstream = settings.upstream
	return {
		[RESOLVE_PROXY_PATH]: { POST: (request: Request) => proxyResolveRequest(request, upstream) },
	}
}

/**
 * Forward one resolve request to the upstream service. The request body must be
 * valid JSON (400 otherwise); an unreachable or slow upstream is a 502. The
 * upstream JSON body and status are passed through unchanged, with
 * `cache-control: no-store`.
 */
async function proxyResolveRequest(request: Request, upstreamBase: string): Promise<Response> {
	let body: unknown
	try {
		body = await request.json()
	} catch {
		return Response.json({ error: 'Invalid JSON request body' }, { status: 400 })
	}

	let upstreamResponse: Response
	try {
		upstreamResponse = await fetch(`${upstreamBase.replace(/\/+$/, '')}/resolve`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(RESOLVE_UPSTREAM_TIMEOUT_MS),
		})
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		return Response.json({ error: `Resolve upstream unreachable: ${message}` }, { status: 502 })
	}

	return new Response(upstreamResponse.body, {
		status: upstreamResponse.status,
		headers: {
			'content-type': upstreamResponse.headers.get('content-type') ?? 'application/json',
			'cache-control': 'no-store',
		},
	})
}