/**
 * The Tip Jar — the protocol layer (ADR-0061).
 *
 * Everything here is pure: no relay, no signer, no network. Hosts build
 * filters and templates with these helpers, sign through their own
 * capability, and feed what they read back through the parsers.
 *
 * Money in:
 *   - Lightning: ordinary NIP-57 zaps to the site's tip npub. Any Nostr client
 *     can tip; the receipt (kind 9735) is read back and its zap request
 *     checked here. A zap request carrying an `anon` tag is credited to nobody.
 *   - Onchain: a fresh address per tip, handed out and watched by the server
 *     (`platform/server/http/tipJar.ts`). The server reports what each address
 *     received; this module treats those rows like any other tip.
 *
 * Money out: every Routstr spend is a kind-30078 record (`l: tip_spend`)
 * signed by the tip npub or the site owner, naming what it paid for (a pull
 * request) and how many sats it used. Tips are spent oldest first, so who
 * paid for what is arithmetic anyone can redo from the public events.
 *
 * Receipt presence is not settlement proof (AGENTS.md): a zap receipt is the
 * wallet provider's claim. These are tips, not purchases, so a receipt is the
 * signal the books are built from, and the page says so.
 */
import { nip19 } from 'nostr-tools'

export const TIP_JAR_PLUGIN_ID = 'plebeian.tip-jar'
export const TIP_LEDGER_KIND = 30078
export const ZAP_REQUEST_KIND = 9734
export const ZAP_RECEIPT_KIND = 9735

export const TIP_SPEND_LABEL = 'tip_spend'
export const TIP_SPEND_D_PREFIX = 'plebeian:tip-spend:'
export const TIP_HIDE_LABEL = 'tip_hide'
export const TIP_HIDE_D_PREFIX = 'plebeian:tip-hide:'

/** Preset amounts on the tip box, each with a plain label. */
export const TIP_PRESETS: readonly { sats: number; label: string }[] = [
	{ sats: 21, label: 'a thank you' },
	{ sats: 1_000, label: 'a coffee' },
	{ sats: 10_000, label: 'a feature' },
	{ sats: 21_000, label: 'the meme' },
	{ sats: 100_000, label: 'a whole sprint' },
]

/**
 * The smallest tip the page asks for. Every tip, however small, gets the full
 * receipt: where its sats went and which fix or feature they paid for.
 */
export const TIP_MIN_SATS = 21
/**
 * Onchain tips below this are refused: under ~300 sats is dust, and a few
 * thousand sats can be eaten by the fee to spend it later. Lightning has no such floor.
 */
export const ONCHAIN_MIN_SATS = 10_000

/**
 * Default credit bar: lifetime tips at or above this get named in a code
 * comment and in FUELLED_BY.md. Below it, a tipper who says yes is named in
 * the commit trailer only. The owner can lower it in /admin/tip-jar as sats
 * buy more over time (`tipJar.creditThresholdSats`).
 */
export const CREDIT_THRESHOLD_SATS = 10_000
/** @deprecated use {@link CREDIT_THRESHOLD_SATS} */
export const CODE_COMMENT_THRESHOLD_SATS = CREDIT_THRESHOLD_SATS
/** The lowest the owner can set the credit bar. */
export const CREDIT_THRESHOLD_MIN_SATS = TIP_MIN_SATS

/** A site's credit bar: its setting when valid, else the default. */
export function creditThreshold(setting: unknown): number {
	return typeof setting === 'number' && Number.isInteger(setting) && setting >= CREDIT_THRESHOLD_MIN_SATS ? setting : CREDIT_THRESHOLD_SATS
}
/** Tip messages are short notes, not essays. */
export const TIP_MESSAGE_MAX = 140
export const SPEND_TITLE_MAX = 120

const HEX_PUBKEY = /^[0-9a-f]{64}$/
const HEX_ID = /^[0-9a-f]{64}$/
const SPEND_ID = /^[a-z0-9][a-z0-9-]{0,47}$/
const MAX_SATS = 2_100_000_000_000_000

export type SpendStatus = 'working' | 'shipped'

export interface EventTemplate {
	kind: number
	created_at: number
	tags: string[][]
	content: string
}

export interface SignedEventLike extends EventTemplate {
	id: string
	pubkey: string
	sig: string
}

/** One tip, from either rail. `tipper` is null for an anonymous tip. */
export interface TipRecord {
	id: string
	rail: 'lightning' | 'onchain'
	sats: number
	tipper: string | null
	message: string
	/** Unix seconds: receipt time, or block time for onchain. */
	at: number
}

/** A Routstr spend: sats out of the jar, and what they paid for. */
export interface TipSpend {
	id: string
	author: string
	title: string
	sats: number
	/** The pull request (or commit) the spend paid for. */
	pr: string | null
	status: SpendStatus
	spentAt: number
	shippedAt: number | null
	note: string
	createdAt: number
}

export interface TipHide {
	tipId: string
	hidden: boolean
	createdAt: number
}

export function isHexPubkey(value: unknown): value is string {
	return typeof value === 'string' && HEX_PUBKEY.test(value)
}

export function isSpendId(value: unknown): value is string {
	return typeof value === 'string' && SPEND_ID.test(value)
}

const tagValue = (tags: readonly string[][], name: string): string | undefined => tags.find((t) => t[0] === name)?.[1]

const now = () => Math.floor(Date.now() / 1000)

/** Plain text, one line, capped. Messages are rendered as text, never markup. */
export function cleanMessage(raw: unknown, max = TIP_MESSAGE_MAX): string {
	if (typeof raw !== 'string') return ''
	const flat = raw
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function isHttpsUrl(value: string): boolean {
	try {
		return new URL(value).protocol === 'https:'
	} catch {
		return false
	}
}

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

export type TipFilter = {
	kinds: number[]
	authors?: string[]
	limit?: number
	'#p'?: string[]
	'#l'?: string[]
}

/** Zap receipts for the tip npub. Pass the LNURL provider's pubkey when known; receipts from anyone else are refused anyway. */
export function tipReceiptsFilter(tipPubkey: string, providerPubkey?: string | null): TipFilter {
	return {
		kinds: [ZAP_RECEIPT_KIND],
		'#p': [tipPubkey],
		...(providerPubkey ? { authors: [providerPubkey] } : {}),
		limit: 500,
	}
}

/** Spend and hide records, from the keys the page trusts. */
export function tipLedgerFilter(trusted: readonly string[]): TipFilter {
	return { kinds: [TIP_LEDGER_KIND], authors: [...trusted], '#l': [TIP_SPEND_LABEL, TIP_HIDE_LABEL], limit: 500 }
}

/** The keys whose spend and hide records count: the tip npub and the site owner. */
export function trustedLedgerKeys(tipPubkey: string | null | undefined, ownerPubkey: string | null | undefined): string[] {
	return [...new Set([tipPubkey, ownerPubkey].filter(isHexPubkey))]
}

// ---------------------------------------------------------------------------
// Lightning: zap requests and receipts
// ---------------------------------------------------------------------------

/**
 * The zap request (kind 9734) a tip sends to the LNURL callback. `anon` marks a
 * tip nobody is credited for; such a request should be signed with a throwaway
 * key so the tipper's real npub never appears.
 */
export function buildTipZapRequest(input: {
	tipPubkey: string
	amountSats: number
	relays: readonly string[]
	lnurl: string
	message?: string
	anonymous: boolean
	createdAt?: number
}): EventTemplate {
	if (!isHexPubkey(input.tipPubkey)) throw new Error('Tip jar has no valid npub')
	if (!Number.isInteger(input.amountSats) || input.amountSats <= 0) throw new Error('Enter a whole number of sats')
	const tags: string[][] = [
		['relays', ...input.relays.slice(0, 5)],
		['amount', String(input.amountSats * 1000)],
		['lnurl', input.lnurl],
		['p', input.tipPubkey],
		['t', 'plebeian-tip'],
	]
	if (input.anonymous) tags.push(['anon'])
	return { kind: ZAP_REQUEST_KIND, created_at: input.createdAt ?? now(), tags, content: cleanMessage(input.message) }
}

/** Amount in millisats from a bolt11 invoice's human-readable part; null if it has none. */
export function bolt11AmountMsat(bolt11: string): number | null {
	const match = /^ln(?:bc|tb|bcrt|tbs)(\d+)([munp]?)1/i.exec(bolt11.trim())
	if (!match) return null
	const value = Number(match[1])
	if (!Number.isFinite(value)) return null
	const multiplier: Record<string, number> = { '': 100_000_000_000, m: 100_000_000, u: 100_000, n: 100, p: 0.1 }
	const msat = value * multiplier[match[2].toLowerCase()]
	return Number.isInteger(msat) ? msat : null
}

export interface ReceiptCheck {
	tipPubkey: string
	/** The LNURL provider's nostr pubkey. Receipts signed by anyone else are refused. */
	providerPubkey: string | null
	/** Signature check for the embedded zap request (inject the SDK seam). */
	verify: (event: SignedEventLike) => boolean
}

/**
 * A zap receipt to the tip npub, as a tip — or null if it doesn't hold up:
 * wrong signer, wrong recipient, no amount, a zap request that isn't signed,
 * isn't to the tip npub, or asked for a different amount than was invoiced.
 */
export function parseTipReceipt(event: SignedEventLike, check: ReceiptCheck): TipRecord | null {
	if (event.kind !== ZAP_RECEIPT_KIND || !HEX_ID.test(event.id)) return null
	// Without the provider's key anyone could publish a "receipt", so none count.
	if (!check.providerPubkey || event.pubkey !== check.providerPubkey) return null
	if (tagValue(event.tags, 'p') !== check.tipPubkey) return null
	const bolt11 = tagValue(event.tags, 'bolt11')
	const description = tagValue(event.tags, 'description')
	if (!bolt11 || !description) return null
	const msat = bolt11AmountMsat(bolt11)
	if (!msat || msat < 1000) return null

	let request: SignedEventLike
	try {
		request = JSON.parse(description) as SignedEventLike
	} catch {
		return null
	}
	if (!request || request.kind !== ZAP_REQUEST_KIND || !Array.isArray(request.tags)) return null
	if (tagValue(request.tags, 'p') !== check.tipPubkey) return null
	const asked = tagValue(request.tags, 'amount')
	if (asked && Number(asked) !== msat) return null
	if (!check.verify(event) || !check.verify(request)) return null

	const anonymous = request.tags.some((t) => t[0] === 'anon')
	return {
		id: event.id,
		rail: 'lightning',
		sats: Math.floor(msat / 1000),
		tipper: anonymous || !isHexPubkey(request.pubkey) ? null : request.pubkey,
		message: cleanMessage(request.content),
		at: event.created_at,
	}
}

// ---------------------------------------------------------------------------
// Onchain rows (from the server)
// ---------------------------------------------------------------------------

export interface OnchainTipRow {
	address: string
	/** Confirmed sats the address received. */
	sats: number
	/** Sats seen in the mempool, not yet confirmed. */
	pendingSats: number
	tipper: string | null
	/** Empty until the owner approves it, unless the reader is the owner. */
	message: string
	/** A message exists and is waiting for the owner's approval. */
	messageHeld?: boolean
	requestedAt: number
	confirmedAt: number | null
}

/** Confirmed onchain rows as tips. Unconfirmed money is shown as waiting, never counted. */
export function onchainTips(rows: readonly OnchainTipRow[]): TipRecord[] {
	return rows
		.filter((row) => row.sats > 0 && row.confirmedAt)
		.map((row) => ({
			id: `onchain:${row.address}`,
			rail: 'onchain' as const,
			sats: row.sats,
			tipper: isHexPubkey(row.tipper) ? row.tipper : null,
			message: cleanMessage(row.message),
			at: row.confirmedAt as number,
		}))
}

// ---------------------------------------------------------------------------
// Spend and hide records
// ---------------------------------------------------------------------------

export interface SpendInput {
	id: string
	title: string
	sats: number
	pr?: string | null
	status: SpendStatus
	spentAt?: number
	shippedAt?: number | null
	note?: string
}

/** A new id for a spend: short, readable, unique enough per site. */
export function newSpendId(title: string, at = now()): string {
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 32)
		.replace(/-+$/g, '')
	return `${slug || 'spend'}-${at.toString(36)}`
}

export function buildSpendTemplate(tipPubkey: string, input: SpendInput, createdAt = now()): EventTemplate {
	if (!isHexPubkey(tipPubkey)) throw new Error('Tip jar has no valid npub')
	if (!isSpendId(input.id)) throw new Error('Spend id must be lower-case letters, numbers and dashes')
	const title = cleanMessage(input.title, SPEND_TITLE_MAX)
	if (!title) throw new Error('Say what the sats paid for')
	if (!Number.isInteger(input.sats) || input.sats <= 0 || input.sats > MAX_SATS) throw new Error('Enter a whole number of sats')
	if (input.pr && !isHttpsUrl(input.pr)) throw new Error('The link must start with https://')
	const spentAt = input.spentAt ?? createdAt
	const tags: string[][] = [
		['d', `${TIP_SPEND_D_PREFIX}${input.id}`],
		['l', TIP_SPEND_LABEL],
		['p', tipPubkey],
		['title', title],
		['amount', String(input.sats)],
		['status', input.status],
		['spent_at', String(spentAt)],
		['alt', `Tip jar spend: ${input.sats} sats on ${title}`],
	]
	if (input.pr) tags.push(['r', input.pr])
	if (input.status === 'shipped') tags.push(['shipped_at', String(input.shippedAt ?? createdAt)])
	return { kind: TIP_LEDGER_KIND, created_at: createdAt, tags, content: cleanMessage(input.note ?? '', 500) }
}

export function parseSpend(event: SignedEventLike, trusted: readonly string[]): TipSpend | null {
	if (event.kind !== TIP_LEDGER_KIND || !trusted.includes(event.pubkey)) return null
	if (tagValue(event.tags, 'l') !== TIP_SPEND_LABEL) return null
	const d = tagValue(event.tags, 'd') ?? ''
	const id = d.startsWith(TIP_SPEND_D_PREFIX) ? d.slice(TIP_SPEND_D_PREFIX.length) : ''
	if (!isSpendId(id)) return null
	const sats = Number(tagValue(event.tags, 'amount'))
	if (!Number.isInteger(sats) || sats <= 0 || sats > MAX_SATS) return null
	const title = cleanMessage(tagValue(event.tags, 'title'), SPEND_TITLE_MAX)
	if (!title) return null
	const statusTag = tagValue(event.tags, 'status')
	const status: SpendStatus = statusTag === 'shipped' ? 'shipped' : 'working'
	const pr = tagValue(event.tags, 'r')
	const spentAt = Number(tagValue(event.tags, 'spent_at'))
	const shippedAt = Number(tagValue(event.tags, 'shipped_at'))
	return {
		id,
		author: event.pubkey,
		title,
		sats,
		pr: pr && isHttpsUrl(pr) ? pr : null,
		status,
		spentAt: Number.isInteger(spentAt) && spentAt > 0 ? spentAt : event.created_at,
		shippedAt: status === 'shipped' ? (Number.isInteger(shippedAt) && shippedAt > 0 ? shippedAt : event.created_at) : null,
		note: cleanMessage(event.content, 500),
		createdAt: event.created_at,
	}
}

export function buildHideTemplate(tipId: string, hidden: boolean, createdAt = now()): EventTemplate {
	if (!tipId || tipId.length > 120) throw new Error('Unknown tip')
	return {
		kind: TIP_LEDGER_KIND,
		created_at: createdAt,
		tags: [
			['d', `${TIP_HIDE_D_PREFIX}${tipId}`],
			['l', TIP_HIDE_LABEL],
			['e', tipId],
			['status', hidden ? 'hidden' : 'shown'],
		],
		content: '',
	}
}

export function parseHide(event: SignedEventLike, trusted: readonly string[]): TipHide | null {
	if (event.kind !== TIP_LEDGER_KIND || !trusted.includes(event.pubkey)) return null
	if (tagValue(event.tags, 'l') !== TIP_HIDE_LABEL) return null
	const d = tagValue(event.tags, 'd') ?? ''
	const tipId = d.startsWith(TIP_HIDE_D_PREFIX) ? d.slice(TIP_HIDE_D_PREFIX.length) : ''
	if (!tipId) return null
	return { tipId, hidden: tagValue(event.tags, 'status') !== 'shown', createdAt: event.created_at }
}

/** Newest record per key wins (replaceable events, possibly from two trusted authors). */
function newestBy<T extends { createdAt: number }>(items: readonly T[], key: (item: T) => string): T[] {
	const best = new Map<string, T>()
	for (const item of items) {
		const k = key(item)
		const current = best.get(k)
		if (!current || item.createdAt > current.createdAt) best.set(k, item)
	}
	return [...best.values()]
}

export interface TipLedger {
	spends: TipSpend[]
	/** Tips whose message an admin hid. */
	hidden: Set<string>
	/** Tips whose message an admin approved for the page. */
	approved: Set<string>
}

/** Spend and hide records from a batch of kind-30078 events. */
export function readLedger(events: readonly SignedEventLike[], trusted: readonly string[]): TipLedger {
	const spends = newestBy(
		events.map((event) => parseSpend(event, trusted)).filter((spend): spend is TipSpend => !!spend),
		(spend) => spend.id,
	)
	const hides = newestBy(
		events.map((event) => parseHide(event, trusted)).filter((hide): hide is TipHide => !!hide),
		(hide) => hide.tipId,
	)
	return {
		spends,
		hidden: new Set(hides.filter((hide) => hide.hidden).map((hide) => hide.tipId)),
		approved: new Set(hides.filter((hide) => !hide.hidden).map((hide) => hide.tipId)),
	}
}

/**
 * Messages are held for approval: a tip's message shows only once an admin
 * has approved it, and hiding it again takes it back off. Returns the ids
 * whose message must not show (the `hidden` set the page functions take).
 */
export function heldMessages(tips: readonly TipRecord[], ledger: Pick<TipLedger, 'approved'>): Set<string> {
	return new Set(tips.filter((tip) => tip.message && !ledger.approved.has(tip.id)).map((tip) => tip.id))
}

/** Tips with a message still waiting for an admin's yes or no. */
export function awaitingApproval(tips: readonly TipRecord[], ledger: Pick<TipLedger, 'approved' | 'hidden'>): TipRecord[] {
	return tips.filter((tip) => tip.message && !ledger.approved.has(tip.id) && !ledger.hidden.has(tip.id)).sort((a, b) => b.at - a.at)
}

/** One tip per id (relays return duplicates). */
export function dedupeTips(tips: readonly TipRecord[]): TipRecord[] {
	const seen = new Map<string, TipRecord>()
	for (const tip of tips) if (!seen.has(tip.id)) seen.set(tip.id, tip)
	return [...seen.values()]
}

// ---------------------------------------------------------------------------
// Oldest-first allocation
// ---------------------------------------------------------------------------

export interface Contribution {
	tipper: string | null
	tipId: string
	sats: number
}

export interface AllocatedSpend extends TipSpend {
	contributions: Contribution[]
	/** Sats of the spend no tip covered (the jar ran dry). */
	unfunded: number
}

export interface Allocation {
	spends: AllocatedSpend[]
	/** Sats of each tip used so far, by tip id. */
	usedByTip: Map<string, number>
	tipped: number
	spent: number
	/** Tipped sats not yet spent. */
	balance: number
}

const byTime =
	<T extends { id: string }>(time: (item: T) => number) =>
	(a: T, b: T) =>
		time(a) - time(b) || a.id.localeCompare(b.id)

/**
 * Spend tips oldest first. Each spend draws on the oldest tip sats not yet
 * used; one spend can draw on several tippers and one tip can fund several
 * spends. Deterministic: anyone with the same events gets the same answer.
 */
export function allocate(tips: readonly TipRecord[], spends: readonly TipSpend[]): Allocation {
	const queue = [...tips].sort(byTime((tip) => tip.at)).map((tip) => ({ tip, left: tip.sats }))
	const usedByTip = new Map<string, number>()
	let head = 0
	const allocated: AllocatedSpend[] = []
	for (const spend of [...spends].sort(byTime((s) => s.spentAt))) {
		let need = spend.sats
		const contributions: Contribution[] = []
		while (need > 0 && head < queue.length) {
			const slot = queue[head]
			const take = Math.min(slot.left, need)
			if (take > 0) {
				contributions.push({ tipper: slot.tip.tipper, tipId: slot.tip.id, sats: take })
				usedByTip.set(slot.tip.id, (usedByTip.get(slot.tip.id) ?? 0) + take)
				slot.left -= take
				need -= take
			}
			if (slot.left === 0) head++
		}
		allocated.push({ ...spend, contributions, unfunded: need })
	}
	const tipped = tips.reduce((sum, tip) => sum + tip.sats, 0)
	const spent = allocated.reduce((sum, spend) => sum + spend.sats - spend.unfunded, 0)
	return { spends: allocated, usedByTip, tipped, spent, balance: tipped - spent }
}

/** Contributions to one spend, merged per tipper, biggest first. Anonymous sats are one entry. */
export function spendBackers(spend: AllocatedSpend): { tipper: string | null; sats: number }[] {
	const merged = new Map<string, { tipper: string | null; sats: number }>()
	for (const part of spend.contributions) {
		const key = part.tipper ?? 'anon'
		const entry = merged.get(key) ?? { tipper: part.tipper, sats: 0 }
		entry.sats += part.sats
		merged.set(key, entry)
	}
	return [...merged.values()].sort((a, b) => b.sats - a.sats)
}

// ---------------------------------------------------------------------------
// Supporters, stream, stats
// ---------------------------------------------------------------------------

export interface Supporter {
	pubkey: string
	total: number
	tips: number
	lastAt: number
	firstAt: number
	lastMessage: string
	spent: number
	/** Shipped spends this person's sats went into. */
	shipped: number
}

export type SupporterSort = 'biggest' | 'recent' | 'month'

/** Named tippers with their totals and what their sats went into. Anonymous tips are left out. */
export function supporters(tips: readonly TipRecord[], allocation: Allocation, hidden: ReadonlySet<string> = new Set()): Supporter[] {
	const byKey = new Map<string, Supporter>()
	for (const tip of tips) {
		if (!tip.tipper) continue
		const entry = byKey.get(tip.tipper) ?? {
			pubkey: tip.tipper,
			total: 0,
			tips: 0,
			lastAt: 0,
			firstAt: tip.at,
			lastMessage: '',
			spent: 0,
			shipped: 0,
		}
		entry.total += tip.sats
		entry.tips += 1
		entry.spent += allocation.usedByTip.get(tip.id) ?? 0
		entry.firstAt = Math.min(entry.firstAt, tip.at)
		if (tip.at >= entry.lastAt) {
			entry.lastAt = tip.at
			if (tip.message && !hidden.has(tip.id)) entry.lastMessage = tip.message
		}
		byKey.set(tip.tipper, entry)
	}
	for (const spend of allocation.spends) {
		if (spend.status !== 'shipped') continue
		for (const tipper of new Set(spend.contributions.map((part) => part.tipper).filter((t): t is string => !!t))) {
			const entry = byKey.get(tipper)
			if (entry) entry.shipped += 1
		}
	}
	return [...byKey.values()]
}

const monthStart = (at: number): number => {
	const date = new Date(at * 1000)
	return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000)
}

/** The Hall of plebs in the chosen order. `month` ranks by sats tipped this calendar month (UTC). */
export function rankSupporters(
	tips: readonly TipRecord[],
	list: readonly Supporter[],
	sort: SupporterSort,
	at = now(),
): (Supporter & { shown: number })[] {
	if (sort === 'recent') return [...list].sort((a, b) => b.lastAt - a.lastAt).map((s) => ({ ...s, shown: s.total }))
	if (sort === 'biggest') return [...list].sort((a, b) => b.total - a.total || a.firstAt - b.firstAt).map((s) => ({ ...s, shown: s.total }))
	const since = monthStart(at)
	const month = new Map<string, number>()
	for (const tip of tips) if (tip.tipper && tip.at >= since) month.set(tip.tipper, (month.get(tip.tipper) ?? 0) + tip.sats)
	return list
		.filter((s) => month.has(s.pubkey))
		.map((s) => ({ ...s, shown: month.get(s.pubkey) ?? 0 }))
		.sort((a, b) => b.shown - a.shown || a.firstAt - b.firstAt)
}

export type StreamItem =
	| { type: 'tip'; at: number; key: string; tip: TipRecord; message: string }
	| { type: 'spent'; at: number; key: string; spend: AllocatedSpend }
	| { type: 'shipped'; at: number; key: string; spend: AllocatedSpend }

/** Tips in, sats spent and fixes shipped as one feed, newest first. Hidden messages are blanked. */
export function buildStream(tips: readonly TipRecord[], allocation: Allocation, hidden: ReadonlySet<string>, limit = 40): StreamItem[] {
	const items: StreamItem[] = []
	for (const tip of tips) items.push({ type: 'tip', at: tip.at, key: `tip:${tip.id}`, tip, message: hidden.has(tip.id) ? '' : tip.message })
	for (const spend of allocation.spends) {
		items.push({ type: 'spent', at: spend.spentAt, key: `spent:${spend.id}`, spend })
		if (spend.status === 'shipped' && spend.shippedAt)
			items.push({ type: 'shipped', at: spend.shippedAt, key: `shipped:${spend.id}`, spend })
	}
	return items.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key)).slice(0, limit)
}

export interface TipStats {
	tipped: number
	spent: number
	balance: number
	shipped: number
	named: number
	/** Average sats per shipped fix, or null before the first one. */
	averageFix: number | null
}

export function tipStats(tips: readonly TipRecord[], allocation: Allocation): TipStats {
	const shipped = allocation.spends.filter((spend) => spend.status === 'shipped')
	const named = new Set(tips.map((tip) => tip.tipper).filter(Boolean)).size
	return {
		tipped: allocation.tipped,
		spent: allocation.spent,
		balance: allocation.balance,
		shipped: shipped.length,
		named,
		averageFix: shipped.length ? Math.round(shipped.reduce((sum, spend) => sum + spend.sats, 0) / shipped.length) : null,
	}
}

/** "About 2 fixes" for an amount, at the site's own average so far; null before there is one. */
export function fixesFor(amountSats: number, averageFix: number | null): number | null {
	if (!averageFix || amountSats <= 0) return null
	return Math.round((amountSats / averageFix) * 10) / 10
}

/** One tipper's receipt: what each of their sats went into, and what is still waiting. */
export function tipperReceipt(pubkey: string, tips: readonly TipRecord[], allocation: Allocation) {
	const mine = tips.filter((tip) => tip.tipper === pubkey).sort((a, b) => b.at - a.at)
	const total = mine.reduce((sum, tip) => sum + tip.sats, 0)
	const parts = allocation.spends
		.map((spend) => ({
			spend,
			sats: spend.contributions.filter((part) => part.tipper === pubkey).reduce((sum, part) => sum + part.sats, 0),
		}))
		.filter((part) => part.sats > 0)
		.sort((a, b) => b.spend.spentAt - a.spend.spentAt)
	const spent = parts.reduce((sum, part) => sum + part.sats, 0)
	return { tips: mine, total, parts, spent, waiting: total - spent }
}

// ---------------------------------------------------------------------------
// Credits in the code
// ---------------------------------------------------------------------------

export interface CreditName {
	pubkey: string
	/** `@name` when the person has one, otherwise a short npub. */
	handle: string
}

export const npubOf = (pubkey: string): string => nip19.npubEncode(pubkey)
export const shortNpub = (pubkey: string): string => {
	const npub = npubOf(pubkey)
	return `${npub.slice(0, 10)}…${npub.slice(-4)}`
}

/**
 * What goes into the code for one spend: a commit trailer line per named
 * backer, and a one-line source comment naming the backers whose lifetime
 * tips reach the credit bar ({@link CREDIT_THRESHOLD_SATS} by default). Anonymous sats are counted
 * but never named.
 */
export function spendCredits(
	spend: AllocatedSpend,
	lifetime: ReadonlyMap<string, number>,
	handleOf: (pubkey: string) => string,
	siteUrl?: string,
	threshold: number = CREDIT_THRESHOLD_SATS,
): { trailers: string[]; comment: string | null; backers: { tipper: string | null; sats: number }[] } {
	const backers = spendBackers(spend)
	const named = backers.filter((b): b is { tipper: string; sats: number } => !!b.tipper)
	const trailers = named.map((b) => `Fuelled-by: ${handleOf(b.tipper)} <${npubOf(b.tipper)}>`)
	const inComment = named.filter((b) => (lifetime.get(b.tipper) ?? 0) >= threshold)
	const funded = spend.sats - spend.unfunded
	const where = siteUrl ? ` · ${siteUrl.replace(/\/+$/, '')}/tip/r/${spend.id}` : ''
	const comment = inComment.length
		? // The short npub sits next to each handle: a handle alone could be claimed by anyone.
			`⚡ Fuelled by ${inComment.map((b) => `${handleOf(b.tipper)} (${shortNpub(b.tipper)})`).join(', ')} — ${funded.toLocaleString('en-GB')} sats${where}`
		: null
	return { trailers, comment, backers }
}

/**
 * `FUELLED_BY.md`: every shipped spend, newest first. Only backers whose
 * lifetime tips reach the credit bar are named; everyone else is counted.
 */
export function fuelledByMarkdown(
	allocation: Allocation,
	handleOf: (pubkey: string) => string,
	siteUrl?: string,
	lifetime: ReadonlyMap<string, number> = new Map(),
	threshold: number = CREDIT_THRESHOLD_SATS,
): string {
	const lines = [
		'# Fuelled by',
		'',
		'Open-source work on this repository paid for with tips, through the Tip Jar (ADR-0061).',
		`Tips are spent oldest first. Tippers who chose credit and have tipped ${threshold.toLocaleString('en-GB')}+ sats in total are named here; every other tip is counted.`,
		...(siteUrl ? [`Tip and see the live books at ${siteUrl.replace(/\/+$/, '')}/tip.`] : []),
		'',
		'| Shipped | What | Sats | Fuelled by |',
		'| ------- | ---- | ---: | ---------- |',
	]
	const shipped = allocation.spends.filter((spend) => spend.status === 'shipped').sort((a, b) => (b.shippedAt ?? 0) - (a.shippedAt ?? 0))
	for (const spend of shipped) {
		const date = new Date((spend.shippedAt ?? spend.spentAt) * 1000).toISOString().slice(0, 10)
		const what = spend.pr ? `[${spend.title.replace(/[|[\]]/g, ' ')}](${spend.pr})` : spend.title.replace(/[|]/g, ' ')
		const backers = spendBackers(spend)
		const named = backers.filter((b) => b.tipper && (lifetime.get(b.tipper) ?? 0) >= threshold).map((b) => handleOf(b.tipper!))
		const others = backers.length - named.length
		const who = [...named, ...(others ? [named.length ? `+${others} more` : `${others} tipper${others === 1 ? '' : 's'}`] : [])].join(', ')
		lines.push(`| ${date} | ${what} | ${(spend.sats - spend.unfunded).toLocaleString('en-GB')} | ${who || '—'} |`)
	}
	if (shipped.length === 0) lines.push('| — | Nothing shipped yet | 0 | — |')
	return `${lines.join('\n')}\n`
}

/** Lifetime sats per named tipper. */
export function lifetimeTotals(tips: readonly TipRecord[]): Map<string, number> {
	const totals = new Map<string, number>()
	for (const tip of tips) if (tip.tipper) totals.set(tip.tipper, (totals.get(tip.tipper) ?? 0) + tip.sats)
	return totals
}
