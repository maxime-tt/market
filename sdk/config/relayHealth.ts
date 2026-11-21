/**
 * Relay health lists (ADR-0032).
 *
 * RELIABLE_RELAYS is the measured pool the defaults are drawn from.
 * NAUGHTY_RELAYS are relays that failed our probes: the app never opens a
 * socket to them, whatever list they arrive from (defaults, instance config,
 * a user's NIP-65 list, outbox discovery). The instance's own app relay is
 * always allowed, even if someone lists it here.
 *
 * How the lists are measured, and how to move a relay between them, is in
 * docs/relay-configuration.md ("Reliable and naughty relays").
 */

export interface RelayVerdict {
	url: string
	/** What it is good for, or why it is on the naughty list. */
	note: string
	/** Date of the probe that put it here (YYYY-MM-DD). */
	checked: string
	/**
	 * `false` for single-purpose relays (wallet connect, zap receipts, profile
	 * indexes, ContextVM). They are probed but never picked automatically for
	 * market reads; an operator can still pin them.
	 */
	general?: false
}

/** Answered 3/3 probes from two networks, median EOSE under ~0.6 s. */
export const RELIABLE_RELAYS: readonly RelayVerdict[] = [
	{ url: 'wss://nos.lol', note: 'general reads', checked: '2026-11-20' },
	{ url: 'wss://relay.primal.net', note: 'general reads, zap receipts', checked: '2026-11-20' },
	{ url: 'wss://nostr.mom', note: 'general reads', checked: '2026-11-20' },
	{ url: 'wss://relay.minibits.cash', note: 'general reads, Cashu ecash users', checked: '2026-11-20' },
	{ url: 'wss://relay.coinos.io', note: 'zap receipts', checked: '2026-11-20', general: false },
	{ url: 'wss://nwc.primal.net', note: 'Nostr Wallet Connect, zap receipts', checked: '2026-11-20', general: false },
	{ url: 'wss://purplepag.es', note: 'profiles and relay lists', checked: '2026-11-20', general: false },
	{ url: 'wss://relay.snort.social', note: 'general reads', checked: '2026-11-20' },
	{ url: 'wss://nostr.bitcoiner.social', note: 'general reads', checked: '2026-11-20' },
	{ url: 'wss://offchain.pub', note: 'general reads', checked: '2026-11-20' },
	{ url: 'wss://relay.contextvm.org', note: 'ContextVM currency server', checked: '2026-11-20', general: false },
	{ url: 'wss://relay2.contextvm.org', note: 'ContextVM currency server', checked: '2026-11-20', general: false },
]

/** Failed our probes. The app never connects to these. */
export const NAUGHTY_RELAYS: readonly RelayVerdict[] = [
	{ url: 'wss://relay.damus.io', note: 'flaky: 1/3 from both networks, HTTP 50x on the rest', checked: '2026-11-20' },
	{ url: 'wss://relay.nostr.net', note: 'never opens: connect timeout from both networks', checked: '2026-11-20' },
	{ url: 'wss://relay.nsec.app', note: 'never opens: connect timeout from both networks', checked: '2026-11-20' },
	{ url: 'wss://relay.nostr.band', note: 'never opens: connect timeout from both networks', checked: '2026-11-20' },
	{ url: 'wss://sendit.nosflare.com', note: 'refuses reads: "this relay does not accept REQs", or HTTP 403', checked: '2026-11-20' },
	{ url: 'wss://nostr-pub.wellorder.net', note: 'refuses the WebSocket upgrade', checked: '2026-11-20' },
	{ url: 'wss://nostr.oxtr.dev', note: 'flaky: HTTP 50x from one network', checked: '2026-11-20' },
	{ url: 'wss://relay.nostr.bg', note: 'cannot connect', checked: '2026-11-20' },
	{ url: 'wss://relay.mostr.pub', note: 'refuses the WebSocket upgrade', checked: '2026-11-20' },
	{ url: 'wss://nostr.wine', note: 'paid relay: HTTP 403 without an account', checked: '2026-11-20' },
	{ url: 'wss://relay.fountain.fm', note: 'slow: about 4.4 s to answer', checked: '2026-11-20' },
]

/** Lower-case scheme and host, drop a trailing slash: `wss://Nos.lol/` → `wss://nos.lol`. */
export function normalizeRelayUrl(url: string): string {
	const trimmed = url.trim()
	try {
		const parsed = new URL(trimmed)
		const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')
		return `${parsed.protocol}//${parsed.host}${path}${parsed.search}`.toLowerCase()
	} catch {
		return trimmed.replace(/\/+$/, '').toLowerCase()
	}
}

const naughty = new Set(NAUGHTY_RELAYS.map((relay) => normalizeRelayUrl(relay.url)))

export function isNaughtyRelay(url: string): boolean {
	return naughty.has(normalizeRelayUrl(url))
}

const serviceOnly = new Set(RELIABLE_RELAYS.filter((relay) => relay.general === false).map((relay) => normalizeRelayUrl(relay.url)))

/** False for single-purpose relays (see `RelayVerdict.general`). Unknown relays count as general. */
export function isGeneralReadRelay(url: string): boolean {
	return !serviceOnly.has(normalizeRelayUrl(url))
}

/**
 * Drop naughty relays from a list, keeping order and the first spelling of each.
 * `keep` (the app relay) always survives.
 */
export function withoutNaughtyRelays(urls: readonly string[], keep?: string): string[] {
	const keepKey = keep ? normalizeRelayUrl(keep) : undefined
	const seen = new Set<string>()
	const out: string[] = []
	for (const url of urls) {
		const key = normalizeRelayUrl(url)
		if (seen.has(key)) continue
		seen.add(key)
		if (key !== keepKey && naughty.has(key)) continue
		out.push(url)
	}
	return out
}
