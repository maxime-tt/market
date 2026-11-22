/**
 * Invite links, causes and the web of influence — the protocol layer (ADR-0042).
 *
 * Everything here is pure: no relay, no signer, no network. Hosts build
 * filters and event templates with these helpers, sign through their own
 * capability, and feed fetched events back through the parsers.
 *
 * Three event shapes, all NIP-78 application data (kind 30078) so no new kind
 * is introduced. Each carries an `l` label so the app's existing V4V share
 * events (`l: v4v_share`, same kind) never collide with them.
 *
 *   joined-via   — signed by the person who joined. One per person
 *                  (`d: plebeian:joined-via`), naming who invited them (`p`)
 *                  and, optionally, the cause they joined for (`a`).
 *   cause        — signed by the cause owner. Title, summary, image and an
 *                  optional sats goal; `d` is the cause's short id.
 *   cause-support — signed by a supporter, one per cause
 *                  (`d: plebeian:cause-support:<coordinate>`).
 *
 * Nothing about an invite is stored by the server or in the browser: the link
 * carries the inviter, and the only record is the joiner's own signed event.
 */
import { nip19 } from 'nostr-tools'

export const INVITE_EVENT_KIND = 30078

/** The two URL prefixes an invite link may use. `/21/` is the short one. */
export const INVITE_PREFIXES = ['21', '600bn', 'join'] as const
export type InvitePrefix = (typeof INVITE_PREFIXES)[number]
export const DEFAULT_INVITE_PREFIX: InvitePrefix = '21'

export const JOINED_VIA_LABEL = 'joined_via'
export const JOINED_VIA_D_TAG = 'plebeian:joined-via'
export const CAUSE_LABEL = 'cause'
export const CAUSE_SUPPORT_LABEL = 'cause_support'
export const CAUSE_SUPPORT_D_PREFIX = 'plebeian:cause-support:'

/** Default thank-you share for the person who invited a seller: 2% of each sale. */
export const REFERRAL_REWARD_FRACTION = 0.02

const HEX_PUBKEY = /^[0-9a-f]{64}$/
const NAME = /^[a-z0-9][a-z0-9._-]{0,29}$/
const CAUSE_ID = /^[a-z0-9][a-z0-9-]{0,47}$/
/**
 * Kind 30078 is shared by every app, so on the wire a cause's `d` is
 * namespaced (`plebeian:cause:<id>`) and can never overwrite another app's
 * data. Everywhere else, including links, the bare id is used.
 */
export const CAUSE_D_PREFIX = 'plebeian:cause:'
export const causeWireD = (id: string): string => `${CAUSE_D_PREFIX}${id}`
const causeIdFromWire = (d: string): string | null =>
	d.startsWith(CAUSE_D_PREFIX) && CAUSE_ID.test(d.slice(CAUSE_D_PREFIX.length)) ? d.slice(CAUSE_D_PREFIX.length) : null

export function isHexPubkey(value: unknown): value is string {
	return typeof value === 'string' && HEX_PUBKEY.test(value)
}

export function isInvitePrefix(value: unknown): value is InvitePrefix {
	return typeof value === 'string' && (INVITE_PREFIXES as readonly string[]).includes(value)
}

// ---------------------------------------------------------------------------
// The link
// ---------------------------------------------------------------------------

/** What the second path segment of an invite link names. */
export type InviteRef = { kind: 'name'; name: string } | { kind: 'pubkey'; pubkey: string }

/**
 * Parse the inviter segment: `@name`, `npub1…`, or a 64-char hex pubkey.
 * Returns null for anything else, so a malformed link is a clean "not found".
 */
export function parseInviteRef(segment: string): InviteRef | null {
	let value: string
	try {
		value = decodeURIComponent(segment).trim()
	} catch {
		return null
	}
	if (value.startsWith('@')) {
		const name = value.slice(1).toLowerCase()
		return NAME.test(name) ? { kind: 'name', name } : null
	}
	const lower = value.toLowerCase()
	if (HEX_PUBKEY.test(lower)) return { kind: 'pubkey', pubkey: lower }
	if (lower.startsWith('npub1')) {
		try {
			const decoded = nip19.decode(lower)
			if (decoded.type === 'npub' && isHexPubkey(decoded.data)) return { kind: 'pubkey', pubkey: decoded.data }
		} catch {
			return null
		}
	}
	return null
}

/** Name lookups the host supplies — on the server these are in-memory maps. */
export interface InviteNameLookups {
	/** `name@instance` NIP-05 names. */
	nip05(name: string): string | null
	/** Paid `/<name>` web addresses. */
	vanity(name: string): string | null
}

/** Resolve a parsed ref to a pubkey. NIP-05 names win over web addresses. */
export function resolveInviteRef(ref: InviteRef, lookups: InviteNameLookups): string | null {
	if (ref.kind === 'pubkey') return ref.pubkey
	const pubkey = lookups.nip05(ref.name) ?? lookups.vanity(ref.name)
	return isHexPubkey(pubkey) ? pubkey : null
}

export interface InviteLinkInput {
	prefix?: InvitePrefix
	pubkey: string
	/** A Plebeian name; when present the link uses `@name` instead of the npub. */
	name?: string | null
	/** A cause id (`d`) owned by the inviter, or a full cause coordinate owned by someone else. */
	cause?: { author: string; d: string } | null
}

/** Build the path part of an invite link, e.g. `/21/@alice/c/clean-beaches`. */
export function buildInvitePath({ prefix = DEFAULT_INVITE_PREFIX, pubkey, name, cause }: InviteLinkInput): string {
	const who = name && NAME.test(name.toLowerCase()) ? `@${name.toLowerCase()}` : nip19.npubEncode(pubkey)
	let path = `/${prefix}/${who}`
	if (cause) path += `/c/${encodeCauseSegment(cause, pubkey)}`
	return path
}

/** A cause owned by the inviter is just its id; anyone else's is an naddr. */
export function encodeCauseSegment(cause: { author: string; d: string }, inviter: string): string {
	if (cause.author === inviter && CAUSE_ID.test(cause.d)) return cause.d
	return nip19.naddrEncode({ kind: INVITE_EVENT_KIND, pubkey: cause.author, identifier: causeWireD(cause.d) })
}

/** Reverse of {@link encodeCauseSegment}. */
export function parseCauseSegment(segment: string, inviter: string): { author: string; d: string } | null {
	let value: string
	try {
		value = decodeURIComponent(segment).trim()
	} catch {
		return null
	}
	if (value.startsWith('naddr1')) {
		try {
			const decoded = nip19.decode(value)
			if (decoded.type !== 'naddr' || decoded.data.kind !== INVITE_EVENT_KIND || !isHexPubkey(decoded.data.pubkey)) return null
			const d = causeIdFromWire(decoded.data.identifier)
			return d ? { author: decoded.data.pubkey, d } : null
		} catch {
			return null
		}
	}
	const d = value.toLowerCase()
	return CAUSE_ID.test(d) && isHexPubkey(inviter) ? { author: inviter, d } : null
}

// ---------------------------------------------------------------------------
// Event templates and parsers
// ---------------------------------------------------------------------------

export interface EventTemplate {
	kind: number
	content: string
	created_at: number
	tags: string[][]
}

export interface SignedEventLike {
	id?: string
	pubkey: string
	kind: number
	content: string
	created_at: number
	tags: string[][]
}

function tagValue(event: { tags: string[][] }, name: string): string | undefined {
	return event.tags.find((tag) => tag[0] === name)?.[1]
}

function hasLabel(event: { tags: string[][] }, label: string): boolean {
	return event.tags.some((tag) => tag[0] === 'l' && tag[1] === label)
}

export function causeCoordinate(cause: { author: string; d: string }): string {
	return `${INVITE_EVENT_KIND}:${cause.author}:${causeWireD(cause.d)}`
}

export function parseCauseCoordinate(value: string | undefined): { author: string; d: string } | null {
	if (!value) return null
	const [kind, author, ...rest] = value.split(':')
	const d = causeIdFromWire(rest.join(':'))
	if (kind !== String(INVITE_EVENT_KIND) || !isHexPubkey(author) || !d) return null
	return { author, d }
}

const nowSeconds = () => Math.floor(Date.now() / 1000)

/** The joiner's own record of who invited them. */
export function buildJoinedViaTemplate(input: {
	referrer: string
	cause?: { author: string; d: string } | null
	prefix?: InvitePrefix
	now?: number
}): EventTemplate {
	if (!isHexPubkey(input.referrer)) throw new Error('referrer must be a hex pubkey')
	const tags: string[][] = [
		['d', JOINED_VIA_D_TAG],
		['l', JOINED_VIA_LABEL],
		['p', input.referrer],
	]
	if (input.cause) tags.push(['a', causeCoordinate(input.cause)])
	if (input.prefix) tags.push(['link', input.prefix])
	return { kind: INVITE_EVENT_KIND, content: '', created_at: input.now ?? nowSeconds(), tags }
}

export interface JoinedVia {
	joiner: string
	referrer: string
	cause: { author: string; d: string } | null
	createdAt: number
}

/** Validate a fetched joined-via event. Self-referrals are rejected. */
export function parseJoinedVia(event: SignedEventLike): JoinedVia | null {
	if (event.kind !== INVITE_EVENT_KIND || !hasLabel(event, JOINED_VIA_LABEL)) return null
	if (tagValue(event, 'd') !== JOINED_VIA_D_TAG) return null
	const referrer = tagValue(event, 'p')
	if (!isHexPubkey(referrer) || !isHexPubkey(event.pubkey) || referrer === event.pubkey) return null
	return { joiner: event.pubkey, referrer, cause: parseCauseCoordinate(tagValue(event, 'a')), createdAt: event.created_at }
}

export interface CauseInput {
	title: string
	summary: string
	description?: string
	image?: string
	goalSats?: number | null
}

export interface Cause extends Required<Omit<CauseInput, 'goalSats'>> {
	author: string
	d: string
	goalSats: number | null
	coordinate: string
	createdAt: number
}

/** A short, URL-safe cause id from its title. */
export function causeIdFromTitle(title: string): string {
	const slug = title
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40)
		.replace(/-+$/g, '')
	return CAUSE_ID.test(slug) ? slug : `cause-${Math.random().toString(36).slice(2, 8)}`
}

export function isValidCauseId(value: string): boolean {
	return CAUSE_ID.test(value)
}

export function buildCauseTemplate(d: string, input: CauseInput, now = nowSeconds()): EventTemplate {
	if (!CAUSE_ID.test(d)) throw new Error('invalid cause id')
	const title = input.title.trim()
	if (!title) throw new Error('a cause needs a title')
	const tags: string[][] = [
		['d', causeWireD(d)],
		['l', CAUSE_LABEL],
		['title', title.slice(0, 120)],
		['summary', input.summary.trim().slice(0, 280)],
	]
	if (input.image?.trim()) tags.push(['image', input.image.trim()])
	if (input.goalSats && input.goalSats > 0) tags.push(['goal', String(Math.floor(input.goalSats))])
	return { kind: INVITE_EVENT_KIND, content: (input.description ?? '').trim(), created_at: now, tags }
}

export function parseCause(event: SignedEventLike): Cause | null {
	if (event.kind !== INVITE_EVENT_KIND || !hasLabel(event, CAUSE_LABEL) || !isHexPubkey(event.pubkey)) return null
	const d = causeIdFromWire(tagValue(event, 'd') ?? '')
	const title = tagValue(event, 'title')
	if (!d || !title) return null
	const image = tagValue(event, 'image') ?? ''
	const goal = Number.parseInt(tagValue(event, 'goal') ?? '', 10)
	return {
		author: event.pubkey,
		d,
		title,
		summary: tagValue(event, 'summary') ?? '',
		description: event.content,
		image: /^https?:\/\//i.test(image) ? image : '',
		goalSats: Number.isFinite(goal) && goal > 0 ? goal : null,
		coordinate: causeCoordinate({ author: event.pubkey, d }),
		createdAt: event.created_at,
	}
}

export function buildCauseSupportTemplate(cause: { author: string; d: string }, now = nowSeconds()): EventTemplate {
	const coordinate = causeCoordinate(cause)
	return {
		kind: INVITE_EVENT_KIND,
		content: '',
		created_at: now,
		tags: [
			['d', `${CAUSE_SUPPORT_D_PREFIX}${coordinate}`],
			['l', CAUSE_SUPPORT_LABEL],
			['a', coordinate],
			['p', cause.author],
		],
	}
}

/** Returns the supporter pubkey for a valid support event of `coordinate`. */
export function parseCauseSupport(event: SignedEventLike, coordinate: string): string | null {
	if (event.kind !== INVITE_EVENT_KIND || !hasLabel(event, CAUSE_SUPPORT_LABEL)) return null
	if (tagValue(event, 'a') !== coordinate || tagValue(event, 'd') !== `${CAUSE_SUPPORT_D_PREFIX}${coordinate}`) return null
	return isHexPubkey(event.pubkey) ? event.pubkey : null
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export type InviteFilter = {
	kinds: number[]
	authors?: string[]
	'#l'?: string[]
	'#p'?: string[]
	'#a'?: string[]
	'#d'?: string[]
	limit?: number
}

export const joinedViaOfFilter = (pubkey: string): InviteFilter => ({
	kinds: [INVITE_EVENT_KIND],
	authors: [pubkey],
	'#d': [JOINED_VIA_D_TAG],
})

export const joinedViaByReferrersFilter = (referrers: string[], limit = 500): InviteFilter => ({
	kinds: [INVITE_EVENT_KIND],
	'#l': [JOINED_VIA_LABEL],
	'#p': referrers,
	limit,
})

export const joinedViaForCauseFilter = (coordinate: string, limit = 500): InviteFilter => ({
	kinds: [INVITE_EVENT_KIND],
	'#l': [JOINED_VIA_LABEL],
	'#a': [coordinate],
	limit,
})

export const causeFilter = (cause: { author: string; d: string }): InviteFilter => ({
	kinds: [INVITE_EVENT_KIND],
	authors: [cause.author],
	'#d': [causeWireD(cause.d)],
})

export const causesByAuthorFilter = (author: string): InviteFilter => ({
	kinds: [INVITE_EVENT_KIND],
	authors: [author],
	'#l': [CAUSE_LABEL],
})

export const causeSupportFilter = (coordinate: string, limit = 500): InviteFilter => ({
	kinds: [INVITE_EVENT_KIND],
	'#l': [CAUSE_SUPPORT_LABEL],
	'#a': [coordinate],
	limit,
})

// ---------------------------------------------------------------------------
// The web of influence
// ---------------------------------------------------------------------------

export interface ChampionLevel {
	id: 'newcomer' | 'connector' | 'champion' | 'legend'
	name: string
	min: number
}

/** Badge levels by number of people someone brought in directly. */
export const CHAMPION_LEVELS: readonly ChampionLevel[] = [
	{ id: 'newcomer', name: 'Newcomer', min: 0 },
	{ id: 'connector', name: 'Connector', min: 1 },
	{ id: 'champion', name: 'Champion', min: 10 },
	{ id: 'legend', name: 'Legend', min: 100 },
]

export function championLevelFor(directCount: number): { level: ChampionLevel; next: ChampionLevel | null } {
	let level = CHAMPION_LEVELS[0]
	for (const candidate of CHAMPION_LEVELS) if (directCount >= candidate.min) level = candidate
	const next = CHAMPION_LEVELS.find((candidate) => candidate.min > directCount) ?? null
	return { level, next }
}

/**
 * Keep one record per joiner: the earliest valid one. A replaceable event
 * already gives one per author on a well-behaved relay; this makes the graph
 * correct when several relays disagree.
 */
export function dedupeJoinedVia(records: Iterable<JoinedVia>): JoinedVia[] {
	const byJoiner = new Map<string, JoinedVia>()
	for (const record of records) {
		const existing = byJoiner.get(record.joiner)
		if (!existing || record.createdAt < existing.createdAt) byJoiner.set(record.joiner, record)
	}
	return Array.from(byJoiner.values())
}

export interface InfluenceSummary {
	direct: JoinedVia[]
	second: JoinedVia[]
	level: ChampionLevel
	next: ChampionLevel | null
}

/**
 * Two levels of the graph around `root`: who `root` brought in, and who those
 * people brought in. The root itself and anyone already counted are never
 * counted twice, so a cycle cannot inflate the numbers.
 */
export function summarizeInfluence(root: string, records: Iterable<JoinedVia>): InfluenceSummary {
	const all = dedupeJoinedVia(records)
	const direct = all.filter((record) => record.referrer === root && record.joiner !== root)
	const directSet = new Set(direct.map((record) => record.joiner))
	const second = all.filter((record) => directSet.has(record.referrer) && record.joiner !== root && !directSet.has(record.joiner))
	const { level, next } = championLevelFor(direct.length)
	return { direct, second, level, next }
}

/** Who brought the most people to a cause, highest first. */
export function rankCauseChampions(records: Iterable<JoinedVia>, limit = 10): Array<{ pubkey: string; count: number }> {
	const counts = new Map<string, number>()
	for (const record of dedupeJoinedVia(records)) counts.set(record.referrer, (counts.get(record.referrer) ?? 0) + 1)
	return Array.from(counts, ([pubkey, count]) => ({ pubkey, count }))
		.sort((a, b) => b.count - a.count || a.pubkey.localeCompare(b.pubkey))
		.slice(0, limit)
}

// ---------------------------------------------------------------------------
// Thank-you share (V4V)
// ---------------------------------------------------------------------------

export interface StoredShare {
	id: string
	pubkey: string
	name: string
	/** Fraction of each sale, 0..1, exactly as the V4V share event stores it. */
	percentage: number
}

/**
 * Add the person who invited a seller to that seller's V4V shares. Existing
 * recipients keep their share; the new one is added on top. Returns null when
 * the referrer is already a recipient or the total would pass 100%.
 */
export function addReferralShare(stored: StoredShare[], referrer: string, fraction = REFERRAL_REWARD_FRACTION): StoredShare[] | null {
	if (!isHexPubkey(referrer) || fraction <= 0) return null
	if (stored.some((share) => share.pubkey === referrer)) return null
	const total = stored.reduce((acc, share) => acc + share.percentage, 0)
	if (total + fraction > 1) return null
	return [...stored, { id: `referral-${referrer.slice(0, 8)}`, pubkey: referrer, name: '', percentage: fraction }]
}
