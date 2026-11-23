/**
 * platform/server/seo/ssr.ts — the server's render of product, category and
 * browse pages (ADR-0048).
 *
 * The renderer itself lives in `platform/web/ssr/renderAppPage.tsx` (it renders
 * the app's own components); the Bun entry hands it to `buildServer`, which
 * registers it here, so `platform/server` never imports `@platform/web`.
 *
 * Every render runs under a deadline. A missing renderer, a throw or a missed
 * deadline gives null, and the caller serves the shell with its meta and an
 * empty `#root`: the browser then renders the page as it always has.
 */
import type { ServerRenderedBody } from '@sdk/commerce/products/ogTags'
import type { PublicAppConfigWithBrowseSearch } from '@platform/browseSearchConfig'
import type { RelayEvent } from '../ogMeta'
import { buildPublicConfig } from '../http/config'

/** How long one page render may take once its data is in (the router resolving its matches). */
export const SSR_RENDER_DEADLINE_MS = 1_500

/** The payload shape `platform/web/ssr/ssrPayload.ts` defines; kept structural here. */
export interface ServerSsrPayload {
	v: 1
	path: string
	config: PublicAppConfigWithBrowseSearch
	products?: RelayEvent[]
	stream?: { tag: string | undefined; events: RelayEvent[] }
	product?: { code: string; event: RelayEvent; sellerProfile?: RelayEvent }
}

export type ServerRenderAppPage = (payload: ServerSsrPayload) => Promise<{ rootHtml: string; payloadScript: string; headHtml?: string }>

let renderer: ServerRenderAppPage | null = null

/** Set by `buildServer`; null turns server rendering off (meta only). */
export function setServerRenderer(next: ServerRenderAppPage | null): void {
	renderer = next
}

/** The payload for a path, with the config `/api/config` serves right now. */
export function ssrPayload(path: string, data: Omit<ServerSsrPayload, 'v' | 'path' | 'config'>): ServerSsrPayload {
	return { v: 1, path, config: buildPublicConfig(), ...data }
}

/** Render a page, or null when there is no renderer, it throws or it misses the deadline. */
export async function renderPageBody(payload: ServerSsrPayload, deadlineMs = SSR_RENDER_DEADLINE_MS): Promise<ServerRenderedBody | null> {
	const render = renderer
	if (!render) return null
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), deadlineMs)
	})
	try {
		const result = await Promise.race([render(payload), timeout])
		if (!result) {
			console.warn(`ssr: render of ${payload.path} missed its ${deadlineMs} ms deadline, serving the shell`)
			return null
		}
		return { rootHtml: result.rootHtml, bodyEndHtml: result.payloadScript, headHtml: result.headHtml }
	} catch (error) {
		console.warn(`ssr: render of ${payload.path} failed, serving the shell:`, error instanceof Error ? error.message : String(error))
		return null
	} finally {
		clearTimeout(timer)
	}
}
