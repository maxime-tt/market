import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CauseListView, InfluenceSummaryView, InviteLandingView, InviteLinksView, InviterThanksView } from './invite-views'

const alice = { pubkey: 'a'.repeat(64), displayName: 'Alice', handle: '@alice' }
const noop = () => {}
/** Links carry `<wbr>` hints so they wrap after a slash. */
const text = (markup: string) => markup.replaceAll('<wbr/>', '')
const landing = {
	isSignedIn: false,
	follow: true,
	onFollowChange: noop,
	supportCause: true,
	onSupportCauseChange: noop,
	onJoin: noop,
	onBrowse: noop,
}

describe('InviteLandingView', () => {
	test('names the inviter and asks a signed-out visitor to join', () => {
		const markup = renderToStaticMarkup(<InviteLandingView {...landing} status="ready" inviter={alice} />)
		expect(markup).toContain('Alice invited you to Plebeian')
		expect(markup).toContain('Join with Nostr')
		expect(markup).toContain('Nothing else is tracked')
	})

	test('shows the cause and its support option', () => {
		const cause = { title: 'Clean beaches', summary: 'Pick up litter', supporterCount: 3, goalSats: 21000, champions: [] }
		const markup = renderToStaticMarkup(<InviteLandingView {...landing} isSignedIn status="ready" inviter={alice} cause={cause} />)
		expect(markup).toContain('to support a cause')
		expect(markup).toContain('Support “Clean beaches”')
		expect(markup).toContain('Accept invite')
	})

	test('explains an unknown link', () => {
		expect(renderToStaticMarkup(<InviteLandingView {...landing} status="not-found" />)).toContain('invite-not-found')
	})

	test('replaces the form with the done message', () => {
		const markup = renderToStaticMarkup(<InviteLandingView {...landing} status="ready" inviter={alice} doneMessage="You’re in." />)
		expect(markup).toContain('invite-done')
		expect(markup).not.toContain('invite-join')
	})
})

describe('dashboard views', () => {
	test('lists every link', () => {
		const links = [
			{ label: 'Short link (/21/)', url: 'https://x.test/21/@alice' },
			{ label: 'Short link (/600bn/)', url: 'https://x.test/600bn/@alice' },
		]
		const markup = text(renderToStaticMarkup(<InviteLinksView links={links} qrUrl={links[0].url} />))
		expect(markup).toContain('https://x.test/21/@alice')
		expect(markup).toContain('https://x.test/600bn/@alice')
	})

	test('shows the level and the next goal', () => {
		const markup = renderToStaticMarkup(
			<InfluenceSummaryView
				directCount={4}
				secondCount={9}
				levelName="Connector"
				next={{ name: 'Champion', remaining: 6 }}
				recent={[alice]}
			/>,
		)
		expect(markup).toContain('Connector')
		expect(markup).toContain('Champion')
	})

	test('offers the V4V thank-you share', () => {
		const markup = renderToStaticMarkup(<InviterThanksView inviter={alice} percent={2} state="idle" onAdd={noop} />)
		expect(markup).toContain('Alice')
		expect(markup).toContain('2%')
	})

	test('renders causes with their links', () => {
		const markup = text(
			renderToStaticMarkup(
				<CauseListView causes={[{ d: 'beaches', title: 'Clean beaches', summary: '', link: 'https://x.test/21/@alice/c/beaches' }]} />,
			),
		)
		expect(markup).toContain('https://x.test/21/@alice/c/beaches')
	})
})
