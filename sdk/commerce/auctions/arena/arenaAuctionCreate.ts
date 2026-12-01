/**
 * `sdk/commerce/auctions/arena/arenaAuctionCreate.ts` — the 1440 (arena create)
 * publish path.
 *
 * ## What this is
 *
 * One auction listing, on the settled protocol: build the create content and its tags
 * from validated form input, sign it with the **seller's** Nostr signer, offer it to the
 * same relay set the arena read reads, and report what each relay did. That is all. There
 * is no edit UI here, no bid, no settlement, no verdict.
 *
 * ## Why it is a pure sdk module
 *
 * `ui/AGENTS.md` — `ui/` may not import `@platform/…`, `nostr-tools` or publish;
 * `AGENTS.md:85-87` — all relay I/O routes through the SDK seam `sdk/core/nostr-io`, via
 * the web host `platform/web/sdkNostrIo.ts`. The caller injects the signer and the
 * publisher, so this module holds no key and opens no socket; the CMS binding in
 * `platform/web/auctions/auctionPublish.ts` supplies both.
 *
 * ## The wire shape, and where each field comes from
 *
 * ```
 * kind:     1440                          (regular kind: the relay replaces nothing)
 * tags:     ["d", <d>]                    the auction's identity within its seller
 *           ["e", <root event id>]        only on an edit: the version it supersedes
 * content:  {"auction_id":<d>, "title":…, "description":…, "image":…, ["media":[…],] "category":…,
 *            "name":…, "startPrice":…, "minIncrement":…, "mode":"fixed"|"antisnipe",
 *            "windowSec":…, "durationSec":…, "sellerWallet":…, "v4vSplit":[…]}
 * ```
 *
 * - **`auction_id` is the one snake_case key, and it is deliberate.** It is the identity
 *   written twice: the `d` tag and the content must agree or the event addresses two
 *   auctions at once (`arenaAuctionRead.ts` refuses it as `arena.bad_identity`). The read
 *   adapter that the CMS storefront lists through requires it, so a create without it is
 *   invisible to the very surface this path exists to feed. Nothing else on the wire is
 *   snake_case, and no field outside the settled list is written: the retired tag protocol
 *   (`price`, `starting_bid`, `bid_increment`, `reserve`, `auditors`, `p2pk_xpub`,
 *   `min_bid_curve`, `settlement_grace`, `settlement_policy`, `schema`, `shipping_option`,
 *   `spec`, `t`, `image` tags) is not emitted in any form. There is no dual publish.
 * - **Immutable fields** (`startPrice`, `minIncrement`, `mode`, `windowSec`, `durationSec`,
 *   `sellerWallet`, `v4vSplit`, `mintUrl`) are frozen at first publish. An edit copies them
 *   from the root and only takes the display fields (`title`, `description`, `image`,
 *   `category`, `name`) from the form — so a supersession cannot move the money, the clock
 *   or the escrow mint by construction, and the read's `arena.immutable_field_changed`
 *   refusal is unreachable from this path.
 * - **A `v4vSplit` row's `recipientPubkey` is committed as NIP-61's lock form**
 *   (`"02"` + the seller's 64-hex x-only paste, 66 hex), because the chain's create
 *   gate (`validateV4VSplit`) admits only a compressed pubkey. The conversion happens
 *   once, here at the commit boundary ({@link committedSplitRecipients}); nothing
 *   downstream — the bid's settle template included — converts again.
 * - **`sellerWallet` is the wallet spend key's pubkey**, taken from the wallet seam
 *   (`walletOps.getAuctionBidWalletSigner()`), never the Nostr identity and never a
 *   substitute. When the seam answers `null` this path refuses with
 *   `create.no-seller-wallet` and publishes nothing.
 *
 * ## Honest reporting
 *
 * One ACK per relay, kept as it came. ≥1 accepted → `accepted` (presumed on the wire until
 * the read delivers it back); relays answered and all refused → `rejected`; no ACK at all
 * → **throws**, exactly as `publishArenaBid` does, because a zero-ACK publish is a publish
 * failure whatever the transport resolved with.
 */

import type { LotMediaItem } from '@sdk/commerce/auctions/lotMedia'
import { getEventHash } from 'nostr-tools/pure'
import type { Event } from '@sdk/core/nostr-io'
import type { ArenaV4vSplitRow } from '@sdk/commerce/auctions/auctionPublishValidation'
import type { ArenaCreateRules } from '@sdk/commerce/auctions/auctionPublishValidation'
import { ARENA_AUCTION_CREATE_KIND } from '@sdk/commerce/auctions/constants'
import {
	auctionFormToCreateInput,
	ArenaCreateRefusalError,
	committedSplitRecipients,
	getArenaCreateIssues,
	validateArenaCreateInput,
	type ArenaCreateValidationInput,
	type ArenaCreateValue,
} from '@sdk/commerce/auctions/auctionPublishValidation'
import type { ArenaAuctionMode, AuctionFormData } from '@sdk/commerce/auctions/auctionForm'
import { arenaAuctionCoordinate } from './arenaCreate'
import type { ArenaParamsTerms } from './arenaParams'
import type { ArenaAuctionView } from './arenaRead'
// Type-only: erased at runtime, so this path stays free of any `ui/` code.
import type { ArenaCreateAcceptanceState } from './submission'

// Re-exported so a caller of this path imports the refusal and its names from one place.
export { ArenaCreateRefusalError }
export type { ArenaCreateRefusal, ArenaCreateValidationInput } from '@sdk/commerce/auctions/auctionPublishValidation'

const HEX64 = /^[0-9a-f]{64}$/

// =========================================================================
// The content
// =========================================================================

/** The create content, exactly the settled protocol's fields. */
export interface ArenaCreateWireContent {
	/** The identity, repeated from the `d` tag. The read refuses a mismatch. */
	auction_id: string
	title: string
	description: string
	/** The lot's main photo URL: the gallery's first item. */
	image: string
	/**
	 * Gallery items after `image` (photos, video, live). Display field, so an edit may
	 * change it. Omitted from the wire when empty, so a one-photo lot is unchanged.
	 */
	media?: LotMediaItem[]
	category: string
	/** The seller's display name for the lot. */
	name: string
	startPrice: number
	minIncrement: number
	mode: ArenaAuctionMode
	/** 0 for `fixed`; 60…900 for `antisnipe`. */
	windowSec: number
	durationSec: number
	/** The wallet spend key's pubkey, compressed-hex or x-only hex as the seam reports it. */
	sellerWallet: string
	v4vSplit: ArenaV4vSplitRow[]
	/**
	 * The mint this lot escrows against. The chain's rule: a ROOT create MUST name the
	 * mint the chain trusts (`Params.MintURL`, read from the relay's kind-1448 params) or
	 * it is refused by name — a validator will not escrow a bidder's proofs at a mint it
	 * does not trust. A supersession carries the root's own value and may not change it.
	 */
	mintUrl?: string
	/** The relays the lot's facts are offered to. The chain validates them when present. */
	relays?: string[]
}

/** The fields frozen at first publish: an edit may not move any of them. */
export const ARENA_CREATE_IMMUTABLE_FIELD_LIST = [
	'startPrice',
	'minIncrement',
	'mode',
	'windowSec',
	'durationSec',
	'sellerWallet',
	'v4vSplit',
	'mintUrl',
] as const

/** What an edit supersedes: the root's event id and the root's content. */
export interface ArenaCreateEditRoot {
	/** The root 1440's event id (64 hex). Becomes the `e` tag. */
	eventId: string
	/** The root's create content — the source of every immutable field. */
	content: ArenaCreateWireContent
}

export interface ArenaCreateDraft {
	/** The `d` value. */
	d: string
	/** `1440:<seller>:<d>` — our own convention, since 1440 is not addressable. */
	coordinate: string
	content: ArenaCreateWireContent
	tags: string[][]
	/** The exact JSON the event will carry, so a caller can hash or log what it signs. */
	contentJson: string
}

export interface ArenaCreateBuildOptions {
	/** The seller's Nostr pubkey — the event's signer, and the coordinate's middle part. */
	sellerPubkey: string
	/** The wallet spend key's pubkey (`sellerWallet`), or null when the seam has none. */
	sellerWallet: string | null
	/** Present for a supersession: the root this version claims to replace. */
	editOf?: ArenaCreateEditRoot | null
	/**
	 * The chain's trusted mint (`Params.MintURL` from the relay's kind-1448 params). A
	 * root create must carry it: the chain refuses a lot that does not name its mint, and
	 * without this the app published creates the chain dropped by name.
	 */
	mintUrl?: string | null
	/** The relays the create is offered to. Written to the content so the lot announces them. */
	relays?: readonly string[]
}

const isHex64 = (value: unknown): value is string => typeof value === 'string' && HEX64.test(value)

/**
 * Copy the immutable fields off the root, refusing a root that cannot supply them.
 *
 * `mintUrl` is one of them: a root create must name its mint, and a supersession
 * announces the same mint verbatim — the chain refuses a version that names a
 * different one, and omitting it would lose the escrow terms.
 */
function immutableFieldsOf(
	root: ArenaCreateWireContent,
	editEventId: string,
): Pick<
	ArenaCreateWireContent,
	'startPrice' | 'minIncrement' | 'mode' | 'windowSec' | 'durationSec' | 'sellerWallet' | 'v4vSplit' | 'mintUrl'
> {
	if (!isHex64(editEventId)) {
		throw new ArenaCreateRefusalError(
			'create.bad-auction-id',
			`An edit's \`e\` must be the root event id (64 hex), got ${JSON.stringify(editEventId)}`,
		)
	}
	const missing = ARENA_CREATE_IMMUTABLE_FIELD_LIST.filter((field) => root[field] === undefined || root[field] === null)
	if (missing.length > 0) {
		throw new ArenaCreateRefusalError(
			'create.bad-auction-id',
			`The root create carries no ${missing.join(', ')}, so an edit cannot preserve them.`,
		)
	}
	return {
		startPrice: root.startPrice,
		minIncrement: root.minIncrement,
		mode: root.mode,
		windowSec: root.windowSec,
		durationSec: root.durationSec,
		sellerWallet: root.sellerWallet,
		v4vSplit: root.v4vSplit ?? [],
		mintUrl: root.mintUrl,
	}
}

/**
 * The chain's cap on the relays a create may announce, mirrored from
 * `chain/app.go` `MaxCreateRelays` (spec §3.6). The announcement is only a hint
 * for a client, and the chain refuses a longer list **by name** — "create
 * announces N relays (max 8)" — so the app must never build one: the refusal
 * arrives after the seller has signed, which reads as a mysterious "the chain
 * refused this listing".
 */
export const MAX_ANNOUNCED_RELAYS = 8

/** `ws://`/`wss://` with a host — the chain's `validRelayURL` (`chain/app.go`, spec §3.6). */
function isRelayUrl(raw: string): boolean {
	let parsed: URL
	try {
		parsed = new URL(raw)
	} catch {
		return false
	}
	return (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') && parsed.host !== ''
}

/**
 * The relay list a create announces, made valid for the chain: order-preserving
 * dedupe, `ws://`/`wss://`-with-host only, at most {@link MAX_ANNOUNCED_RELAYS}.
 * This mirrors `checkCreateRelays` (`chain/app.go`), which refuses a duplicate, a
 * non-relay URL and an over-long list.
 *
 * Order is preserved deliberately: `relay-policy.ts` `resolveExplicitRelays`
 * returns `[mainRelay, ...publicRelays]`, so a trim keeps the **instance relay**
 * — where this instance's lot facts actually live — and drops the tail. Fewer
 * than the cap is fine; the announcement is optional.
 */
export function announcedRelays(relays: readonly string[] | undefined): string[] {
	const out: string[] = []
	const seen = new Set<string>()
	for (const raw of relays ?? []) {
		const relay = typeof raw === 'string' ? raw.trim() : ''
		if (relay === '' || seen.has(relay) || !isRelayUrl(relay)) continue
		seen.add(relay)
		out.push(relay)
		if (out.length >= MAX_ANNOUNCED_RELAYS) break
	}
	return out
}

/**
 * Pure: the draft for a create (or, with `editOf`, a supersession). Throws
 * `ArenaCreateRefusalError` — never guesses and never fills a missing field in.
 */
export function buildArenaCreateDraft(form: ArenaCreateValidationInput, options: ArenaCreateBuildOptions): ArenaCreateDraft {
	// The commit boundary, and the **only** place the create's content is produced:
	// each split row's `recipientPubkey` becomes the committed NIP-61 lock form
	// (`"02"` + the seller's 64-hex x-only paste) here, before the rule freezes it.
	// `committedSplitRecipients` is idempotent, so an already-committed value passes
	// through unchanged and a value the rule must refuse is passed through verbatim.
	const value: ArenaCreateValue = validateArenaCreateInput(
		{ ...form, v4vSplit: committedSplitRecipients(form.v4vSplit) },
		{ sellerWallet: options.sellerWallet },
	)
	const d = value.auctionId
	const edit = options.editOf ?? null
	// What the lot announces, already inside the chain's rule. A root announces
	// the set it was handed; a supersession re-announces its root's, normalised
	// (a root published before this cap can carry more than the chain accepts,
	// and an edit must not inherit a list the chain refuses).
	const announcedRelayList = announcedRelays(edit === null ? options.relays : edit.content.relays)

	const content: ArenaCreateWireContent =
		edit === null
			? {
					auction_id: d,
					title: value.title,
					description: value.description,
					image: value.image,
					...(value.media.length > 0 ? { media: value.media } : {}),
					category: value.category,
					name: value.name,
					startPrice: value.startPrice,
					minIncrement: value.minIncrement,
					mode: value.mode,
					windowSec: value.windowSec,
					durationSec: value.durationSec,
					sellerWallet: value.sellerWallet,
					v4vSplit: value.v4vSplit,
					...(options.mintUrl ? { mintUrl: options.mintUrl } : {}),
					...(announcedRelayList.length > 0 ? { relays: announcedRelayList } : {}),
				}
			: {
					// Display is mutable; money, time and cryptography are not.
					auction_id: d,
					title: value.title,
					description: value.description,
					image: value.image,
					...(value.media.length > 0 ? { media: value.media } : {}),
					category: value.category,
					name: value.name,
					...immutableFieldsOf(edit.content, edit.eventId),
					...(announcedRelayList.length > 0 ? { relays: announcedRelayList } : {}),
				}

	const tags: string[][] =
		edit === null
			? [['d', d]]
			: [
					['d', d],
					['e', edit.eventId],
				]

	return {
		d,
		coordinate: arenaAuctionCoordinate(options.sellerPubkey, d),
		content,
		tags,
		contentJson: JSON.stringify(content),
	}
}

/** The form's own entry point: the same draft, from the editor's state. */
export function buildArenaCreateDraftFromForm(formData: AuctionFormData, options: ArenaCreateBuildOptions): ArenaCreateDraft {
	return buildArenaCreateDraft(auctionFormToCreateInput(formData), options)
}

/**
 * The inline messages the editor renders. Never throws, and never consults the wallet
 * seam: `'not-checked-here'` stands in for the seller wallet so the editor can render
 * every *form* message while the publish path is the only place that asks the wallet and
 * refuses `create.no-seller-wallet`.
 *
 * `rules` are the chain's published create rules (kind 1448, from
 * `arenaParamsRead.ts`), so the editor's pre-flight is the chain's own rules and
 * not a second hardcoded copy. Omitting `rules` (or a `null` rule) means the
 * editor simply cannot check that rule — it never substitutes a default.
 */
export function arenaCreateFormIssues(formData: AuctionFormData, rules?: ArenaCreateRules | null) {
	return getArenaCreateIssues(auctionFormToCreateInput(formData), { sellerWallet: 'not-checked-here', rules })
}

/**
 * The chain's published create rules, mapped from a kind-1448 params reading
 * (`arenaParamsRead.ts` terms) to the rule shape the pre-flight consumes. This
 * is a **mapping, not a rule**: every value is carried straight through, and a
 * term the reading did not carry is left `null` so the pre-flight cannot check
 * it. There is no default and no second copy of the chain's numbers here.
 */
export function arenaCreateRulesFromParams(terms: ArenaParamsTerms): ArenaCreateRules {
	return {
		max_title_chars: terms.max_title_chars,
		max_description_chars: terms.max_description_chars,
		max_image_chars: terms.max_image_chars,
		max_category_chars: terms.max_category_chars,
		max_name_chars: terms.max_name_chars,
		image_rule: terms.image_rule,
		start_price_min: terms.start_price_min,
		start_price_max: terms.start_price_max,
		increment_min: terms.increment_min,
		increment_max: terms.increment_max,
	}
}

// =========================================================================
// Signing and publishing
// =========================================================================

/** The event template the signer receives (the `nostr-tools` shape, without the id). */
export interface ArenaCreateTemplate {
	kind: number
	created_at: number
	tags: string[][]
	content: string
}

/** The seller's signer, as the host supplies it. Signs an event template, nothing else. */
export interface ArenaCreateSigner {
	/** The seller's pubkey, hex. The event must come back with this key. */
	pubkey: string
	sign(template: ArenaCreateTemplate): Promise<Event>
}

/** The publish seam: one ACK per targeted relay, as `NostrIo.publish` returns. */
export interface ArenaCreatePublisher {
	publish(event: Event): Promise<{ id: string; acks: { url: string; accepted: boolean; message?: string }[] }>
}

export interface ArenaCreatePublishOptions extends ArenaCreateBuildOptions {
	signer: ArenaCreateSigner
	publisher: ArenaCreatePublisher
	/** The relays the create is offered to — the same set the arena read subscribes to. */
	relays: readonly string[]
	/** Unix seconds. Injected so a test can pin it. */
	now: number
}

export interface ArenaCreatePublishResult {
	eventId: string
	/** The root id: the create's own id before any edit, else the root it supersedes. */
	rootId: string
	d: string
	coordinate: string
	content: ArenaCreateWireContent
	tags: string[][]
	outcome: 'accepted' | 'rejected'
	acceptedBy: string[]
	rejected: { url: string; message: string | null }[]
	totalRelays: number
}

/**
 * Build, sign and publish one 1440 create. Resolves with what the relays said; throws
 * `ArenaCreateRefusalError` for a refusal and a plain `Error` when no relay ACKed, so a
 * caller can never mistake an unpublished create for a listed one.
 */
export async function publishArenaCreate(
	form: ArenaCreateValidationInput,
	options: ArenaCreatePublishOptions,
): Promise<ArenaCreatePublishResult> {
	if (!isHex64(options.sellerPubkey)) {
		throw new Error(`The seller pubkey must be 64 hex, got ${JSON.stringify(options.sellerPubkey)}`)
	}
	if (options.signer.pubkey !== options.sellerPubkey) {
		throw new Error(
			`The signer is ${options.signer.pubkey}, not the seller ${options.sellerPubkey}: a create must be signed by its seller.`,
		)
	}

	const draft = buildArenaCreateDraft(form, options)
	const template: ArenaCreateTemplate = {
		kind: ARENA_AUCTION_CREATE_KIND,
		created_at: options.now,
		tags: draft.tags,
		content: draft.contentJson,
	}

	// The id of the event that WILL be signed, from the template: a signer that returns a
	// different event (wrong key, mutated tags) is caught here, not published.
	let expectedId: string
	try {
		expectedId = getEventHash({ ...template, pubkey: options.signer.pubkey })
	} catch (error) {
		throw new Error(`The create template could not be hashed: ${error instanceof Error ? error.message : String(error)}`)
	}

	const event = await options.signer.sign(template)
	if (event.id !== expectedId || event.kind !== ARENA_AUCTION_CREATE_KIND) {
		throw new Error(
			`the signed create (${event.id}, kind ${event.kind}) is not the create that was validated (${expectedId}, kind ${ARENA_AUCTION_CREATE_KIND})`,
		)
	}

	const outcome = await options.publisher.publish(event)
	if (outcome.id !== event.id) {
		throw new Error(`the publish answered for ${outcome.id}, not for the create ${event.id}`)
	}

	const acceptedBy = outcome.acks.filter((ack) => ack.accepted).map((ack) => ack.url)
	const rejected = outcome.acks.filter((ack) => !ack.accepted).map((ack) => ({ url: ack.url, message: ack.message ?? null }))
	if (acceptedBy.length === 0) {
		const named =
			rejected.length > 0 ? rejected.map((r) => `${r.url}${r.message ? ` (${r.message})` : ''}`).join('; ') : 'no relay answered'
		throw new Error(`No relay accepted the auction create (kind ${ARENA_AUCTION_CREATE_KIND}, id ${event.id}): ${named}`)
	}

	return {
		eventId: event.id,
		rootId: options.editOf?.eventId ?? event.id,
		d: draft.d,
		coordinate: draft.coordinate,
		content: draft.content,
		tags: draft.tags,
		outcome: 'accepted',
		acceptedBy,
		rejected,
		totalRelays: options.relays.length,
	}
}

// =========================================================================
// The create form's acceptance transition
// =========================================================================

/**
 * How often the create form's acceptance panel reopens its lot read while the
 * chain has published neither an acceptance nor a refusal.
 *
 * The same cadence as the bid panel's `ARENA_BID_SETTLE_POLL_MS`: a one-shot
 * read's freshness decays by itself, and "still reading" is a claim about the
 * read, not about the chain — so a page that never re-read could only ever turn
 * its own staleness into a claim about the chain.
 */
export const CREATE_ACCEPTANCE_POLL_MS = 15_000

/**
 * What the app now knows about a just-published create, from the read it has
 * just consumed.
 *
 * The twin of `nextPublishedBidState` (`arenaBidPublish.ts`), for the create's
 * own positive fact: an `arena.createadmit.v1` fact (kind 1449) naming this
 * lot's coordinate is the chain saying it accepted the create, and it outranks
 * every weaker signal — a relay ACK is storage, and the read holding the create
 * says nothing about acceptance.
 *
 * From a still-reading submission (`published`):
 *
 * 1. the chain's **acceptance** → `accepted`, with the height it states;
 * 2. else the chain's **refusal** of *this* create (a kind 1450 naming the
 *    create's event id) → `refused`, with the chain's reason verbatim;
 * 3. else the state is returned **unchanged**: still reading. An absent fact is
 *    never "accepted" and never "refused".
 *
 * A concluded state is returned unchanged: neither the acceptance nor the
 * refusal is re-litigated tick over tick, and an in-flight publish has nothing
 * to conclude from. Returning the same object for a state that did not move is
 * deliberate — the form's render does not depend on it, but a caller that
 * compares identities (as `AuctionBidHost.tsx` does) must not see a new one for
 * an unchanged fact.
 */
export function nextCreateAcceptanceState(input: {
	/** The state the form holds. Anything that is not a still-reading submission is returned unchanged. */
	previous: ArenaCreateAcceptanceState
	/**
	 * The lot this create belongs to, as the read delivered it, or `null` when the
	 * read has not delivered it (yet) — which is not an answer either way.
	 */
	view: ArenaAuctionView | null
	/** The signed create's event id: the id a kind-1450 refusal of it would name. */
	createEventId: string
}): ArenaCreateAcceptanceState {
	const previous = input.previous
	if (previous.phase !== 'published') return previous
	const { view } = input
	if (view === null) return previous

	if (view.createAdmit !== null) {
		return {
			phase: 'accepted',
			eventId: previous.eventId,
			coordinate: previous.coordinate,
			acceptedBy: previous.acceptedBy,
			totalRelays: previous.totalRelays,
			acceptedHeight: view.createAdmit.acceptedHeight,
		}
	}

	// A refusal names a create's **event id**, not a coordinate: one that names
	// another create is not this create's refusal.
	if (view.createRefusal !== null && view.createRefusal.createEventId === input.createEventId) {
		return {
			phase: 'refused',
			eventId: previous.eventId,
			coordinate: previous.coordinate,
			acceptedBy: previous.acceptedBy,
			totalRelays: previous.totalRelays,
			reason: view.createRefusal.reason,
		}
	}

	return previous
}
