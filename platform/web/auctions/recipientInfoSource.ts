/**
 * `recipientInfoSource.ts` — the app's read of a V4V recipient's nutzap info
 * (`kind:10019`), and of the chain's committed mint those refusals compare
 * against.
 *
 * The pure decision lives in `@sdk/commerce/auctions/v4vRecipient`; this file
 * supplies the two inputs it cannot fetch for itself, through the app's own
 * bounded read seam (`createWebRelayReadContext` over `getReadContext()`), the
 * same seam the lot read and the settlement courier use — never a second relay
 * client.
 *
 * ## Which relays
 *
 * A `kind:10019` is ordinary Nostr profile data, not arena traffic, so the read
 * uses the app's query set (`webRelayPolicy('query')`: the instance relay plus
 * the configured public relays), not `webArenaRelays()`'s arena-only set. The
 * chain's terms are arena traffic and do use `webArenaRelays()` — the same read
 * `useArenaCreateRules` and the publish path make.
 *
 * ## Failure is an answer, never a throw
 *
 * `read.fetch` answers with what arrived inside the deadline; a relay that
 * fails mid-stream is health, not an exception. Both functions still catch, so
 * an unconfigured read context (the seam throwing before any socket opens)
 * becomes `null` — a named refusal in the caller, not a crash on the form.
 */
import type { EventStorePort } from '@sdk/core'
import type { Event } from '@sdk/core/nostr-io'
import { NUTZAP_INFO_KIND, type NutzapInfoSource } from '@sdk/commerce/payments/wallet/nutzap'
import { getReadContext } from '@platform/web/readContext'
import { createWebRelayReadContext, webRelayPolicy } from '@platform/web/sdkNostrIo'
import { createWebArenaParamsRead } from '@platform/web/auctions/relay/arenaParamsRead'
import { getArenaParamsHeldVersion, getArenaParamsVersion } from '@sdk/config/app-config'
import { webArenaRelays } from '@platform/web/auctions/relay/arenaRelays'

/**
 * How long a recipient-info read may take. Same order as every other bounded
 * read on this seam; the form shows a pending refusal until it answers.
 */
export const RECIPIENT_INFO_READ_DEADLINE_MS = 8000

/**
 * How many 10019s to ask for. NIP-01 lets a relay answer replaceable events in
 * any order, so asking for `limit: 1` would trust the relay's choice of
 * "newest"; a handful lets {@link newestInfoEvent} pick by `created_at`.
 */
export const RECIPIENT_INFO_READ_LIMIT = 4

/** The `kind:10019` fields the qualification rule reads. */
export interface RecipientInfoEventLike {
	readonly id: string
	readonly created_at: number
	readonly pubkey: string
	readonly tags: string[][]
}

/**
 * The newest event that is actually this author's `kind:10019`, or `null`.
 *
 * Pure and exported for the test that pins "latest" selection: the port must
 * hand the rule one advertisement, and picking the wrong one would qualify a
 * stale lock key.
 */
export function newestInfoEvent(events: readonly Event[], author: string): RecipientInfoEventLike | null {
	const expected = author.trim().toLowerCase()
	let newest: RecipientInfoEventLike | null = null
	for (const event of events) {
		if (event.kind !== NUTZAP_INFO_KIND) continue
		if (typeof event.pubkey !== 'string' || event.pubkey.trim().toLowerCase() !== expected) continue
		if (typeof event.id !== 'string' || event.id === '') continue
		if (typeof event.created_at !== 'number' || !Number.isFinite(event.created_at)) continue
		if (!Array.isArray(event.tags)) continue
		if (newest === null || event.created_at > newest.created_at) {
			newest = { id: event.id, created_at: event.created_at, pubkey: event.pubkey, tags: event.tags }
		}
	}
	return newest
}

export interface WebNutzapInfoSourceOptions {
	/** Override the relay set (tests). Defaults to the app's query relays. */
	relays?: readonly string[]
	/** Override the read deadline (tests). */
	deadlineMs?: number
}

/**
 * The production {@link NutzapInfoSource}: a bounded `authors:[recipient]`
 * query for `kind:10019`, newest first. No network at construction; the read
 * happens on `fetchInfo`.
 */
export function createWebNutzapInfoSource(options: WebNutzapInfoSourceOptions = {}): NutzapInfoSource {
	return {
		async fetchInfo(recipientPubkey: string) {
			const author = recipientPubkey.trim().toLowerCase()
			const read = createWebRelayReadContext(
				getReadContext().store as unknown as EventStorePort<Event>,
				options.relays ?? webRelayPolicy('query'),
				{ deadlineMs: options.deadlineMs ?? RECIPIENT_INFO_READ_DEADLINE_MS },
			)
			const events = await read.fetch([{ kinds: [NUTZAP_INFO_KIND], authors: [author], limit: RECIPIENT_INFO_READ_LIMIT }])
			return newestInfoEvent(events, author)
		},
	}
}

/**
 * The mint the auction commits, as the chain's own terms name it (kind-1448
 * `mint_url`), or `null` when no anchored reading arrived. This is the mint a
 * recipient's 10019 must list: a proof at a mint the recipient never advertised
 * is donated to the mint (NIP-61), so "which mint" must be the chain's answer,
 * not the app's configured default.
 */
export async function readCommittedAuctionMintUrl(): Promise<string | null> {
	try {
		const read = createWebArenaParamsRead({
			relays: webArenaRelays(),
			store: getReadContext().store as unknown as EventStorePort<Event>,
			deadlineMs: RECIPIENT_INFO_READ_DEADLINE_MS,
			expectVersion: getArenaParamsVersion(),
			heldVersion: getArenaParamsHeldVersion(),
		})
		const { params } = await read()
		return params === null ? null : params.terms.mint_url
	} catch {
		return null
	}
}