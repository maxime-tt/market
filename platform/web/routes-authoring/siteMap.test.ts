import { describe, expect, test } from 'bun:test'
import { NO_LINKS, type PageLinks } from './pageLinks'
import { composeSiteMap, footerSitePaths, linksOf } from './siteMap'
import type { SitePageRow } from './sitePages'

const row = (key: string, path: string | null, over: Partial<SitePageRow> = {}): SitePageRow =>
	({
		key,
		kind: key.startsWith('built-in:') ? 'built-in' : 'custom',
		name: key,
		path,
		status: path ? 'live' : 'hidden',
		linksKey: null,
		...over,
	}) as SitePageRow

const ROWS = [
	row('home', '/', { linksKey: 'me:home' }),
	row('built-in:products', '/products'),
	row('built-in:auctions', '/auctions'),
	row('built-in:faqs', '/faqs'),
	row('built-in:posts', '/posts'),
	row('page:me:story', '/story', { linksKey: 'me:story' }),
	row('page:me:deep', '/deep', { linksKey: 'me:deep' }),
	row('page:me:lost', '/lost', { linksKey: 'me:lost' }),
	row('page:me:draft', null, { status: 'draft', linksKey: 'me:draft' }),
]
const links = (entries: Record<string, Partial<PageLinks>>) =>
	new Map(Object.entries(entries).map(([key, value]) => [key, { ...NO_LINKS, ...value }]))

describe('composeSiteMap (ADR-0061 §8)', () => {
	const map = composeSiteMap({
		rows: ROWS,
		menuPaths: ['/products', '/auctions', '/story'],
		footerPaths: footerSitePaths(undefined),
		links: links({ 'me:home': { paths: ['/story', '/nowhere'] }, 'me:story': { paths: ['/deep', '/'], showsAuctions: true } }),
	})
	const keysAt = (depth: number) => map.levels[depth]?.map((node) => node.key)

	test('Home is the top; the menu, in order, then the footer, are one click away', () => {
		expect(keysAt(0)).toEqual(['home'])
		expect(keysAt(1)).toEqual(['built-in:products', 'built-in:auctions', 'page:me:story', 'built-in:faqs'])
	})

	test('item pages and links inside pages are the next level', () => {
		expect(keysAt(2)).toEqual(expect.arrayContaining(['group:products', 'group:auctions', 'page:me:deep']))
		expect(map.levels.flat().some((node) => node.key === 'group:posts')).toBe(false)
	})

	test('a page nothing reaches is in the tray; groups never are', () => {
		expect(map.unlinked.map((node) => node.key)).toEqual(['built-in:posts', 'page:me:lost', 'page:me:draft'])
	})

	test('each link is kept once, with its kind', () => {
		const homeToStory = map.edges.filter((edge) => edge.from === 'home' && edge.to === 'page:me:story')
		expect(homeToStory.map((edge) => edge.kind).sort()).toEqual(['content', 'menu'])
		expect(map.edges).toContainEqual({ from: 'built-in:products', to: 'group:products', kind: 'builtIn' })
		expect(map.edges).toContainEqual({ from: 'page:me:story', to: 'group:auctions', kind: 'content' })
		expect(map.edges).toContainEqual({ from: 'home', to: 'built-in:faqs', kind: 'footer' })
	})

	test('the side panel sees links both ways, including upward ones', () => {
		const story = linksOf(map, 'page:me:story')
		expect(story.from.map((edge) => edge.from)).toEqual(['home', 'home'])
		expect(story.to.map((edge) => edge.to)).toEqual(['page:me:deep', 'home', 'group:auctions'])
	})
})

describe('footerSitePaths', () => {
	test('FAQs always; terms only when they live on this site', () => {
		expect(footerSitePaths(undefined)).toEqual(['/faqs'])
		expect(footerSitePaths('https://shop.example/terms', 'https://shop.example')).toEqual(['/faqs', '/terms'])
		expect(footerSitePaths('https://legal.example/terms', 'https://shop.example')).toEqual(['/faqs'])
	})

	test('the footer still links to /faqs', async () => {
		const source = await Bun.file(new URL('../../../ui/layout/footer.tsx', import.meta.url)).text()
		expect(source).toContain('href="/faqs"')
	})
})
