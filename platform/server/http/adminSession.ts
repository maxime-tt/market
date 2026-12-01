/**
 * Short-lived admin sessions for the Security page (ADR-0060).
 *
 * The page proves who it is once, with a NIP-98 signature. The server then
 * hands back a random token in an HttpOnly cookie so the page's polls and its
 * "Run checks now" don't need a new signature (and a new signer prompt) each
 * time. Tokens live only in this process's memory: a restart drops them and
 * the next request signs again. A session only says which pubkey signed; the
 * routes still check that the pubkey is an admin, and that the plugin is
 * added, on every request.
 */

export const SESSION_COOKIE = 'sa_session'
export const SESSION_PATH = '/api/admin/security'
export const SESSION_TTL_SECONDS = 1800
/** Sent by the page with every cookie request; a cross-site form can't set it. */
export const SESSION_HEADER = 'x-security-audit'
export const MAX_SESSIONS = 256

interface Session {
	pubkey: string
	expiresAt: number
}

export interface AdminSessions {
	/** A new session for `pubkey`; returns its token. */
	issue(pubkey: string): string
	/** The pubkey for a live token, or null. */
	lookup(token: string | null | undefined): string | null
	revoke(token: string | null | undefined): void
	size(): number
}

function randomToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32))
	return Buffer.from(bytes).toString('base64url')
}

export function createAdminSessions(opts: { now?: () => number; ttlSeconds?: number; max?: number } = {}): AdminSessions {
	const now = opts.now ?? (() => Date.now())
	const ttl = (opts.ttlSeconds ?? SESSION_TTL_SECONDS) * 1000
	const max = opts.max ?? MAX_SESSIONS
	const sessions = new Map<string, Session>()

	const sweep = () => {
		const t = now()
		for (const [token, s] of sessions) if (s.expiresAt <= t) sessions.delete(token)
	}

	return {
		issue(pubkey) {
			sweep()
			// Map keeps insertion order, so the first key is the oldest session.
			while (sessions.size >= max) sessions.delete(sessions.keys().next().value as string)
			const token = randomToken()
			sessions.set(token, { pubkey, expiresAt: now() + ttl })
			return token
		},
		lookup(token) {
			if (!token) return null
			const s = sessions.get(token)
			if (!s) return null
			if (s.expiresAt <= now()) {
				sessions.delete(token)
				return null
			}
			return s.pubkey
		},
		revoke(token) {
			if (token) sessions.delete(token)
		},
		size() {
			sweep()
			return sessions.size
		},
	}
}

/** The session token from the request's Cookie header, or null. */
export function sessionToken(request: Request): string | null {
	const header = request.headers.get('cookie')
	if (!header) return null
	for (const part of header.split(';')) {
		const eq = part.indexOf('=')
		if (eq < 0) continue
		if (part.slice(0, eq).trim() === SESSION_COOKIE) {
			const value = part.slice(eq + 1).trim()
			return /^[A-Za-z0-9_-]{20,100}$/.test(value) ? value : null
		}
	}
	return null
}

/** Plain http is only fine for a local dev server; everywhere else the cookie is Secure. */
function isLocalHttp(request: Request): boolean {
	if (request.headers.get('x-forwarded-proto')?.toLowerCase() === 'https') return false
	try {
		const { protocol, hostname } = new URL(request.url)
		return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]')
	} catch {
		return false
	}
}

/** `path` scopes the cookie to one plugin's API (default: the Security page's). */
export function sessionCookie(token: string, request: Request, maxAge = SESSION_TTL_SECONDS, path = SESSION_PATH): string {
	return [
		`${SESSION_COOKIE}=${token}`,
		'HttpOnly',
		...(isLocalHttp(request) ? [] : ['Secure']),
		'SameSite=Strict',
		`Path=${path}`,
		`Max-Age=${maxAge}`,
	].join('; ')
}

/** Clears the cookie in the browser (same attributes, Max-Age=0). */
export function clearSessionCookie(request: Request, path = SESSION_PATH): string {
	return sessionCookie('', request, 0, path)
}
