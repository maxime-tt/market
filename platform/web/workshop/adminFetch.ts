/**
 * Requests to the Security page's admin API with as few signer prompts as
 * possible (ADR-0060).
 *
 * Each request first goes with the session cookie only. If the server answers
 * 401 (no session yet, or it expired or the server restarted), the request is
 * sent again once with a NIP-98 signature; the server then sets a fresh
 * 30-minute cookie, so the polls and "Run checks now" that follow need no
 * signature. A page visit costs at most one prompt.
 */

export type AdminMethod = 'GET' | 'POST' | 'PUT'

/** Signs a NIP-98 event for the URL, method and serialized body if present. */
export type Nip98Signer = (url: string, method: AdminMethod, body?: string) => Promise<string>

/** Lets the server accept the cookie for anything but GET (it is not a simple cross-site request). */
export const ADMIN_HEADER = 'x-security-audit'

export function createAdminFetch(sign: Nip98Signer, fetchImpl: typeof fetch = fetch, origin = () => window.location.origin) {
	/** `json`, if given, is sent as the JSON body (both tries). */
	return async function adminFetch(path: string, method: AdminMethod, json?: unknown): Promise<Response> {
		const url = new URL(path, origin()).toString()
		const headers: Record<string, string> = { [ADMIN_HEADER]: '1' }
		const body = json === undefined ? undefined : JSON.stringify(json)
		if (body !== undefined) headers['content-type'] = 'application/json'
		const first = await fetchImpl(url, { method, credentials: 'same-origin', headers, body })
		if (first.status !== 401) return first
		const authorization = await sign(url, method, body)
		return fetchImpl(url, { method, credentials: 'same-origin', headers: { ...headers, authorization }, body })
	}
}
