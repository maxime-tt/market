/**
 * platform/web/invite/InviteHosts.tsx — the hosts that wire the invite views
 * (ADR-0042) to auth, profiles and the invite binding. Routes only mount these.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { nip19 } from 'nostr-tools'
import { toast } from 'sonner'
import { buildInvitePath, causeIdFromTitle, INVITE_PREFIXES, REFERRAL_REWARD_FRACTION, type InvitePrefix } from '@sdk/core/invite/invite'
import {
	CauseFormView,
	CauseListView,
	InfluenceSummaryView,
	InviteLandingView,
	InviteLinksView,
	InviterThanksView,
	type CauseFormValues,
	type InviteLink,
	type InvitePerson,
} from '@ui/invite/invite-views'
import { authStore } from '@platform/web/auth/authStore'
import { uiActions } from '@platform/web/app/uiStore'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import {
	getNormalizedProfileDisplayName,
	getNormalizedProfilePicture,
	useProfile,
	useProfileNames,
} from '@platform/web/profiles/profileQuery'
import {
	useAcceptInvite,
	useAddInviterToV4V,
	useCause,
	useCauseStats,
	useInfluence,
	useInviteNames,
	useInviteTarget,
	useJoinedVia,
	useMyCauses,
	usePublishCause,
} from './inviteBinding'

const shortNpub = (pubkey: string) => {
	const npub = nip19.npubEncode(pubkey)
	return `${npub.slice(0, 10)}…${npub.slice(-4)}`
}

/** A person as the views need them, from whatever profile data is loaded. */
function usePerson(pubkey: string | null | undefined, name?: string | null): InvitePerson | undefined {
	const { data } = useProfile(pubkey ?? undefined)
	return useMemo(() => {
		if (!pubkey) return undefined
		const profile = data?.profile
		return {
			pubkey,
			displayName: getNormalizedProfileDisplayName(profile) ?? (name ? name : shortNpub(pubkey)),
			handle: name ? `@${name}` : shortNpub(pubkey),
			picture: profile ? getNormalizedProfilePicture(profile) || undefined : undefined,
		}
	}, [pubkey, name, data])
}

function onCopyError(error: unknown) {
	console.error('Copy failed:', error)
	toast.error('Could not copy to the clipboard')
}

// ---------------------------------------------------------------------------
// /21/, /600bn/ and /join/ followed by <who>[/c/<cause>]
// ---------------------------------------------------------------------------

/** Splits the splat (`@alice` or `@alice/c/beaches`) into its parts. */
export function splitInviteSplat(splat: string): { ref: string; cause?: string } | null {
	const parts = splat.split('/').filter(Boolean)
	if (parts.length === 1) return { ref: parts[0] }
	if (parts.length === 3 && parts[1] === 'c') return { ref: parts[0], cause: parts[2] }
	return null
}

export function InviteLandingRoute({ prefix }: { prefix: InvitePrefix }) {
	const params = useParams({ strict: false }) as { _splat?: string }
	const split = splitInviteSplat(params._splat ?? '')
	return <InviteLandingHost prefix={prefix} refSegment={split?.ref ?? ''} causeSegment={split?.cause} invalid={!split} />
}

function InviteLandingHost({
	prefix,
	refSegment,
	causeSegment,
	invalid,
}: {
	prefix: InvitePrefix
	refSegment: string
	causeSegment?: string
	invalid: boolean
}) {
	const navigate = useNavigate()
	const { isAuthenticated, user } = useStore(authStore)
	const me = user?.pubkey

	const target = useInviteTarget(prefix, refSegment, causeSegment)
	const inviter = usePerson(target.data?.pubkey, target.data?.name)
	const cause = useCause(target.data?.cause)
	const stats = useCauseStats(target.data?.cause)
	const championNames = useProfileNames(stats.data?.champions.map((c) => c.pubkey) ?? [])

	const [follow, setFollow] = useState(true)
	const [supportCause, setSupportCause] = useState(true)
	const [doneMessage, setDoneMessage] = useState<string | null>(null)
	const accept = useAcceptInvite()
	const waitingForLogin = useRef(false)

	const run = (signedInAs: string) => {
		const referrer = target.data?.pubkey
		if (!referrer) return
		accept.mutate(
			{ me: signedInAs, referrer, prefix, cause: cause.data ? target.data!.cause : null, follow, supportCause },
			{
				onSuccess: (result) => {
					const who = inviter?.displayName ?? 'your friend'
					if (result.recorded === 'self') setDoneMessage('This is your own invite link. Share it with friends.')
					else if (result.recorded === 'already-invited') setDoneMessage('Welcome back. You had already joined through someone’s invite.')
					else setDoneMessage(`You’re in. ${who} will see you joined through their link.`)
					if (result.follow === 'skipped') toast.message('We couldn’t load your follow list, so we didn’t change it.')
				},
				onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not accept the invite'),
			},
		)
	}

	// Signing in happens in the app's login dialog; carry on once it finishes.
	useEffect(() => {
		if (waitingForLogin.current && isAuthenticated && me) {
			waitingForLogin.current = false
			run(me)
		}
	})

	const onJoin = () => {
		if (isAuthenticated && me) return run(me)
		waitingForLogin.current = true
		uiActions.openDialog('login')
	}

	const status = invalid ? 'not-found' : target.isLoading ? 'loading' : target.data?.pubkey ? 'ready' : 'not-found'
	const causeView = cause.data
		? {
				title: cause.data.title,
				summary: cause.data.summary,
				description: cause.data.description,
				image: cause.data.image || undefined,
				goalSats: cause.data.goalSats,
				supporterCount: stats.data?.supporters.length ?? 0,
				champions: (stats.data?.champions ?? []).map(({ pubkey, count }) => ({
					person: { pubkey, displayName: championNames.get(pubkey) ?? shortNpub(pubkey), handle: shortNpub(pubkey) },
					count,
				})),
			}
		: null

	return (
		<InviteLandingView
			status={status}
			inviter={inviter}
			cause={causeView}
			causeLoading={!!target.data?.cause && cause.isLoading}
			isSignedIn={isAuthenticated}
			follow={follow}
			onFollowChange={setFollow}
			supportCause={supportCause}
			onSupportCauseChange={setSupportCause}
			onJoin={onJoin}
			joining={accept.isPending}
			doneMessage={doneMessage}
			onBrowse={() => navigate({ to: '/' })}
		/>
	)
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

function useInviteLinks(me: string | undefined, cause?: { author: string; d: string }) {
	const names = useInviteNames(me)
	const name = names.data?.nip05 ?? names.data?.vanity ?? null
	const origin = typeof window === 'undefined' ? '' : window.location.origin
	const links: InviteLink[] = []
	if (me) {
		if (name)
			for (const prefix of INVITE_PREFIXES)
				links.push({ label: `Short link (/${prefix}/)`, url: `${origin}${buildInvitePath({ prefix, pubkey: me, name, cause })}` })
		links.push({ label: 'Works for everyone (npub)', url: `${origin}${buildInvitePath({ pubkey: me, cause })}` })
	}
	return { name, links, isLoading: names.isLoading }
}

export function InvitesDashboardHost() {
	useDashboardTitle('Invites')
	const { user } = useStore(authStore)
	const me = user?.pubkey
	const { data: config } = useConfigQuery()
	const { name, links } = useInviteLinks(me)
	const influence = useInfluence(me)
	const joinedVia = useJoinedVia(me)
	const inviter = usePerson(joinedVia.data?.referrer)
	const recentPubkeys = (influence.data?.direct ?? []).slice(-12).map((r) => r.joiner)
	const recentNames = useProfileNames(recentPubkeys)
	const addToV4V = useAddInviterToV4V()
	const [thanks, setThanks] = useState<'idle' | 'added' | 'already'>('idle')

	if (!me) return <p className="p-6 text-text-mid">Sign in to get your invite links.</p>

	const direct = influence.data?.direct.length ?? 0
	const next = influence.data?.next
	return (
		<div className="flex flex-col gap-5 p-4 lg:p-8">
			<InviteLinksView
				links={links}
				qrUrl={links[0]?.url}
				onCopyError={onCopyError}
				nameHint={
					name ? null : (
						<>
							Want a shorter link like <span className="font-mono">/21/@you</span>?{' '}
							<Link to="/dashboard/account/nostr-address" className="underline underline-offset-4">
								Get a Plebeian name
							</Link>
							.
						</>
					)
				}
			/>
			<InfluenceSummaryView
				loading={influence.isLoading}
				directCount={direct}
				secondCount={influence.data?.second.length ?? 0}
				levelName={influence.data?.level.name ?? 'Newcomer'}
				next={next ? { name: next.name, remaining: next.min - direct } : null}
				recent={recentPubkeys.map((pubkey) => ({
					pubkey,
					displayName: recentNames.get(pubkey) ?? shortNpub(pubkey),
					handle: shortNpub(pubkey),
				}))}
			/>
			{inviter && joinedVia.data && (
				<InviterThanksView
					inviter={inviter}
					percent={REFERRAL_REWARD_FRACTION * 100}
					state={addToV4V.isPending ? 'saving' : thanks}
					onAdd={() =>
						addToV4V.mutate(
							{ me, referrer: joinedVia.data!.referrer, appPubkey: config?.appPublicKey },
							{
								onSuccess: (added) => {
									setThanks(added ? 'added' : 'already')
									if (added) toast.success(`${inviter.displayName} now gets ${REFERRAL_REWARD_FRACTION * 100}% of your sales`)
								},
								onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not update V4V shares'),
							},
						)
					}
				/>
			)}
		</div>
	)
}

const EMPTY_CAUSE: CauseFormValues = { title: '', summary: '', description: '', image: '', goalSats: '' }

export function CausesDashboardHost() {
	useDashboardTitle('Causes')
	const { user } = useStore(authStore)
	const me = user?.pubkey
	const { name } = useInviteLinks(me)
	const causes = useMyCauses(me)
	const publish = usePublishCause()
	const [values, setValues] = useState<CauseFormValues>(EMPTY_CAUSE)
	const [error, setError] = useState<string | null>(null)
	const origin = typeof window === 'undefined' ? '' : window.location.origin

	if (!me) return <p className="p-6 text-text-mid">Sign in to start a cause.</p>

	const onSubmit = () => {
		setError(null)
		const goal = values.goalSats.trim() ? Number.parseInt(values.goalSats.replace(/[^0-9]/g, ''), 10) : null
		if (values.image.trim() && !/^https?:\/\//i.test(values.image.trim())) return setError('The image link must start with https://')
		const taken = new Set((causes.data ?? []).map((c) => c.d))
		let d = causeIdFromTitle(values.title)
		for (let n = 2; taken.has(d); n++) d = `${causeIdFromTitle(values.title).slice(0, 44)}-${n}`
		publish.mutate(
			{ d, input: { title: values.title, summary: values.summary, description: values.description, image: values.image, goalSats: goal } },
			{
				onSuccess: () => {
					setValues(EMPTY_CAUSE)
					toast.success('Cause published')
				},
				onError: (e) => setError(e instanceof Error ? e.message : 'Could not publish the cause'),
			},
		)
	}

	return (
		<div className="flex flex-col gap-5 p-4 lg:p-8">
			<CauseFormView values={values} onChange={setValues} onSubmit={onSubmit} submitting={publish.isPending} error={error} />
			<CauseListView
				onCopyError={onCopyError}
				causes={(causes.data ?? []).map((cause) => ({
					d: cause.d,
					title: cause.title,
					summary: cause.summary,
					link: `${origin}${buildInvitePath({ pubkey: me, name, cause })}`,
				}))}
			/>
		</div>
	)
}
