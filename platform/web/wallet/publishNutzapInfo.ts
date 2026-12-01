/**
 * platform/web/wallet/publishNutzapInfo.ts — the wallet's `kind:10019` publisher.
 *
 * The owner decision this host encodes: a wallet that publishes a NIP-61 nutzap-info event
 * qualifies as a V4V recipient. The event must advertise the wallet's **Cashu P2PK** key (the
 * key its proofs are locked to), never the Nostr identity key (NIP-61 L40), and it is an
 * addressable event — every publish replaces the last one on every write relay. So the host is
 * publish-if-changed: it reads the owner's latest 10019 over the app's read seam, compares it
 * with the draft the wallet's current facts produce, and publishes only when they differ.
 *
 * Both relay operations go through the SDK relay seam (`sdk/core/nostr-io` via
 * `platform/web/sdkNostrIo.ts`), the same seam the auction publishes and reads use. No NDK, no
 * second client, no socket of its own (the seam wraps the app's shared pool).
 *
 * The host never throws to the wallet: a missing key, an unusable previous event, a failed read
 * or a zero-ACK publish is a named outcome. The wallet start path calls it fire-and-forget, so an
 * unavailable relay must not fail wallet startup.
 */
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import { createWebNostrIo } from '@platform/web/sdkNostrIo'
import { NUTZAP_INFO_KIND, toCashuP2pkPubkey, type NutzapInfoTemplate } from '@sdk/commerce/payments/wallet/nutzap'
import {
	buildWalletNutzapInfoDraft,
	nutzapInfoNeedsPublish,
	type NutzapInfoEventLike,
} from '@sdk/commerce/payments/wallet/nutzapInfo'

/** The read's own budget. The event is small and the read is one per wallet start. */
const NUTZAP_INFO_READ_DEADLINE_MS = 8000

/** What became of one publish-if-changed attempt. */
export type NutzapInfoPublishOutcome =
	| { readonly outcome: 'published'; readonly eventId: string | null }
	| { readonly outcome: 'unchanged'; readonly eventId: string | null }
	| { readonly outcome: 'no-wallet-key'; readonly detail: string }
	| { readonly outcome: 'publish-failed'; readonly detail: string }

/** The relay read the comparison needs: the owner's latest `kind:10019`, or `null`. */
export interface NutzapInfoReadPort {
	readLatest(ownerPubkey: string): Promise<NutzapInfoEventLike | null>
}

/** The publish side. Shaped after the app seam's outcome: zero accepted relays is a failure. */
export interface NutzapInfoPublishPort {
	publish(draft: NutzapInfoTemplate): Promise<{ eventId: string | null; accepted: boolean; detail?: string }>
}

export interface NutzapInfoPorts {
	read: NutzapInfoReadPort
	publish: NutzapInfoPublishPort
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The draft's `pubkey` tag value, or `null` when it has none. */
const draftPubkeyTag = (draft: NutzapInfoTemplate): string | null => {
	const tag = draft.tags.find((value) => value[0] === 'pubkey')
	return typeof tag?.[1] === 'string' && tag[1].trim() ? tag[1].trim() : null
}

/** The owner's latest event from a seam read: newest `created_at`, id as the tie-break. */
const latestOwnedInfo = (events: readonly NutzapInfoEventLike[], ownerPubkey: string): NutzapInfoEventLike | null => {
	let latest: NutzapInfoEventLike | null = null
	for (const event of events) {
		if (typeof event.pubkey !== 'string' || event.pubkey.trim().toLowerCase() !== ownerPubkey) continue
		if (!latest || event.created_at > latest.created_at) latest = event
		else if (latest && event.created_at === latest.created_at && (event.id ?? '') > (latest.id ?? '')) latest = event
	}
	return latest
}

/**
 * The app-seam ports. Each call builds the seam instance (it owns no state; the pool is the
 * app's shared one), so this host holds no client, socket or cache of its own.
 */
export const createWebNutzapInfoPorts = (): NutzapInfoPorts => {
	const owned = (ownerPubkey: string) => ownerPubkey.trim().toLowerCase()
	return {
		read: {
			readLatest: async (ownerPubkey: string) => {
				const owner = owned(ownerPubkey)
				const result = await createWebNostrIo().query(
					{ kinds: [NUTZAP_INFO_KIND], authors: [owner], limit: 5 },
					{ deadlineMs: NUTZAP_INFO_READ_DEADLINE_MS },
				)
				const latest = latestOwnedInfo(result.events, owner)
				// No event and a relay that would not answer is an unknown, not "no event": the
				// predicate would say "publish" and we could republish an unchanged advert.
				if (!latest && result.failures.length > 0) {
					throw new Error(`no relay answered the nutzap-info read: ${result.failures[0]?.message ?? result.failures[0]?.reason ?? 'unknown'}`)
				}
				return latest
			},
		},
		publish: {
			publish: async (draft: NutzapInfoTemplate) => {
				const signed = await signNostrEvent({
					kind: draft.kind,
					created_at: draft.created_at,
					tags: draft.tags,
					content: draft.content,
				})
				const result = await createWebNostrIo().publish(signed)
				const accepted = result.acks.some((ack) => ack.accepted)
				return {
					eventId: signed.id,
					accepted,
					detail: accepted ? undefined : 'no relay accepted the nutzap-info event',
				}
			},
		},
	}
}

/** The wallet's current facts, as the publisher reads them. */
export interface WalletNutzapInfoInput {
	ownerPubkey: string
	/** The wallet's Cashu P2PK pubkey (x-only or compressed `02…`), or null when absent. */
	walletP2pk: string | null
	mints: readonly string[]
	/** The relays the info event advertises (and, through the seam's publish policy, lands on). */
	relays: readonly string[]
	unit?: string
	/** Milliseconds, matching `Date.now`. */
	now?: () => number
}

/**
 * Publish the wallet's `kind:10019` if the owner's last one is stale or absent.
 *
 * - `no-wallet-key` — no owner, or no usable Cashu P2PK key to advertise. Nothing is read or
 *   published.
 * - `unchanged` — the last event already says exactly this; nothing is published.
 * - `published` — the draft was accepted by at least one relay.
 * - `publish-failed` — the read was inconclusive, the draft would advertise the identity key, or
 *   the publish produced no accepted ack. `detail` says which; nothing is thrown.
 */
export const publishWalletNutzapInfo = async (
	input: WalletNutzapInfoInput,
	ports: NutzapInfoPorts = createWebNutzapInfoPorts(),
): Promise<NutzapInfoPublishOutcome> => {
	const owner = typeof input.ownerPubkey === 'string' ? input.ownerPubkey.trim().toLowerCase() : ''
	if (!owner) return { outcome: 'no-wallet-key', detail: 'the wallet has no signed-in owner to attribute the event to' }
	if (!input.walletP2pk) return { outcome: 'no-wallet-key', detail: 'the wallet has no P2PK key to advertise yet' }

	let draft: NutzapInfoTemplate
	try {
		draft = buildWalletNutzapInfoDraft({
			nutzapPubkey: input.walletP2pk,
			mints: input.mints,
			relays: input.relays,
			unit: input.unit,
			createdAt: Math.floor((input.now ?? (() => Date.now()))() / 1000),
		})
	} catch (error) {
		return { outcome: 'no-wallet-key', detail: `the wallet's P2PK key is not a usable Cashu lock key: ${errorMessage(error)}` }
	}

	// Fail closed before any relay I/O: an event whose `pubkey` tag is the identity key would
	// invite senders to lock funds to a key NIP-61 forbids for this purpose.
	const advertised = draftPubkeyTag(draft)
	let advertisedKey: string | null = null
	try {
		advertisedKey = advertised ? toCashuP2pkPubkey(advertised) : null
	} catch {
		advertisedKey = null
	}
	let ownerKey: string
	try {
		ownerKey = toCashuP2pkPubkey(owner)
	} catch {
		return { outcome: 'publish-failed', detail: 'the owner pubkey is not a usable Nostr key' }
	}
	if (!advertisedKey) return { outcome: 'publish-failed', detail: 'the draft carries no usable pubkey tag' }
	if (advertisedKey === ownerKey) {
		return { outcome: 'publish-failed', detail: 'refusing to advertise the Nostr identity key as the nutzap lock key' }
	}

	let last: NutzapInfoEventLike | null
	try {
		last = await ports.read.readLatest(owner)
	} catch (error) {
		return { outcome: 'publish-failed', detail: `reading the previous nutzap-info event failed: ${errorMessage(error)}` }
	}

	if (!nutzapInfoNeedsPublish(last, draft)) {
		return { outcome: 'unchanged', eventId: last?.id ?? null }
	}

	try {
		const result = await ports.publish.publish(draft)
		if (!result.accepted) return { outcome: 'publish-failed', detail: result.detail ?? 'no relay accepted the nutzap-info event' }
		return { outcome: 'published', eventId: result.eventId }
	} catch (error) {
		return { outcome: 'publish-failed', detail: errorMessage(error) }
	}
}