import { HEX_KEYS_REGEX, EMAIL_REGEX } from '@sdk/config/constants'
import { decode, npubEncode } from 'nostr-tools/nip19'

export function isValidHexKey(input: string): boolean {
	return HEX_KEYS_REGEX.test(input)
}

export function isValidNip05(input: string): boolean {
	return EMAIL_REGEX.test(input)
}

/**
 * Encodes a hex pubkey to npub, returning null if the input is not a valid
 * 64-char hex key. Prevents nip19.npubEncode from throwing during render.
 */
export function safeNpubEncode(pubkey: string): string | null {
	return isValidHexKey(pubkey) ? npubEncode(pubkey) : null
}

export function isValidNpub(input: string): boolean {
	try {
		const { type, data } = decode(input)
		return type === 'npub' && typeof data === 'string' && isValidHexKey(data)
	} catch {
		return false
	}
}

/**
 * Whether a hostname addresses the local machine or a private LAN.
 *
 * A public page that requests one of these trips Chrome's Local Network Access
 * prompt — "wants to access devices on your local network" — so display URLs
 * and relay URLs sourced from untrusted events must not reach the browser
 * unfiltered. Loopback (127/8, ::1), RFC 1918, link-local, CGNAT-adjacent
 * single-label hosts, and `.local`/`.localhost` names are all refused.
 */
export function isLocalNetworkHost(host: string): boolean {
	const h = host.toLowerCase().replace(/^\[|\]$/g, '')
	if (!h) return true
	if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true
	// IPv6 literals only: a hostname beginning with "fc" is not a ULA address.
	if (h.includes(':') && (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || /^fe[89ab]/.test(h))) return true
	const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
	if (ipv4) {
		const octets = ipv4.slice(1).map(Number)
		if (octets.some((octet) => octet > 255)) return false
		const [a, b] = octets
		if (a === 0 || a === 10 || a === 127) return true
		if (a === 169 && b === 254) return true
		if (a === 172 && b >= 16 && b <= 31) return true
		if (a === 192 && b === 168) return true
		return false
	}
	// A single-label host resolves on the local network, not the public one.
	return !h.includes('.') && !h.includes(':')
}

/** {@link isLocalNetworkHost} for a full URL; an unparseable URL is not local. */
export function isLocalNetworkUrl(url: string): boolean {
	try {
		return isLocalNetworkHost(new URL(url).hostname)
	} catch {
		return false
	}
}
