/**
 * NIP-98 HTTP auth: the caller signs a kind 27235 event naming the URL and
 * method, and sends it base64-encoded as `Authorization: Nostr <event>`.
 * Used where an HTTP endpoint must know which Nostr key is asking (ADR-0060).
 */

import { verifyEvent, type Event } from 'nostr-tools/pure'

export const NIP98_KIND = 27235
/** How far the event's `created_at` may be from the server clock. */
export const NIP98_WINDOW_SECONDS = 60

export type Nip98Result = { ok: true; pubkey: string } | { ok: false; reason: string }

function tag(event: Event, name: string): string | undefined {
	return event.tags.find((t) => t[0] === name)?.[1]
}

/** Compare by path only: proxies may change scheme, host or port in front of Bun. */
function samePath(signed: string, actual: string): boolean {
	try {
		return new URL(signed).pathname === new URL(actual).pathname
	} catch {
		return false
	}
}

export function verifyNip98(request: Request, opts: { now?: number; verify?: (event: Event) => boolean } = {}): Nip98Result {
	const header = request.headers.get('authorization') ?? ''
	const match = /^Nostr\s+(\S+)$/i.exec(header.trim())
	if (!match) return { ok: false, reason: 'missing-auth' }
	let event: Event
	try {
		event = JSON.parse(atob(match[1])) as Event
	} catch {
		return { ok: false, reason: 'bad-encoding' }
	}
	if (!event || typeof event !== 'object' || !Array.isArray(event.tags)) return { ok: false, reason: 'bad-event' }
	if (event.kind !== NIP98_KIND) return { ok: false, reason: 'wrong-kind' }
	const now = opts.now ?? Math.floor(Date.now() / 1000)
	if (typeof event.created_at !== 'number' || Math.abs(now - event.created_at) > NIP98_WINDOW_SECONDS) {
		return { ok: false, reason: 'expired' }
	}
	const u = tag(event, 'u')
	if (!u || !samePath(u, request.url)) return { ok: false, reason: 'wrong-url' }
	if ((tag(event, 'method') ?? '').toUpperCase() !== request.method.toUpperCase()) {
		return { ok: false, reason: 'wrong-method' }
	}
	if (!(opts.verify ?? verifyEvent)(event)) return { ok: false, reason: 'bad-signature' }
	return { ok: true, pubkey: event.pubkey }
}
