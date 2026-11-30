/**
 * `sdk/commerce/auctions/arena/arenaRepublish.ts` — re-offer a stored 1440
 * (arena create) to the relays, verbatim.
 *
 * ## What this is
 *
 * A create the chain has not accepted is still just an event on a relay: the
 * seller's own kind-1440, signed by them. Republishing it is the same act as
 * publishing it the first time — sign the **same** `tags` and `content`, offer
 * it to the same relay set — with one difference: a fresh `created_at`. A relay
 * (and a NIP-01 client) treats a newer event as the current one, so a fresh
 * `created_at` is what lets a re-offer supersede the stored copy rather than be
 * dropped as a duplicate; nothing else on the wire moves.
 *
 * ## Why it is a pure sdk module
 *
 * Exactly the split `arenaAuctionCreate.ts` documents: `ui/` may not publish and
 * `sdk/` opens no socket, so the caller injects the `signer` and the `publisher`.
 * This module holds no key and no relay; it takes one stored event and returns
 * what the relays said.
 *
 * ## Honesty about what a republish means
 *
 * `tags` and `content` are copied **byte for byte** — this module never edits,
 * normalises or re-derives the create. It therefore does not promise the chain
 * will accept the re-offer: the chain's own rules decide, and a lot whose
 * coordinate the chain has already rooted is refused by the chain in its own
 * words ("update must reference the auction root"). A caller reports what the
 * relays said, never what it hopes the chain will say.
 *
 * The signer/verify/publish/ACK discipline mirrors `publishArenaCreate` so a
 * republish carries the same guarantees: the id of the event that WILL be signed
 * is computed first and the signed event must match it, the publisher must answer
 * for the id it was handed, and **zero ACKs throws** rather than resolving as if
 * the create had been stored.
 */

import { getEventHash } from 'nostr-tools/pure'
import { ARENA_AUCTION_CREATE_KIND } from '@sdk/commerce/auctions/constants'
import { arenaAuctionCoordinate } from './arenaCreate'
import { announcedRelays } from './arenaAuctionCreate'
import type {
	ArenaCreatePublisher,
	ArenaCreatePublishResult,
	ArenaCreateSigner,
	ArenaCreateTemplate,
	ArenaCreateWireContent,
} from './arenaAuctionCreate'

const HEX64 = /^[0-9a-f]{64}$/

/**
 * A stored kind-1440 create, exactly as a relay returned it. Republishing takes
 * these fields and nothing else; `id` and `pubkey` are carried so the re-offer
 * can be checked against its signer, and `created_at` is read by
 * {@link selectArenaRepublishRoot} — the republish itself stamps `now`.
 */
export interface StoredArenaCreate {
	/** The stored event's id. Not re-signed: the re-offer's own `id` is new. */
	id: string
	/** The event's author — the seller. The signer must be this key. */
	pubkey: string
	/** The stored event's `created_at`; the republish replaces it with `now`. */
	created_at: number
	tags: string[][]
	content: string
}

export interface ArenaRepublishOptions {
	signer: ArenaCreateSigner
	publisher: ArenaCreatePublisher
	/** The relays the create is offered to — the same set the arena read reads. */
	relays: readonly string[]
	/** Unix seconds. Injected so a test can pin it. */
	now: number
}

/** The structural minimum both a stored create and a relay event satisfy. */
export interface ArenaRepublishCandidate {
	tags: readonly string[][]
	created_at: number
}

function tagValue(tags: readonly string[][], name: string): string | null {
	for (const tag of tags) {
		if (tag[0] === name && typeof tag[1] === 'string' && tag[1].length > 0) return tag[1]
	}
	return null
}

/**
 * Pure: which stored create to re-offer.
 *
 * The **root form** is preferred — the version with no `e` tag, i.e. the create
 * that introduced the lot rather than a supersession of it. Re-offering a
 * supersession would claim an update of a root the chain has not read, so the
 * root is the only form whose re-offer makes sense; among equally valid
 * candidates the smallest `created_at` wins (a tie keeps the first seen). When no
 * candidate is a root — every stored create carries an `e` — the smallest
 * `created_at` overall is returned rather than refusing: the caller then hands
 * the chain the oldest thing it has.
 */
export function selectArenaRepublishRoot<T extends ArenaRepublishCandidate>(creates: readonly T[]): T | null {
	if (creates.length === 0) return null
	const roots = creates.filter((create) => tagValue(create.tags, 'e') === null)
	const pool = roots.length > 0 ? roots : creates
	return pool.reduce((oldest, candidate) => (candidate.created_at < oldest.created_at ? candidate : oldest))
}

function parseArenaCreateContent(content: string): ArenaCreateWireContent {
	let parsed: unknown
	try {
		parsed = JSON.parse(content)
	} catch {
		throw new Error('The stored auction create content is not valid JSON, so it cannot be republished.')
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new Error('The stored auction create content is not a JSON object, so it cannot be republished.')
	}
	return parsed as ArenaCreateWireContent
}

/** The stored content with its announced relay list replaced, or dropped when empty. */
function withAnnouncedRelays(content: ArenaCreateWireContent, relays: readonly string[]): ArenaCreateWireContent {
	const next: ArenaCreateWireContent = { ...content }
	if (relays.length > 0) next.relays = [...relays]
	else delete next.relays
	return next
}

/**
 * Re-sign and re-offer one stored create with a fresh `created_at`. `tags` and
 * `content` are copied verbatim; only `created_at`, `id` and `sig` differ from
 * the stored event. Resolves with what each relay said, and throws when no relay
 * ACKed — so a caller can never mistake a re-offer nothing accepted for a create
 * that reached a relay.
 */
export async function republishArenaCreate(source: StoredArenaCreate, options: ArenaRepublishOptions): Promise<ArenaCreatePublishResult> {
	if (!HEX64.test(source.pubkey)) {
		throw new Error(`The stored create's pubkey must be 64 hex, got ${JSON.stringify(source.pubkey)}`)
	}
	if (options.signer.pubkey !== source.pubkey) {
		throw new Error(
			`The signer is ${options.signer.pubkey}, not the create's author ${source.pubkey}: a create must be signed by its seller.`,
		)
	}

	const d = tagValue(source.tags, 'd')
	if (d === null) {
		throw new Error('The stored auction create has no d tag, so it cannot be republished.')
	}
	const stored = parseArenaCreateContent(source.content)
	// A republish exists to get a lot the chain has not accepted accepted, and the
	// chain refuses a create whose announcement breaks its rule (`MaxCreateRelays`,
	// no duplicates, ws/wss only). A stored draft written before the app mirrored
	// that rule can carry such a list, and re-offering it verbatim would be refused
	// every time — so normalise exactly that case. A stored draft already inside
	// the rule is copied byte for byte, unchanged.
	const announced = announcedRelays(stored.relays)
	const storedAnnounced = stored.relays ?? []
	const relaysChanged = announced.length !== storedAnnounced.length || announced.some((relay, index) => relay !== storedAnnounced[index])
	const content = relaysChanged ? withAnnouncedRelays(stored, announced) : stored
	const contentJson = relaysChanged ? JSON.stringify(content) : source.content

	const template: ArenaCreateTemplate = {
		kind: ARENA_AUCTION_CREATE_KIND,
		created_at: options.now,
		tags: source.tags,
		content: contentJson,
	}

	// The id of the event that WILL be signed, from the template: a signer that returns a
	// different event (wrong key, mutated tags) is caught here, not published.
	let expectedId: string
	try {
		expectedId = getEventHash({ ...template, pubkey: source.pubkey })
	} catch (error) {
		throw new Error(`The republish template could not be hashed: ${error instanceof Error ? error.message : String(error)}`)
	}

	const event = await options.signer.sign(template)
	if (event.id !== expectedId || event.kind !== ARENA_AUCTION_CREATE_KIND) {
		throw new Error(
			`the signed republish (${event.id}, kind ${event.kind}) is not the create that was validated (${expectedId}, kind ${ARENA_AUCTION_CREATE_KIND})`,
		)
	}

	const outcome = await options.publisher.publish(event)
	if (outcome.id !== event.id) {
		throw new Error(`the publish answered for ${outcome.id}, not for the republish ${event.id}`)
	}

	const acceptedBy = outcome.acks.filter((ack) => ack.accepted).map((ack) => ack.url)
	const rejected = outcome.acks.filter((ack) => !ack.accepted).map((ack) => ({ url: ack.url, message: ack.message ?? null }))
	if (acceptedBy.length === 0) {
		const named =
			rejected.length > 0 ? rejected.map((r) => `${r.url}${r.message ? ` (${r.message})` : ''}`).join('; ') : 'no relay answered'
		throw new Error(`No relay accepted the auction republish (kind ${ARENA_AUCTION_CREATE_KIND}, id ${event.id}): ${named}`)
	}

	return {
		eventId: event.id,
		// The re-offer is the root form: it supersedes nothing, so its own id is the root.
		rootId: tagValue(source.tags, 'e') ?? event.id,
		d,
		coordinate: arenaAuctionCoordinate(source.pubkey, d),
		content,
		tags: source.tags,
		outcome: 'accepted',
		acceptedBy,
		rejected,
		totalRelays: options.relays.length,
	}
}
