/**
 * The seller's live-stream **presence** series — a second kind-30311 activity at
 * the same auction, authored by the seller (ADR-0063).
 *
 * The auction's own live activity (the CVM series, `auction:<sha12>`) already
 * exists and means "this lot is inside its window". This module adds the
 * seller's series, which means "the seller is streaming this lot right now".
 * The two are separated by author and by `d` namespace, so neither can replace
 * the other: addressability is per `(kind, pubkey, d)`.
 *
 * Why presence is a heartbeat
 * ---------------------------
 * A seller who closes the laptop, loses the network or crashes the tab never
 * publishes "ended". If liveness were a start/stop pair, that lot would stay
 * live forever. So the seller republishes while streaming, and a client trusts
 * "live" only while the newest event is inside the freshness window. That is
 * the only mechanism that survives a seller who disappears.
 *
 * What carries "live"
 * -------------------
 * NIP-53's own `streaming` tag (the URL of the stream). Present = the seller is
 * streaming; absent = they are not. `recording` (also NIP-53) carries the URL of
 * a kept recording after the stream ends. No new tag names are invented.
 *
 * `status` keeps the meaning the CVM series already gives it — the lot's window
 * (`planned | live | ended`) — so the two series can never disagree about
 * whether the auction is open. It does **not** mean "streaming".
 */

import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
	LIVE_ACTIVITY_KIND,
	AUCTION_HASH_HEX_LENGTH,
	type LiveActivityStatus,
} from './nip53'

/**
 * The `d` prefix for the seller's presence series. Distinct from the CVM
 * series' `auction:` prefix on purpose: `platform/web/notifications/monitor.ts`
 * drops its author clause when no CVM pubkey is configured, so a presence event
 * sharing the CVM `d` would be consumed as the lot's activity on such an
 * instance and the chat anchor would resolve to a coordinate no `1311` message
 * uses. A separate prefix makes the layers non-interfering on every instance.
 */
export const LIVE_PRESENCE_DTAG_PREFIX = 'presence'

/** How often a streaming seller republishes presence. */
export const LIVE_PRESENCE_HEARTBEAT_SECONDS = 30

/** How old the newest presence may be before "live" is no longer trusted. */
export const LIVE_PRESENCE_FRESHNESS_SECONDS = 90

/** Allowance for clock skew between publisher and viewer. */
export const LIVE_PRESENCE_CLOCK_TOLERANCE_SECONDS = 30

/** `presence:` + 12 hex = 21 characters, inside the relay's 29-char budget. */
export function buildLivePresenceDTag(auctionCoord: string): string {
	const digest = bytesToHex(sha256(new TextEncoder().encode(auctionCoord))).slice(0, AUCTION_HASH_HEX_LENGTH)
	return `${LIVE_PRESENCE_DTAG_PREFIX}:${digest}`
}

export function buildLivePresenceCoord(sellerPubkey: string, auctionCoord: string): string {
	return `${LIVE_ACTIVITY_KIND}:${sellerPubkey}:${buildLivePresenceDTag(auctionCoord)}`
}

export interface LivePresence {
	coord: string
	activityOwnerPubkey: string
	sellerPubkey: string
	dTag: string
	auctionCoord: string
	title: string
	summary: string
	image: string | undefined
	status: LiveActivityStatus
	starts: number
	ends: number
	relays: string[]
	/** The live stream URL while the seller is publishing; absent otherwise. */
	streaming: string | undefined
	/** The URL of a kept recording after the stream ended. */
	recording: string | undefined
	createdAt: number
}

export interface BuildLivePresenceParams {
	auctionCoord: string
	sellerPubkey: string
	title: string
	summary: string
	image: string | undefined
	status: LiveActivityStatus
	startsAt: number
	maxEndAt: number
	relays: string[]
	streamingUrl: string | null
	recordingUrl: string | null
}

/**
 * The presence event's tags. `streaming` is present only while live; `recording`
 * only when a recording is kept. Both are NIP-53 tags.
 */
export function buildLivePresenceTags(params: BuildLivePresenceParams): string[][] {
	const tags: string[][] = [
		['d', buildLivePresenceDTag(params.auctionCoord)],
		['a', params.auctionCoord],
		['status', params.status],
		['client', 'plebeian.market'],
		['p', params.sellerPubkey, '', 'Host'],
	]

	if (params.title) tags.push(['title', params.title])
	if (params.summary) tags.push(['summary', params.summary])
	if (params.image) tags.push(['image', params.image])
	if (params.startsAt > 0) tags.push(['starts', String(params.startsAt)])
	if (params.maxEndAt > 0) tags.push(['ends', String(params.maxEndAt)])
	if (params.relays.length > 0) tags.push(['relays', ...params.relays])
	if (params.streamingUrl !== null && params.streamingUrl !== '') tags.push(['streaming', params.streamingUrl])
	if (params.recordingUrl !== null && params.recordingUrl !== '') tags.push(['recording', params.recordingUrl])

	return tags
}

export function parseLivePresence(event: any): LivePresence {
	const tag = (name: string): string | undefined => event.tags?.find((t: string[]) => t[0] === name)?.[1]
	const dTag = tag('d') ?? ''
	const auctionCoord = tag('a') ?? ''
	const status = (tag('status') as LiveActivityStatus) ?? 'planned'
	const starts = parseInt(tag('starts') ?? '0', 10) || 0
	const ends = parseInt(tag('ends') ?? '0', 10) || 0
	const relays = event.tags?.find((t: string[]) => t[0] === 'relays')?.slice(1) ?? []

	return {
		coord: `${LIVE_ACTIVITY_KIND}:${event.pubkey}:${dTag}`,
		activityOwnerPubkey: event.pubkey,
		sellerPubkey: event.tags?.find((t: string[]) => t[0] === 'p' && t[3] === 'Host')?.[1] ?? event.pubkey,
		dTag,
		auctionCoord,
		title: tag('title') ?? '',
		summary: tag('summary') ?? '',
		image: tag('image'),
		status,
		starts,
		ends,
		relays,
		streaming: tag('streaming'),
		recording: tag('recording'),
		createdAt: event.created_at ?? 0,
	}
}

/** The seller segment of an auction coordinate (`1440:<seller>:<d>`). */
export function sellerOfAuctionCoord(auctionCoord: string): string | null {
	const parts = auctionCoord.split(':')
	return parts.length >= 3 ? parts[1] : null
}

/**
 * The mandatory author check: a presence event may only speak for an auction
 * whose seller is its author. Without this, anyone could announce a stranger's
 * lot as live.
 */
export function isSellerAuthoredPresence(event: any, auctionCoord: string): boolean {
	const seller = sellerOfAuctionCoord(auctionCoord)
	if (seller === null) return false
	if (event.pubkey !== seller) return false
	const aTag = event.tags?.find((t: string[]) => t[0] === 'a')?.[1]
	return aTag === auctionCoord
}

/** True when the newest presence is inside the freshness window. */
export function isLivePresenceFresh(
	createdAt: number,
	now: number = Math.floor(Date.now() / 1000),
	freshnessSeconds: number = LIVE_PRESENCE_FRESHNESS_SECONDS,
	toleranceSeconds: number = LIVE_PRESENCE_CLOCK_TOLERANCE_SECONDS,
): boolean {
	if (createdAt <= 0) return false
	if (createdAt - toleranceSeconds > now) return false
	return now - createdAt <= freshnessSeconds + toleranceSeconds
}

export type LivePresenceView =
	/** No seller presence at all: this lot has never been streamed. */
	| 'none'
	/** The seller announced a stream; no player. */
	| 'announced'
	/** Streaming and the heartbeat is fresh. */
	| 'live'
	/** Streaming but the heartbeat stopped: the seller dropped. */
	| 'offline'
	/** The auction's window closed, or the seller ended the stream. */
	| 'ended'
	/** Ended with a kept recording. */
	| 'recording'

export interface DeriveLivePresenceViewParams {
	presence: LivePresence | null
	/** The CVM series says the lot's window has ended. */
	windowEnded: boolean
	now?: number
	freshnessSeconds?: number
	toleranceSeconds?: number
}

/**
 * The one predicate the front end needs. Freshness applies **only** to
 * "streaming": an announcement stays valid for the lot's window (so "announced
 * but the seller is offline" is a real, renderable state), while "live" expires
 * when the heartbeat stops.
 */
export function deriveLivePresenceView(params: DeriveLivePresenceViewParams): LivePresenceView {
	const { presence, windowEnded } = params
	if (presence === null) return 'none'
	if (windowEnded || presence.status === 'ended') {
		return presence.recording !== undefined ? 'recording' : 'ended'
	}
	if (presence.streaming !== undefined) {
		const fresh = isLivePresenceFresh(
			presence.createdAt,
			params.now,
			params.freshnessSeconds,
			params.toleranceSeconds,
		)
		return fresh ? 'live' : 'offline'
	}
	// No streaming: a kept recording means the stream ran and ended; without one
	// the seller has only announced it.
	return presence.recording !== undefined ? 'recording' : 'announced'
}
