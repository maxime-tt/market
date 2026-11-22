import { escapeHtmlAttribute, injectIntoHead, resolveServerOrigins, type ServerOriginsEnv } from '@sdk/commerce/products/ogTags'
import {
	DEFAULT_INVITE_PREFIX,
	INVITE_PREFIXES,
	isHexPubkey,
	parseCauseSegment,
	parseInviteRef,
	resolveInviteRef,
	type InviteNameLookups,
} from '@sdk/core/invite/invite'
import { nip19 } from 'nostr-tools'
import { getEventHandler } from '../EventHandler'
import { PORT } from '../runtime'
import { shellFetcher } from './og'
import type { BunRoutes } from './types'

/**
 * Invite links (ADR-0042): `/join/<who>`, optionally followed
 * by `/c/<cause>`. `<who>` is `@name`, an npub, or a hex pubkey.
 *
 * Speed is the point of this file. A `@name` is resolved from the NIP-05 and
 * web-address registries this process already holds in memory — no relay, no
 * database, no outbound request — and the answer is written into the page the
 * browser receives, so the landing page can render the inviter on first paint
 * without a second round trip. Unknown names still get the app shell (the
 * page says "invite not found"); a failed enrichment never fails the page.
 */

export const INVITE_PAYLOAD_ID = 'plebeian-invite'

export interface InvitePayload {
	prefix: string
	ref: string
	pubkey: string | null
	name: string | null
	cause: { author: string; d: string } | null
}

/** In-memory name lookups backed by the running registries. */
export function registryLookups(): InviteNameLookups & { namesFor(pubkey: string): { nip05: string | null; vanity: string | null } } {
	const handler = getEventHandler()
	const nip05 = handler.getNip05Manager()
	const vanity = handler.getVanityManager()
	return {
		nip05: (name) => nip05.resolveUsername(name)?.pubkey ?? null,
		vanity: (name) => vanity.resolveVanity(name)?.pubkey ?? null,
		namesFor: (pubkey) => ({
			nip05: nip05.getUsernameForPubkey(pubkey)?.username ?? null,
			vanity: vanity.getVanityForPubkey(pubkey)?.vanityName ?? null,
		}),
	}
}

type Lookups = ReturnType<typeof registryLookups>

/** Pure: turn the path params into the payload the page carries. */
export function buildInvitePayload(prefix: string, refSegment: string, causeSegment: string | undefined, lookups: Lookups): InvitePayload {
	const ref = parseInviteRef(refSegment)
	const pubkey = ref ? resolveInviteRef(ref, lookups) : null
	let name: string | null = null
	if (ref?.kind === 'name' && pubkey) name = ref.name
	else if (pubkey) {
		const names = lookups.namesFor(pubkey)
		name = names.nip05 ?? names.vanity
	}
	const cause = pubkey && causeSegment ? parseCauseSegment(causeSegment, pubkey) : null
	return { prefix, ref: refSegment, pubkey, name, cause }
}

/** A JSON script block that cannot close its own tag. */
export function renderInvitePayload(payload: InvitePayload): string {
	const json = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
	return `<script type="application/json" id="${INVITE_PAYLOAD_ID}">${json}</script>`
}

export function renderInviteMeta(payload: InvitePayload, url: string): string {
	const who = payload.name ? `@${payload.name}` : payload.pubkey ? `${nip19.npubEncode(payload.pubkey).slice(0, 12)}…` : 'A friend'
	const title = escapeHtmlAttribute(payload.cause ? `${who} invited you to support a cause on Plebeian` : `${who} invited you to Plebeian`)
	const description = escapeHtmlAttribute('Join a Nostr marketplace where you own your identity and pay in sats.')
	return [
		`<meta property="og:title" content="${title}" />`,
		`<meta property="og:description" content="${description}" />`,
		`<meta property="og:url" content="${escapeHtmlAttribute(url)}" />`,
		`<meta name="twitter:card" content="summary" />`,
		`<meta name="twitter:title" content="${title}" />`,
		`<meta name="description" content="${description}" />`,
	].join('\n')
}

async function serveInvitePage(
	request: Request & { params?: Record<string, string> },
	prefix: string,
	indexShell: unknown,
	lookups: () => Lookups,
): Promise<Response> {
	const { shellOrigin, publicOrigin } = resolveServerOrigins(
		{ APP_SHELL_ORIGIN: process.env.APP_SHELL_ORIGIN, APP_PUBLIC_ORIGIN: process.env.APP_PUBLIC_ORIGIN } satisfies ServerOriginsEnv,
		PORT,
	)
	let baseHtml: string | null = null
	try {
		const res = await shellFetcher(new URL('/', shellOrigin), { signal: AbortSignal.timeout(2_500) })
		if (res.ok) baseHtml = await res.text()
	} catch (error) {
		console.warn('invite: shell fetch failed, serving module shell:', error)
	}
	if (baseHtml === null) return indexShell as Response

	try {
		const payload = buildInvitePayload(prefix, request.params?.ref ?? '', request.params?.cause, lookups())
		const path = new URL(request.url).pathname
		const block = `${renderInviteMeta(payload, `${publicOrigin}${path}`)}\n${renderInvitePayload(payload)}`
		return new Response(injectIntoHead(baseHtml, block), {
			headers: { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-cache' },
		})
	} catch (error) {
		console.warn('invite: enrichment failed, serving module shell:', error)
		return indexShell as Response
	}
}

/**
 * `GET /api/invite/resolve?ref=@alice` — the same in-memory answer, for a
 * client-side navigation that did not come through the server-rendered page.
 */
export function resolveInviteRequest(url: URL, lookups: Lookups): Response {
	const segment = url.searchParams.get('ref') ?? ''
	const payload = buildInvitePayload(
		url.searchParams.get('prefix') ?? DEFAULT_INVITE_PREFIX,
		segment,
		url.searchParams.get('cause') ?? undefined,
		lookups,
	)
	if (!payload.pubkey) return Response.json({ error: 'not-found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
	return Response.json(payload, { headers: { 'Cache-Control': 'max-age=60' } })
}

/** `GET /api/invite/names?pubkey=<hex>` — the short names a person can share. */
export function inviteNamesRequest(url: URL, lookups: Lookups): Response {
	const pubkey = (url.searchParams.get('pubkey') ?? '').toLowerCase()
	if (!isHexPubkey(pubkey)) return Response.json({ error: 'invalid-pubkey' }, { status: 400 })
	return Response.json(lookups.namesFor(pubkey), { headers: { 'Cache-Control': 'max-age=60' } })
}

export function inviteRoutes(indexShell: unknown, lookups: () => Lookups = registryLookups): BunRoutes {
	const routes: BunRoutes = {
		'/api/invite/resolve': { GET: (req) => resolveInviteRequest(new URL(req.url), lookups()) },
		'/api/invite/names': { GET: (req) => inviteNamesRequest(new URL(req.url), lookups()) },
	}
	for (const prefix of INVITE_PREFIXES) {
		const handler = { GET: (req: Request & { params?: Record<string, string> }) => serveInvitePage(req, prefix, indexShell, lookups) }
		routes[`/${prefix}/:ref`] = handler
		routes[`/${prefix}/:ref/c/:cause`] = handler
	}
	return routes
}
