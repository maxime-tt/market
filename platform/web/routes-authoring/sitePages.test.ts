import { describe, expect, test } from 'bun:test'
import type { Binding } from '@platform/server/routes/routeFile'
import type { TeamPage } from './pageListQuery'
import { NO_LINKS } from './pageLinks'
import { composeSitePages, countSitePages, filterSitePages, type SitePagesInput } from './sitePages'

const ME = 'a'.repeat(64)
const APP = 'b'.repeat(64)
const OTHER = 'c'.repeat(64)

const teamPage = (over: Partial<TeamPage> = {}): TeamPage => ({
	author: ME,
	d: 'about',
	title: 'About',
	enabled: true,
	chrome: 'app' as TeamPage['chrome'],
	updatedAt: 1_800_000_000,
	eventId: 'e'.repeat(64),
	links: NO_LINKS,
	...over,
})

const binding = (over: Partial<Binding> = {}): Binding => ({
	kind: 'admin',
	path: 'about',
	target: { type: 'page', author: ME, d: 'about' },
	updatedAt: 1_800_000_000,
	updatedBy: ME,
	...over,
})

const input = (over: Partial<SitePagesInput> = {}): SitePagesInput => ({
	me: ME,
	appPublicKey: APP,
	menuBuiltIns: undefined,
	showNostrLink: false,
	pages: [],
	bindings: [],
	...over,
})

describe('composeSitePages (ADR-0061)', () => {
	test('an empty site still lists Home and every built-in page', () => {
		const rows = composeSitePages(input())
		expect(rows.map((row) => row.path)).toEqual([
			'/',
			'/products',
			'/auctions',
			'/community',
			'/nostr',
			'/faqs',
			'/posts',
			'/lists',
			'/workshop',
		])
		expect(rows[0]).toMatchObject({ name: 'Home', menu: { state: 'fixed' }, canEdit: true })
	})

	test('built-ins in the menu come first, in menu order', () => {
		const rows = composeSitePages(input({ menuBuiltIns: ['faqs', 'products'], showNostrLink: true }))
		const builtIns = rows.filter((row) => row.kind === 'built-in')
		expect(builtIns.map((row) => row.path)).toEqual([
			'/faqs',
			'/products',
			'/nostr',
			'/auctions',
			'/community',
			'/posts',
			'/lists',
			'/workshop',
		])
		expect(builtIns.filter((row) => row.menu.state === 'on').map((row) => row.path)).toEqual(['/faqs', '/products', '/nostr'])
		expect(builtIns.find((row) => row.path === '/nostr')?.builtIn).toEqual({ kind: 'nostr' })
	})

	test('older home copies collapse into one Home row, newest live copy wins', () => {
		const rows = composeSitePages(
			input({ pages: [teamPage({ d: 'home', author: APP, updatedAt: 1 }), teamPage({ d: 'home', author: OTHER, updatedAt: 5 })] }),
		)
		expect(rows.filter((row) => row.path === '/')).toHaveLength(1)
		expect(rows[0].target?.author).toBe(OTHER)
		expect(rows[0].byLabel).toBe(composeSitePages(input({ pages: [teamPage({ d: 'home', author: OTHER })] }))[0].byLabel)
	})

	test('a team page by someone else is listed, labelled, and opens as your copy', () => {
		const rows = composeSitePages(input({ pages: [teamPage({ author: OTHER, d: 'tset', title: null })] }))
		const row = rows.find((candidate) => candidate.key === `page:${OTHER}:tset`)
		expect(row).toMatchObject({
			name: 'tset',
			status: 'hidden',
			path: null,
			proposedPath: '/tset',
			canEdit: true,
			editHref: `/admin/pages/tset?from=${OTHER}`,
			canToggleShown: true,
			showLabel: 'Show',
		})
		expect(row?.byLabel).not.toBeNull()
	})

	test('the app key is named, not shown as a pubkey', () => {
		const rows = composeSitePages(input({ pages: [teamPage({ author: APP })] }))
		expect(rows.find((row) => row.kind === 'custom' && row.path !== '/')?.byLabel).toBe('app key')
	})

	test('a shown page with a menu label is live and in the menu', () => {
		const rows = composeSitePages(input({ pages: [teamPage()], bindings: [binding({ nav: { label: 'Our story', order: 10 } })] }))
		expect(rows.find((row) => row.key === `page:${ME}:about`)).toMatchObject({
			path: '/about',
			status: 'live',
			menu: { state: 'on' },
			menuLabel: 'Our story',
			canEdit: true,
		})
	})

	test('an unpublished page is a draft with a reason', () => {
		const rows = composeSitePages(input({ pages: [teamPage({ d: 'our-story', enabled: false })] }))
		expect(rows.find((row) => row.key === `page:${ME}:our-story`)).toMatchObject({
			status: 'draft',
			blockedNote: 'Publish it first',
			menu: { state: 'unavailable' },
		})
	})

	test('a custom page bound at a built-in name replaces the built-in row', () => {
		const rows = composeSitePages(
			input({
				pages: [teamPage({ d: 'faqs', title: 'Help' })],
				bindings: [binding({ path: 'faqs', target: { type: 'page', author: ME, d: 'faqs' } })],
			}),
		)
		expect(rows.filter((row) => row.path === '/faqs').map((row) => row.kind)).toEqual(['custom'])
	})

	test('bindings the team read missed still get a row', () => {
		const rows = composeSitePages(
			input({
				bindings: [
					binding({ path: 'elsewhere', target: { type: 'page', author: OTHER, d: 'x' } }),
					binding({ path: 'feed', target: { type: 'series', author: OTHER, d: 'y' } as unknown as Binding['target'] }),
				],
			}),
		)
		expect(rows.find((row) => row.path === '/elsewhere')).toMatchObject({ kind: 'custom', editHref: `/admin/pages/x?from=${OTHER}` })
		expect(rows.find((row) => row.path === '/feed')).toMatchObject({
			kind: 'custom',
			target: null,
			canEdit: false,
			canToggleShown: true,
			showLabel: 'Hide',
			note: 'Made in the old Routes table',
		})
	})

	test('every built-in page has Edit at its own address, and its settings when it has some', () => {
		const rows = composeSitePages(input())
		for (const row of rows.filter((candidate) => candidate.kind === 'built-in')) {
			expect(row.canEdit).toBe(true)
			expect(row.editHref).toBe(row.path === null ? null : `/admin/pages${row.path}`)
			expect(row.canToggleShown).toBe(false)
		}
		expect(rows.find((row) => row.key === 'built-in:products')?.settings).toEqual({
			label: 'Featured items',
			href: '/admin/featured-items',
		})
		expect(rows.find((row) => row.key === 'built-in:workshop')?.settings).toEqual({ label: 'Plugins', href: '/admin/plugins' })
	})

	test('your own unbound page at a built-in name is your version, on the built-in row', () => {
		const draft = composeSitePages(input({ pages: [teamPage({ d: 'faqs', title: 'FAQs', enabled: false })] }))
		expect(draft.some((row) => row.key === `page:${ME}:faqs`)).toBe(false)
		expect(draft.find((row) => row.key === 'built-in:faqs')).toMatchObject({
			note: 'Your version is a draft',
			canToggleShown: false,
			target: { author: ME, d: 'faqs' },
		})
		const ready = composeSitePages(input({ pages: [teamPage({ d: 'faqs', title: 'FAQs' })] }))
		expect(ready.find((row) => row.key === 'built-in:faqs')).toMatchObject({
			note: 'Your version is ready',
			canToggleShown: true,
			showLabel: 'Use my version',
		})
	})

	test("your copy of a teammate's shown page offers to take over the address", () => {
		const rows = composeSitePages(
			input({
				pages: [teamPage({ author: OTHER, d: 'story' }), teamPage({ d: 'story' })],
				bindings: [binding({ path: 'story', target: { type: 'page', author: OTHER, d: 'story' } })],
			}),
		)
		expect(rows.find((row) => row.key === `page:${ME}:story`)).toMatchObject({
			showLabel: 'Use my copy',
			canToggleShown: true,
			blockedNote: null,
		})
		expect(rows.find((row) => row.key === `page:${OTHER}:story`)).toMatchObject({ path: '/story', showLabel: 'Hide' })
	})
})

describe('filterSitePages / countSitePages', () => {
	const rows = composeSitePages(input({ pages: [teamPage()], bindings: [binding({ nav: { label: 'About', order: 1 } })] }))

	test('counts every chip', () => {
		expect(countSitePages(rows)).toEqual({ all: 10, 'built-in': 8, custom: 2, menu: 4 })
	})

	test('filters by chip and by name or address', () => {
		expect(filterSitePages(rows, 'built-in', '').every((row) => row.kind === 'built-in')).toBe(true)
		expect(filterSitePages(rows, 'menu', '').map((row) => row.path)).toEqual(['/products', '/auctions', '/community', '/about'])
		expect(filterSitePages(rows, 'all', 'WORK').map((row) => row.path)).toEqual(['/workshop'])
		expect(filterSitePages(rows, 'custom', 'about').map((row) => row.path)).toEqual(['/about'])
	})
})
