/**
 * Clean product and category URLs (ADR-0047).
 *
 * - Category page: `/products/<category-slug>`
 * - Product page:  `/products/<main-category-slug>/<title-slug>-<code>`
 *
 * The code is a short hash of the listing's stable address
 * (`30402:<pubkey>:<d>`), so it survives edits, unlike the event id. Lookup is
 * by code only; the slugs are there for people and are corrected by redirect.
 *
 * Pure: no network, no DOM. Read by the browser bundle, the Bun server and
 * `ui/` views.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { utf8ToBytes } from '@noble/hashes/utils.js'
import { nip19 } from 'nostr-tools'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'

export const PRODUCT_KIND = 30402
export const PRODUCTS_BASE_PATH = '/products'

/** Characters in a code shared in links. Matching is by prefix, so this can grow later. */
export const PRODUCT_CODE_LENGTH = 8
/** Shortest code a URL may carry. */
export const MIN_PRODUCT_CODE_LENGTH = 8
/** Longest title slug kept in a product path. */
export const MAX_TITLE_SLUG_LENGTH = 60
/** Slug used for a listing with no usable main category. */
export const FALLBACK_CATEGORY_SLUG = 'other'
/** Slug used for a listing whose title slugifies to nothing. */
export const FALLBACK_TITLE_SLUG = 'product'

/** Crockford base32, lowercase: no i, l, o or u, so codes are easy to read aloud. */
const CODE_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${MIN_PRODUCT_CODE_LENGTH},}$`)
const EVENT_ID_PATTERN = /^[0-9a-f]{64}$/i

/** The parts of a kind 30402 event the URL helpers read. */
export interface ProductUrlSource {
	pubkey: string
	tags: string[][]
}

/** The listing parts a caller without the full event can still provide. */
export interface ProductUrlParts {
	pubkey: string
	d: string
	title?: string
	/** The listing's `t` tag values in tag order; the first is the main category. */
	categories?: readonly string[]
}

// --- slugs ---------------------------------------------------------------

/**
 * Lowercase, accents dropped, `&` read as "and", every run of other
 * non-alphanumerics collapsed to one `-`, no leading or trailing `-`.
 */
export function slugify(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/&/g, ' and ')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
}

/** Cut a slug to `max` characters, preferring a `-` boundary. */
function truncateSlug(slug: string, max: number): string {
	if (slug.length <= max) return slug
	const cut = slug.slice(0, max)
	const boundary = cut.lastIndexOf('-')
	return (boundary > max / 2 ? cut.slice(0, boundary) : cut).replace(/-+$/g, '')
}

/** The slug of a category name; `other` when the name slugifies to nothing. */
export function categorySlug(name: string | undefined | null): string {
	if (!name) return FALLBACK_CATEGORY_SLUG
	const known = PRODUCT_CATEGORIES.find((category) => slugify(category) === slugify(name))
	return slugify(known ?? name) || FALLBACK_CATEGORY_SLUG
}

/** The `PRODUCT_CATEGORIES` name for a slug, or undefined for any other slug. */
export function categoryNameFromSlug(slug: string): (typeof PRODUCT_CATEGORIES)[number] | undefined {
	const wanted = slug.toLowerCase()
	return PRODUCT_CATEGORIES.find((category) => slugify(category) === wanted)
}

/**
 * The `#t` value to filter by for a category slug: the known category name,
 * or the slug itself for any other tag (exact for single-word lowercase tags).
 */
export function categoryTagFromSlug(slug: string): string {
	return categoryNameFromSlug(slug) ?? slug.toLowerCase()
}

export function titleSlug(title: string | undefined | null): string {
	return truncateSlug(slugify(title ?? ''), MAX_TITLE_SLUG_LENGTH) || FALLBACK_TITLE_SLUG
}

// --- code ----------------------------------------------------------------

function base32(bytes: Uint8Array): string {
	let out = ''
	let buffer = 0
	let bits = 0
	for (const byte of bytes) {
		buffer = (buffer << 8) | byte
		bits += 8
		while (bits >= 5) {
			out += CODE_ALPHABET[(buffer >>> (bits - 5)) & 31]
			bits -= 5
		}
		buffer &= (1 << bits) - 1
	}
	if (bits > 0) out += CODE_ALPHABET[(buffer << (5 - bits)) & 31]
	return out
}

const fullCodeCache = new Map<string, string>()

/** The full 52-character code of an address. Links carry a prefix of it. */
export function fullProductCode(pubkey: string, d: string): string {
	const key = `${pubkey.toLowerCase()}:${d}`
	const cached = fullCodeCache.get(key)
	if (cached) return cached
	const code = base32(sha256(utf8ToBytes(key)))
	if (fullCodeCache.size > 5000) fullCodeCache.clear()
	fullCodeCache.set(key, code)
	return code
}

/** The short code a product link carries. */
export function productCode(pubkey: string, d: string): string {
	return fullProductCode(pubkey, d).slice(0, PRODUCT_CODE_LENGTH)
}

export function isProductCode(value: string): boolean {
	return CODE_PATTERN.test(value)
}

/** True when `code` (from a URL) identifies the address `pubkey:d`. */
export function productCodeMatches(code: string, pubkey: string, d: string): boolean {
	const wanted = code.toLowerCase()
	return isProductCode(wanted) && fullProductCode(pubkey, d).startsWith(wanted)
}

// --- reading events ------------------------------------------------------

function tagValue(source: ProductUrlSource, name: string): string | undefined {
	return source.tags.find((tag) => tag[0] === name)?.[1]
}

export function productUrlParts(source: ProductUrlSource): ProductUrlParts {
	return {
		pubkey: source.pubkey,
		d: tagValue(source, 'd') ?? '',
		title: tagValue(source, 'title'),
		categories: source.tags.filter((tag) => tag[0] === 't' && !!tag[1]).map((tag) => tag[1]),
	}
}

/** The listing's main category: its first `t` tag. */
export function mainCategory(source: ProductUrlSource): string | undefined {
	return productUrlParts(source).categories?.[0]
}

// --- paths ---------------------------------------------------------------

export function categoryPath(name: string): string {
	return `${PRODUCTS_BASE_PATH}/${categorySlug(name)}`
}

export function productPathFromParts(parts: ProductUrlParts): string {
	return `${PRODUCTS_BASE_PATH}/${categorySlug(parts.categories?.[0])}/${titleSlug(parts.title)}-${productCode(parts.pubkey, parts.d)}`
}

/** The canonical path of a kind 30402 listing. */
export function productPath(source: ProductUrlSource): string {
	return productPathFromParts(productUrlParts(source))
}

/** For callers that only hold an event id: the old URL, which redirects to the canonical one. */
export function legacyProductPath(eventId: string): string {
	return `${PRODUCTS_BASE_PATH}/${eventId}`
}

// --- parsing -------------------------------------------------------------

/** Split a `<title-slug>-<code>` segment. Returns null when it carries no valid code. */
export function parseProductSlug(segment: string): { titleSlug: string; code: string } | null {
	const value = segment.toLowerCase()
	const dash = value.lastIndexOf('-')
	const code = dash === -1 ? value : value.slice(dash + 1)
	if (!isProductCode(code)) return null
	return { titleSlug: dash === -1 ? '' : value.slice(0, dash), code }
}

export type LegacyProductRef = { type: 'event-id'; id: string } | { type: 'address'; pubkey: string; d: string }

/** A one-segment legacy product reference: a 64-hex event id or a kind 30402 naddr. */
export function parseLegacyProductRef(segment: string): LegacyProductRef | null {
	if (EVENT_ID_PATTERN.test(segment)) return { type: 'event-id', id: segment.toLowerCase() }
	if (!segment.startsWith('naddr1')) return null
	try {
		const decoded = nip19.decode(segment)
		if (decoded.type !== 'naddr' || decoded.data.kind !== PRODUCT_KIND) return null
		return { type: 'address', pubkey: decoded.data.pubkey, d: decoded.data.identifier }
	} catch {
		return null
	}
}

/** Whole-path classification of a `/products/...` pathname. */
export type ProductsPathRef =
	| { type: 'index' }
	| { type: 'category'; slug: string }
	| { type: 'legacy'; ref: LegacyProductRef }
	| { type: 'product'; categorySlug: string; titleSlug: string; code: string }
	| { type: 'unknown' }

export function parseProductsPath(pathname: string): ProductsPathRef {
	const segments = pathname.split('?')[0].split('/').filter(Boolean).map(safeDecode)
	if (segments[0] !== 'products') return { type: 'unknown' }
	if (segments.length === 1) return { type: 'index' }
	if (segments.length === 2) {
		const legacy = parseLegacyProductRef(segments[1])
		return legacy ? { type: 'legacy', ref: legacy } : { type: 'category', slug: segments[1].toLowerCase() }
	}
	if (segments.length === 3) {
		const parsed = parseProductSlug(segments[2])
		if (!parsed) return { type: 'unknown' }
		return { type: 'product', categorySlug: segments[1].toLowerCase(), ...parsed }
	}
	return { type: 'unknown' }
}

function safeDecode(segment: string): string {
	try {
		return decodeURIComponent(segment)
	} catch {
		return segment
	}
}

// --- choosing a listing --------------------------------------------------

/** The address string `30402:<pubkey>:<d>`. */
export function productAddress(pubkey: string, d: string): string {
	return `${PRODUCT_KIND}:${pubkey}:${d}`
}

export function parseProductAddress(address: string): { pubkey: string; d: string } | null {
	const match = /^30402:([0-9a-f]{64}):(.*)$/i.exec(address)
	return match ? { pubkey: match[1].toLowerCase(), d: match[2] } : null
}

export interface CodeMatchHints {
	categorySlug?: string
	titleSlug?: string
}

/**
 * Pick the listing a code refers to from candidate events. Only kind 30402
 * events whose address matches the code count; the newest version of each
 * address is used. Several addresses can share a short code: the one whose
 * category and title slugs match the URL wins, then the lexically smallest
 * address, so every client picks the same listing.
 */
export function pickProductForCode<T extends ProductUrlSource & { kind?: number; created_at?: number }>(
	code: string,
	candidates: Iterable<T>,
	hints: CodeMatchHints = {},
): T | null {
	const byAddress = new Map<string, T>()
	for (const event of candidates) {
		if (event.kind !== undefined && event.kind !== PRODUCT_KIND) continue
		const d = tagValue(event, 'd')
		if (d === undefined || !productCodeMatches(code, event.pubkey, d)) continue
		const address = productAddress(event.pubkey, d)
		const current = byAddress.get(address)
		if (!current || (event.created_at ?? 0) > (current.created_at ?? 0)) byAddress.set(address, event)
	}
	return chooseAmongCodeMatches(byAddress, hints)
}

/**
 * Tie-break between distinct addresses that all match one short code: the
 * listing whose category and title slugs match the URL wins, then the
 * lexically smallest address. Exported for tests (collisions cannot be found
 * by hand at 40 bits).
 */
export function chooseAmongCodeMatches<T extends ProductUrlSource>(byAddress: Map<string, T>, hints: CodeMatchHints = {}): T | null {
	if (byAddress.size === 0) return null
	const score = (event: T) => {
		const parts = productUrlParts(event)
		return (
			(hints.categorySlug && categorySlug(parts.categories?.[0]) === hints.categorySlug ? 2 : 0) +
			(hints.titleSlug && titleSlug(parts.title) === hints.titleSlug ? 1 : 0)
		)
	}
	const ranked = [...byAddress.entries()].sort(
		([addrA, a], [addrB, b]) => score(b) - score(a) || (addrA < addrB ? -1 : addrA > addrB ? 1 : 0),
	)
	return ranked[0]?.[1] ?? null
}

/** True when `pathname` already is `canonical` (case-insensitive, trailing slash ignored). */
export function isCanonicalPath(pathname: string, canonical: string): boolean {
	const normalize = (value: string) => safeDecode(value.split('?')[0]).replace(/\/+$/, '').toLowerCase()
	return normalize(pathname) === normalize(canonical)
}
