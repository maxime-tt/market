import {
	CauseFormView,
	CauseListView,
	InfluenceSummaryView,
	InviteLandingView,
	InviteLinksView,
	InviterThanksView,
} from '@ui/invite/invite-views'
import type { WidgetLibrary } from '../libraries'

/** Invite links, causes and influence (ADR-0042). Literal props only. */
const alice = { pubkey: 'a'.repeat(64), displayName: 'Alice', handle: '@alice' }
const bob = { pubkey: 'b'.repeat(64), displayName: 'Bob', handle: '@bob' }
const carol = { pubkey: 'c'.repeat(64), displayName: 'Carol', handle: 'npub1cccc…cccc' }
const noop = () => {}
const landing = { follow: true, onFollowChange: noop, supportCause: true, onSupportCauseChange: noop, onJoin: noop, onBrowse: noop }
const beaches = {
	title: 'Clean Cornish beaches',
	summary: 'Monthly litter picks from Fowey to Polperro.',
	description: 'Bring gloves. We pay for skips in sats.',
	goalSats: 210000,
	supporterCount: 17,
	champions: [
		{ person: bob, count: 6 },
		{ person: carol, count: 3 },
	],
}

export const invite: WidgetLibrary = {
	name: 'invite',
	entries: [
		{ name: 'InviteLanding', render: () => <InviteLandingView {...landing} status="ready" inviter={alice} isSignedIn={false} /> },
		{
			name: 'InviteLandingCause',
			render: () => <InviteLandingView {...landing} status="ready" inviter={alice} cause={beaches} isSignedIn />,
		},
		{ name: 'InviteLandingNotFound', render: () => <InviteLandingView {...landing} status="not-found" isSignedIn={false} /> },
		{
			name: 'InviteLinks',
			render: () => (
				<InviteLinksView
					links={[
						{ label: 'Short link (/21/)', url: 'https://reckless.plebeian.app/21/@alice' },
						{ label: 'Short link (/600bn/)', url: 'https://reckless.plebeian.app/600bn/@alice' },
						{ label: 'Short link (/join/)', url: 'https://reckless.plebeian.app/join/@alice' },
						{ label: 'Works for everyone (npub)', url: 'https://reckless.plebeian.app/21/npub1alice…' },
					]}
					qrUrl="https://reckless.plebeian.app/21/@alice"
				/>
			),
		},
		{
			name: 'InfluenceSummary',
			render: () => (
				<InfluenceSummaryView
					directCount={4}
					secondCount={11}
					levelName="Connector"
					next={{ name: 'Champion', remaining: 6 }}
					recent={[bob, carol]}
				/>
			),
		},
		{ name: 'InviterThanks', render: () => <InviterThanksView inviter={bob} percent={2} state="idle" onAdd={noop} /> },
		{
			name: 'CauseForm',
			render: () => (
				<CauseFormView
					values={{ title: 'Clean Cornish beaches', summary: '', description: '', image: '', goalSats: '210000' }}
					onChange={noop}
					onSubmit={noop}
				/>
			),
		},
		{
			name: 'CauseList',
			render: () => (
				<CauseListView
					causes={[
						{
							d: 'beaches',
							title: beaches.title,
							summary: beaches.summary,
							supporterCount: 17,
							link: 'https://reckless.plebeian.app/21/@alice/c/beaches',
						},
					]}
				/>
			),
		},
	],
}
