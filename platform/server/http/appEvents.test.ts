import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finalizeEvent, getPublicKey, type Event } from 'nostr-tools/pure'
import { hexToBytes } from 'nostr-tools/utils'
import { STOREFRONT_PAGE_KIND } from '@sdk/commerce/storefront/storefrontPage'
import { ROUTE_INTENT_KIND, ROUTE_INTENT_VERSION, routeIntentContent } from '@sdk/commerce/storefront/routeIntent'
import { createPageStore } from '../routes/pageStore'
import { loadRouteTable } from '../routes/routeTable'
import { validateRoutesFile } from '../routes/routeFile'
import { buildAppEventsRoutes, isBoundPage } from './appEvents'

/**
 * Who may store a page here (ADR-0058). App, admin and editor keys as before;
 * any other author only for a page a path on this instance already serves.
 * Route intents stay privileged.
 */

const ADMIN_KEY = hexToBytes('1'.repeat(64))
const ADMIN = getPublicKey(ADMIN_KEY)
const SELLER_KEY = hexToBytes('2'.repeat(64))
const SELLER = getPublicKey(SELLER_KEY)
const NOW = 1_800_000_000

const DOCUMENT = JSON.stringify({
	version: 1,
	enabled: true,
	root: { props: { title: 'A shop', theme: 'default' } },
	content: [{ type: 'Text', props: { id: 't1', markdown: 'Hello' } }],
})

const directories: string[] = []
afterEach(() => {
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function harness(bindings: unknown[] = []) {
	const root = mkdtempSync(join(tmpdir(), 'ar-app-events-'))
	directories.push(root)
	const routesPath = join(root, 'routes.json')
	const file = validateRoutesFile({ version: 1, instance: { pubkey: null }, seq: 1, default: null, bindings, prefixes: [] }).file
	writeFileSync(routesPath, JSON.stringify(file))
	const pageStore = createPageStore({ root })
	const routes = buildAppEventsRoutes({
		pageStore,
		routeTable: loadRouteTable(routesPath),
		levelOf: (pubkey) => (pubkey === ADMIN ? 'admin' : null),
		now: () => NOW,
		render: () => ({ html: '<p>ok</p>', meta: { title: 'A shop' } }) as never,
	})
	const post = async (event: Event) => {
		const route = routes['/api/app-events'] as { POST: (request: Request) => Promise<Response> }
		const response = await route.POST(new Request('http://x/api/app-events', { method: 'POST', body: JSON.stringify({ event }) }))
		return { status: response.status, body: (await response.json()) as Record<string, unknown> }
	}
	return { post, pageStore }
}

const page = (key: Uint8Array, d: string, tags: string[][] = []) =>
	finalizeEvent({ kind: STOREFRONT_PAGE_KIND, created_at: NOW, tags: [['d', d], ...tags], content: DOCUMENT }, key) as Event

const pageBinding = (path: string, author: string, d: string) => ({
	kind: 'admin',
	path,
	target: { type: 'page', author, d },
	updatedAt: NOW,
	updatedBy: ADMIN,
})

describe('page ingest access (ADR-0058)', () => {
	test('an admin stores any page, bound or not', async () => {
		const { post } = harness()
		expect((await post(page(ADMIN_KEY, 'storefront-page'))).status).toBe(200)
	})

	test('a seller with no level and no binding is refused, and nothing is stored', async () => {
		const { post, pageStore } = harness()
		const result = await post(page(SELLER_KEY, 'storefront-page'))
		expect(result).toEqual({ status: 403, body: { error: 'no-acl' } })
		expect(pageStore.get(SELLER, 'storefront-page')).toBeNull()
	})

	test('a seller stores the page a path here is bound to', async () => {
		const { post, pageStore } = harness([pageBinding('maker', SELLER, 'storefront-page')])
		const result = await post(page(SELLER_KEY, 'storefront-page'))
		expect(result.status).toBe(200)
		expect(pageStore.get(SELLER, 'storefront-page')?.author).toBe(SELLER)
	})

	test('a binding to one of their pages does not open their other pages', async () => {
		const { post } = harness([pageBinding('maker', SELLER, 'storefront-page')])
		expect((await post(page(SELLER_KEY, 'another-page'))).status).toBe(403)
	})

	test('a binding to somebody else’s page does not let a seller write', async () => {
		const { post } = harness([pageBinding('maker', ADMIN, 'storefront-page')])
		expect((await post(page(SELLER_KEY, 'storefront-page'))).status).toBe(403)
	})

	test('a seller-owned series binding admits pages that declare the series', async () => {
		const series = {
			kind: 'admin',
			path: 'drops',
			target: { type: 'series', series: 'drops', author: SELLER },
			updatedAt: NOW,
			updatedBy: ADMIN,
		}
		const { post } = harness([series])
		expect((await post(page(SELLER_KEY, 'drop-1', [['t', 'drops']]))).status).toBe(200)
		expect((await post(page(SELLER_KEY, 'drop-2'))).status).toBe(403)
	})

	test('route intents stay privileged even for a bound seller', async () => {
		const { post } = harness([pageBinding('maker', SELLER, 'storefront-page')])
		const intent = finalizeEvent(
			{
				kind: ROUTE_INTENT_KIND,
				created_at: NOW,
				tags: [['d', 'mine']],
				content: routeIntentContent({
					version: ROUTE_INTENT_VERSION,
					action: 'set',
					path: 'mine',
					target: { type: 'page', author: SELLER, d: 'storefront-page' },
				}),
			},
			SELLER_KEY,
		) as Event
		expect((await post(intent)).status).toBe(403)
	})

	test('isBoundPage matches only exact coordinates and owned series', () => {
		const bindings = [pageBinding('a', SELLER, 'p') as never]
		expect(isBoundPage(bindings, SELLER, 'p', [])).toBe(true)
		expect(isBoundPage(bindings, SELLER, 'q', [])).toBe(false)
		expect(isBoundPage(bindings, ADMIN, 'p', [])).toBe(false)
	})
})
