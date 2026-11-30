import { describe, expect, test } from 'bun:test'
import { addShellHeadLinks, type ShellHeadDocument } from './shellHead'

type Link = { rel: string; href: string }

function fakeDocument(existing: Link[] = []) {
	const links: Link[] = [...existing]
	const doc: ShellHeadDocument = {
		head: { appendChild: (node) => links.push(node as Link) },
		createElement: () => ({ rel: '', href: '' }),
		querySelector: (selector) => {
			const rel = /rel="([^"]+)"/.exec(selector)?.[1]
			const href = /href="([^"]+)"/.exec(selector)?.[1]
			return links.find((l) => l.rel === rel && (href === undefined || l.href === href)) ?? null
		},
	}
	return { doc, links }
}

describe('addShellHeadLinks', () => {
	test('adds the manifest and the font stylesheet to a bare shell', () => {
		const { doc, links } = fakeDocument()
		addShellHeadLinks(doc)
		expect(links).toEqual([
			{ rel: 'manifest', href: '/manifest.json' },
			{ rel: 'stylesheet', href: '/fonts.css' },
		])
	})

	test('does not add a second /fonts.css when the server already linked it', () => {
		const { doc, links } = fakeDocument([{ rel: 'stylesheet', href: '/fonts.css' }])
		addShellHeadLinks(doc)
		expect(links.filter((l) => l.href === '/fonts.css')).toHaveLength(1)
		expect(links.some((l) => l.rel === 'manifest')).toBe(true)
	})
})

describe('index.html has no inline executable script (enforced CSP: script-src self)', () => {
	test('every <script> either has a src or is a non-executing data block', async () => {
		const html = await Bun.file('platform/web/app/index.html').text()
		const offenders = [...html.matchAll(/<script\b([^>]*)>/gi)]
			.map((m) => m[1])
			.filter((attrs) => !/\bsrc\s*=/.test(attrs) && !/type\s*=\s*"application\/(ld\+)?json"/i.test(attrs))
		expect(offenders).toEqual([])
	})
})
