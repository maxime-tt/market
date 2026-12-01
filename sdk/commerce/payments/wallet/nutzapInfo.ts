/**
 * nutzapInfo.ts — the wallet's **own** `kind:10019`: what it advertises so other people can
 * nutzap it, and the rule that decides whether the advert on the relays is already current.
 *
 * NIP-61 makes the recipient's `kind:10019` the discovery document for nutzaps: the sender reads
 * it to learn the Cashu P2PK lock key (the `pubkey` tag), the accepted mints (`mint` tags, with
 * units) and the relays it should publish the `9321` to. This module builds that document from
 * the wallet's own facts (never the Nostr identity key: NIP-61 L40 forbids advertising the
 * identity key as the lock key) and compares it against the last event the owner published.
 *
 * Pure: no store, no relay, no clock beyond the `createdAt` the caller supplies. The host that
 * reads the previous event and publishes the draft is `platform/web/wallet/publishNutzapInfo.ts`.
 *
 * Why publish-if-changed lives here: a 10019 is addressable, so every publish replaces the last
 * one and lands on every write relay. Republishing identical data on every wallet start is pure
 * relay noise, so the comparison is a first-class decision — a set comparison over keys, mints,
 * units and relays — rather than an "always publish" convenience.
 */
import {
	buildNutzapInfoTemplate,
	toCashuP2pkPubkey,
	type NutzapInfoTemplate,
} from './nutzap'

/**
 * The app's unit, named once so the wallet's advert cannot drift from the rest of the app.
 * NIP-61 allows a multi-unit list; this wallet only holds sats.
 */
export const WALLET_NUTZAP_INFO_UNIT = 'sat'

/** One trailing slash is dropped, never more — the same normalization the mint keys use. */
export const normalizeNutzapMintUrl = (mintUrl: string): string => mintUrl.trim().replace(/\/$/, '')

/** A relay URL as a comparison key: case-insensitive, no trailing slash. */
const normalizeNutzapRelayUrl = (relayUrl: string): string => relayUrl.trim().replace(/\/+$/, '').toLowerCase()

/** A mint URL as a comparison key (order-insensitive set semantics). */
const mintKey = (mintUrl: string): string => normalizeNutzapMintUrl(mintUrl).toLowerCase()

/**
 * A previous `kind:10019`. Structurally what the app's relay read yields, narrowed to what the
 * comparison reads, so tests and the host share one shape without a relay dependency.
 */
export interface NutzapInfoEventLike {
	readonly id?: string
	readonly pubkey: string
	readonly created_at: number
	readonly tags: readonly (readonly string[])[]
}

/**
 * Build the wallet's own `kind:10019` draft.
 *
 * The advertised `pubkey` is NIP-61's canonical lock form — `02` + the key's x-only half — whatever
 * form the wallet stores. The wallet keeps a parity-correct compressed key (`02…` or `03…`), and
 * NIP-61 pins the tag to `02` regardless of the point's parity (the mint strips the parity byte and
 * verifies BIP-340 over x-only), so the prefix is dropped here and no other layer has to know.
 *
 * The tag order is deterministic — relays sorted, then mints sorted by normalised URL, then the
 * single `pubkey` tag — so two calls with the same set produce byte-identical tags regardless of
 * the order the mint list arrived in (a Map's iteration order never decides what we publish).
 * Duplicate mints and relays are folded; the first spelling of a mint URL wins.
 */
export const buildWalletNutzapInfoDraft = (input: {
	/** The wallet's Cashu P2PK pubkey: x-only 64 hex, or a compressed `02…`/`03…` 66 hex. Never the identity key. */
	nutzapPubkey: string
	mints: readonly string[]
	relays: readonly string[]
	/** The advertised unit; defaults to {@link WALLET_NUTZAP_INFO_UNIT}. */
	unit?: string
	createdAt: number
}): NutzapInfoTemplate => {
	const unit = input.unit ?? WALLET_NUTZAP_INFO_UNIT
	const walletKey = input.nutzapPubkey.trim().toLowerCase()
	const advertisedKey = /^0[23][0-9a-f]{64}$/.test(walletKey) ? walletKey.slice(2) : walletKey

	const mintsByKey = new Map<string, string>()
	for (const mint of input.mints) {
		const normalized = normalizeNutzapMintUrl(mint)
		if (!normalized) continue
		const key = normalized.toLowerCase()
		if (!mintsByKey.has(key)) mintsByKey.set(key, normalized)
	}
	const mints = [...mintsByKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, url]) => url)
	const units: Record<string, readonly string[]> = {}
	for (const mint of mints) units[mint] = [unit]

	const relaysByKey = new Map<string, string>()
	for (const relay of input.relays) {
		const trimmed = relay.trim()
		if (!trimmed) continue
		const key = normalizeNutzapRelayUrl(trimmed)
		if (!relaysByKey.has(key)) relaysByKey.set(key, trimmed)
	}
	const relays = [...relaysByKey.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, url]) => url)

	return buildNutzapInfoTemplate({ mints, units, relays, nutzapPubkey: advertisedKey, createdAt: input.createdAt })
}

/** One mint tag's accepted units, as a sorted, comparison-ready set. */
const mintUnitsOf = (tag: readonly string[]): string[] =>
	Array.from(new Set(tag.slice(2).map((value) => value.trim().toLowerCase()).filter(Boolean))).sort()

/** The mint tags of an event, keyed by normalised URL, with their unit sets. */
const mintMapOf = (tags: readonly (readonly string[])[]): Map<string, string[]> => {
	const map = new Map<string, string[]>()
	for (const tag of tags) {
		if (tag[0] !== 'mint') continue
		const raw = typeof tag[1] === 'string' ? tag[1].trim() : ''
		if (!raw) continue
		const key = mintKey(raw)
		const units = mintUnitsOf(tag)
		const existing = map.get(key)
		if (existing) map.set(key, Array.from(new Set([...existing, ...units])).sort())
		else map.set(key, units)
	}
	return map
}

/** The relay tags of an event, as a normalised set. */
const relaySetOf = (tags: readonly (readonly string[])[]): Set<string> => {
	const relays = new Set<string>()
	for (const tag of tags) {
		if (tag[0] !== 'relay') continue
		const raw = typeof tag[1] === 'string' ? tag[1].trim() : ''
		if (raw) relays.add(normalizeNutzapRelayUrl(raw))
	}
	return relays
}

const sameStringSet = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((value, index) => value === b[index])

const sameMintMaps = (a: Map<string, string[]>, b: Map<string, string[]>): boolean => {
	if (a.size !== b.size) return false
	for (const [key, units] of a) {
		const other = b.get(key)
		if (!other || !sameStringSet(units, other)) return false
	}
	return true
}

const tagValue = (tags: readonly (readonly string[])[], name: string): string | null => {
	for (const tag of tags) {
		if (tag[0] !== name) continue
		const value = typeof tag[1] === 'string' ? tag[1].trim() : ''
		if (value) return value
	}
	return null
}

/**
 * Whether the owner's last published `kind:10019` differs from `draft` — i.e. whether publishing
 * would replace the advert with something new.
 *
 * True when:
 *   - no previous event exists (or it has no usable `pubkey` tag);
 *   - the `pubkey` tag differs (a `03`-prefixed or malformed key is unusable → true, and an event
 *     whose `pubkey` tag is the author's own identity key is explicitly not a valid advert);
 *   - the mint set differs in either direction, comparing normalised URLs as a set (order does
 *     not matter) or a mint's unit set differs;
 *   - the relay set differs (normalised, order-insensitive).
 *
 * False otherwise. `created_at` and `id` are never compared: republishing the same facts is not a
 * change.
 */
export const nutzapInfoNeedsPublish = (lastEvent: NutzapInfoEventLike | null | undefined, draft: NutzapInfoTemplate): boolean => {
	const draftTags = draft.tags
	const draftPubkeyTag = tagValue(draftTags, 'pubkey')
	if (!draftPubkeyTag) return true
	let draftKey: string
	try {
		draftKey = toCashuP2pkPubkey(draftPubkeyTag)
	} catch {
		return true
	}

	if (!lastEvent) return true
	const lastTags = Array.isArray(lastEvent.tags) ? lastEvent.tags : []
	const lastPubkeyTag = tagValue(lastTags, 'pubkey')
	if (!lastPubkeyTag) return true
	let lastKey: string
	try {
		lastKey = toCashuP2pkPubkey(lastPubkeyTag)
	} catch {
		// A `03`-prefixed (or otherwise non-`02`) lock key is not a valid NIP-61 advertisement,
		// so the event must be replaced.
		return true
	}
	if (lastKey !== draftKey) return true

	// NIP-61 L40: the `pubkey` tag must not be the recipient's Nostr identity key. A previous
	// event that advertised it is wrong even when the bytes look like a lock key.
	const author = typeof lastEvent.pubkey === 'string' ? lastEvent.pubkey.trim().toLowerCase() : ''
	if (author) {
		if (lastKey === author || lastKey === `02${author}`) return true
	}

	if (!sameMintMaps(mintMapOf(lastTags), mintMapOf(draftTags))) return true
	if (!sameStringSet([...relaySetOf(lastTags)].sort(), [...relaySetOf(draftTags)].sort())) return true

	return false
}