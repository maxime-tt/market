/**
 * platform/web/invite/inviteBinding.ts — reads, publishes and hooks for invite
 * links, causes and the web of influence (ADR-0042).
 *
 * The protocol (filters, templates, parsers, graph maths) is in
 * `@sdk/core/invite/invite`. This file only moves events: it reads through the
 * app read port (`getReadContext`), signs through the active signer
 * capability and publishes through the NDK publish binding, exactly as the
 * V4V share binding does. It adds no `@nostr-dev-kit` import.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
	addReferralShare,
	buildCauseSupportTemplate,
	buildCauseTemplate,
	buildJoinedViaTemplate,
	causeCoordinate,
	causeFilter,
	causeSupportFilter,
	causesByAuthorFilter,
	isHexPubkey,
	joinedViaByReferrersFilter,
	joinedViaForCauseFilter,
	joinedViaOfFilter,
	parseCause,
	parseCauseSupport,
	parseJoinedVia,
	rankCauseChampions,
	summarizeInfluence,
	type Cause,
	type CauseInput,
	type EventTemplate,
	type InvitePrefix,
	type JoinedVia,
	type SignedEventLike,
} from '@sdk/core/invite/invite'
import { getReadContext } from '@platform/web/readContext'
import { getAppNdk, publishAppNostrEvent } from '@platform/web/ndkPublishContext'
import { getActiveSignerCapability } from '@platform/web/auth/authStore'
import { fetchV4VConfiguration, publishV4VShares } from '@platform/web/v4v/v4vQuery'

export const INVITE_PAYLOAD_ID = 'plebeian-invite'

export interface InviteTarget {
	prefix: string
	ref: string
	pubkey: string | null
	name: string | null
	cause: { author: string; d: string } | null
}

const inviteKeys = {
	all: ['invite'] as const,
	target: (prefix: string, ref: string, cause?: string) => ['invite', 'target', prefix, ref, cause ?? ''] as const,
	names: (pubkey: string) => ['invite', 'names', pubkey] as const,
	joinedVia: (pubkey: string) => ['invite', 'joined-via', pubkey] as const,
	influence: (pubkey: string) => ['invite', 'influence', pubkey] as const,
	cause: (coordinate: string) => ['invite', 'cause', coordinate] as const,
	causeStats: (coordinate: string) => ['invite', 'cause-stats', coordinate] as const,
	myCauses: (pubkey: string) => ['invite', 'my-causes', pubkey] as const,
}

// ---------------------------------------------------------------------------
// Resolving the link
// ---------------------------------------------------------------------------

/**
 * The inviter the server already resolved and wrote into the page, if this
 * page load came through `/21/…`, `/600bn/…` or `/join/…`. Only trusted when it matches
 * the path the router is showing, so a stale payload never names the wrong
 * person after a client-side navigation.
 */
export function readInjectedInvite(prefix: string, ref: string, doc: Document | undefined = globalThis.document): InviteTarget | null {
	const element = doc?.getElementById(INVITE_PAYLOAD_ID)
	if (!element?.textContent) return null
	try {
		const payload = JSON.parse(element.textContent) as InviteTarget
		if (payload.prefix !== prefix || payload.ref.toLowerCase() !== ref.toLowerCase()) return null
		if (payload.pubkey !== null && !isHexPubkey(payload.pubkey)) return null
		return payload
	} catch {
		return null
	}
}

async function fetchInviteTarget(prefix: string, ref: string, cause?: string): Promise<InviteTarget> {
	const params = new URLSearchParams({ prefix, ref })
	if (cause) params.set('cause', cause)
	const response = await fetch(`/api/invite/resolve?${params}`)
	if (response.status === 404) return { prefix, ref, pubkey: null, name: null, cause: null }
	if (!response.ok) throw new Error(`invite lookup failed (${response.status})`)
	return (await response.json()) as InviteTarget
}

export function useInviteTarget(prefix: string, ref: string, cause?: string) {
	const injected = readInjectedInvite(prefix, ref)
	return useQuery({
		queryKey: inviteKeys.target(prefix, ref, cause),
		queryFn: () => fetchInviteTarget(prefix, ref, cause),
		initialData: injected && (cause ? injected.cause : !injected.cause) ? injected : undefined,
		staleTime: 60_000,
	})
}

/** The short names someone can put in their own invite links. */
export function useInviteNames(pubkey: string | undefined) {
	return useQuery({
		queryKey: inviteKeys.names(pubkey ?? ''),
		queryFn: async () => {
			const response = await fetch(`/api/invite/names?pubkey=${pubkey}`)
			if (!response.ok) return { nip05: null, vanity: null }
			return (await response.json()) as { nip05: string | null; vanity: string | null }
		},
		enabled: !!pubkey,
		staleTime: 60_000,
	})
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function newest<E extends { created_at: number }>(events: readonly E[]): E | null {
	return events.reduce<E | null>((best, event) => (!best || event.created_at > best.created_at ? event : best), null)
}

/** Who invited `pubkey`, if anyone. */
export async function fetchJoinedVia(pubkey: string): Promise<JoinedVia | null> {
	// fetch: single-entity read — one replaceable event per person.
	const events = (await getReadContext().fetch([joinedViaOfFilter(pubkey)])) as SignedEventLike[]
	const records = events.map(parseJoinedVia).filter((record): record is JoinedVia => !!record)
	return records.sort((a, b) => a.createdAt - b.createdAt)[0] ?? null
}

export function useJoinedVia(pubkey: string | undefined) {
	return useQuery({ queryKey: inviteKeys.joinedVia(pubkey ?? ''), queryFn: () => fetchJoinedVia(pubkey!), enabled: !!pubkey })
}

async function fetchJoinedViaByReferrers(referrers: string[]): Promise<JoinedVia[]> {
	if (referrers.length === 0) return []
	// fetch: bounded one-off lookup by `#p` for a dashboard summary, refreshed on demand; not a live feed.
	const events = (await getReadContext().fetch([joinedViaByReferrersFilter(referrers)])) as SignedEventLike[]
	return events.map(parseJoinedVia).filter((record): record is JoinedVia => !!record)
}

/** Two levels of the graph around `pubkey`. */
export function useInfluence(pubkey: string | undefined) {
	return useQuery({
		queryKey: inviteKeys.influence(pubkey ?? ''),
		queryFn: async () => {
			const first = await fetchJoinedViaByReferrers([pubkey!])
			const directJoiners = Array.from(new Set(first.filter((r) => r.referrer === pubkey).map((r) => r.joiner)))
			const second = await fetchJoinedViaByReferrers(directJoiners.slice(0, 200))
			return summarizeInfluence(pubkey!, [...first, ...second])
		},
		enabled: !!pubkey,
		staleTime: 60_000,
	})
}

export async function fetchCause(cause: { author: string; d: string }): Promise<Cause | null> {
	// fetch: single-entity read by coordinate.
	const events = (await getReadContext().fetch([causeFilter(cause)])) as SignedEventLike[]
	const latest = newest(events.filter((event) => parseCause(event)))
	return latest ? parseCause(latest) : null
}

export function useCause(cause: { author: string; d: string } | null | undefined) {
	return useQuery({
		queryKey: inviteKeys.cause(cause ? causeCoordinate(cause) : ''),
		queryFn: () => fetchCause(cause!),
		enabled: !!cause,
		staleTime: 60_000,
	})
}

/** Supporter count and top champions for one cause. */
export function useCauseStats(cause: { author: string; d: string } | null | undefined) {
	const coordinate = cause ? causeCoordinate(cause) : ''
	return useQuery({
		queryKey: inviteKeys.causeStats(coordinate),
		queryFn: async () => {
			// fetch: bounded one-off counts for one cause page; not a live feed.
			const [supportEvents, joinedEvents] = await Promise.all([
				getReadContext().fetch([causeSupportFilter(coordinate)]),
				getReadContext().fetch([joinedViaForCauseFilter(coordinate)]),
			])
			const supporters = new Set(
				(supportEvents as SignedEventLike[])
					.map((event) => parseCauseSupport(event, coordinate))
					.filter((pubkey): pubkey is string => !!pubkey),
			)
			const joined = (joinedEvents as SignedEventLike[]).map(parseJoinedVia).filter((record): record is JoinedVia => !!record)
			return { supporters: Array.from(supporters), champions: rankCauseChampions(joined, 5) }
		},
		enabled: !!cause,
		staleTime: 30_000,
	})
}

export function useMyCauses(pubkey: string | undefined) {
	return useQuery({
		queryKey: inviteKeys.myCauses(pubkey ?? ''),
		queryFn: async () => {
			// fetch: one author's own small set of causes for their dashboard.
			const events = (await getReadContext().fetch([causesByAuthorFilter(pubkey!)])) as SignedEventLike[]
			const byD = new Map<string, Cause>()
			for (const event of events) {
				const cause = parseCause(event)
				if (cause && (byD.get(cause.d)?.createdAt ?? -1) < cause.createdAt) byD.set(cause.d, cause)
			}
			return Array.from(byD.values()).sort((a, b) => b.createdAt - a.createdAt)
		},
		enabled: !!pubkey,
	})
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

async function signAndPublish(template: EventTemplate): Promise<SignedEventLike> {
	const ndk = getAppNdk()
	if (!ndk) throw new Error('Not connected to relays yet')
	const signer = getActiveSignerCapability()
	if (!signer) throw new Error('Please sign in first')
	const event = await signer.signEvent(template)
	await publishAppNostrEvent(ndk, event)
	return event as SignedEventLike
}

/**
 * Follow one person without ever shrinking an existing follow list.
 *
 * A follow list (kind 3) is replaced wholesale on every change, so publishing
 * from a list we failed to load would wipe someone's follows. The rule: append
 * to the newest list we can see; with no list, only create one for an account
 * that has no profile either (a brand-new account); otherwise skip and say so.
 */
export async function followPubkey(me: string, target: string): Promise<'followed' | 'already' | 'skipped'> {
	// fetch: single-entity reads — my own follow list and profile.
	const [lists, profiles] = await Promise.all([
		getReadContext().fetch([{ kinds: [3], authors: [me] }]),
		getReadContext().fetch([{ kinds: [0], authors: [me] }]),
	])
	const current = newest(lists as SignedEventLike[])
	if (!current && profiles.length > 0) return 'skipped'
	const tags = current ? current.tags.map((tag) => [...tag]) : []
	if (tags.some((tag) => tag[0] === 'p' && tag[1] === target)) return 'already'
	tags.push(['p', target])
	await signAndPublish({ kind: 3, content: current?.content ?? '', created_at: Math.floor(Date.now() / 1000), tags })
	return 'followed'
}

export interface AcceptInviteInput {
	me: string
	referrer: string
	prefix: InvitePrefix
	cause: { author: string; d: string } | null
	follow: boolean
	supportCause: boolean
}

export interface AcceptInviteResult {
	recorded: 'recorded' | 'already-invited' | 'self'
	follow: 'followed' | 'already' | 'skipped' | 'not-asked'
	supported: boolean
}

/**
 * Accept an invite. The joined-via record is written once: if this person
 * already named someone, that first record stands (no switching referrers to
 * game rewards).
 */
export async function acceptInvite(input: AcceptInviteInput): Promise<AcceptInviteResult> {
	if (input.me === input.referrer) return { recorded: 'self', follow: 'not-asked', supported: false }
	const existing = await fetchJoinedVia(input.me)
	let recorded: AcceptInviteResult['recorded'] = 'already-invited'
	if (!existing) {
		await signAndPublish(buildJoinedViaTemplate({ referrer: input.referrer, cause: input.cause, prefix: input.prefix }))
		recorded = 'recorded'
	}
	const follow = input.follow ? await followPubkey(input.me, input.referrer) : 'not-asked'
	let supported = false
	if (input.cause && input.supportCause) {
		await signAndPublish(buildCauseSupportTemplate(input.cause))
		supported = true
	}
	return { recorded, follow, supported }
}

export function useAcceptInvite() {
	const queryClient = useQueryClient()
	return useMutation({
		mutationFn: acceptInvite,
		onSuccess: () => queryClient.invalidateQueries({ queryKey: inviteKeys.all }),
	})
}

export function usePublishCause() {
	const queryClient = useQueryClient()
	return useMutation({
		mutationFn: async ({ d, input }: { d: string; input: CauseInput }) => parseCause(await signAndPublish(buildCauseTemplate(d, input))),
		onSuccess: () => queryClient.invalidateQueries({ queryKey: inviteKeys.all }),
	})
}

/**
 * Add the person who invited me to my V4V shares at the default thank-you
 * share. Uses the existing V4V share event unchanged; nothing about payment
 * semantics is new. Returns false when they are already a recipient.
 */
export async function addInviterToV4V(me: string, referrer: string, appPubkey?: string): Promise<boolean> {
	const { shares } = await fetchV4VConfiguration(me)
	const next = addReferralShare(shares, referrer)
	if (!next) return false
	const ok = await publishV4VShares(next, me, appPubkey)
	if (!ok) throw new Error('Could not save your V4V shares')
	return true
}

export function useAddInviterToV4V() {
	const queryClient = useQueryClient()
	return useMutation({
		mutationFn: ({ me, referrer, appPubkey }: { me: string; referrer: string; appPubkey?: string }) =>
			addInviterToV4V(me, referrer, appPubkey),
		onSuccess: () => queryClient.invalidateQueries(),
	})
}
