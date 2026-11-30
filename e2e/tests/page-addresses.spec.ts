import { expect, test } from '../fixtures'
import type { APIRequestContext } from '@playwright/test'
import { finalizeEvent, type EventTemplate } from 'nostr-tools/pure'
import { Relay, useWebSocketImplementation } from 'nostr-tools/relay'
import { hexToBytes } from '@noble/hashes/utils.js'
import WebSocket from 'ws'
import { BASE_URL, RELAY_URL } from '../test-config'
import { devUser1 } from '../../scripts/fixtures'
import { STOREFRONT_PAGE_KIND, STOREFRONT_PAGE_VERSION } from '../../sdk/commerce/storefront/storefrontPage'
import { ROUTE_INTENT_KIND, ROUTE_INTENT_VERSION } from '../../sdk/commerce/storefront/routeIntent'

useWebSocketImplementation(WebSocket)

/**
 * ADR-0046: an admin puts a page on the site from Pages, with two switches,
 * and never opens the Routes table. ADR-0061: Pages is one list of every
 * page, and the Routes table is retired.
 *
 * The page is seeded as the logged-in admin (devUser1), on the relay (the
 * Pages list reads it there) and through the ingest (the server serves from
 * its own store). The switches then write ordinary route intents from the
 * browser, and a cold load of the path proves the address is live.
 */

const PATH = 'address-e2e'
const MARKER = 'PAGE-ADDRESS-MARKER'
const TITLE = 'Address demo'

async function publishAsAdmin(request: APIRequestContext, template: EventTemplate, relay = true) {
	const event = finalizeEvent(template, hexToBytes(devUser1.sk))
	if (relay) {
		const connection = await Relay.connect(RELAY_URL)
		try {
			await connection.publish(event)
		} finally {
			connection.close()
		}
	}
	return request.post(`${BASE_URL}/api/app-events`, { data: { event } })
}

test.use({ scenario: 'merchant', recordVideo: true })

test.describe('page addresses on Pages (ADR-0046)', () => {
	test('Show at and Top menu put a page on the site without Routes', async ({ merchantPage, request, browser }) => {
		const now = Math.floor(Date.now() / 1000)
		// A rerun starts from "not shown": drop any binding a previous run left.
		await publishAsAdmin(
			request,
			{
				kind: ROUTE_INTENT_KIND,
				created_at: now - 2,
				tags: [['d', PATH]],
				content: JSON.stringify({ version: ROUTE_INTENT_VERSION, action: 'remove', path: PATH, target: null }),
			},
			false,
		)
		const stored = await publishAsAdmin(request, {
			kind: STOREFRONT_PAGE_KIND,
			created_at: now - 1,
			tags: [
				['d', PATH],
				['title', TITLE],
			],
			content: JSON.stringify({
				version: STOREFRONT_PAGE_VERSION,
				enabled: true,
				chrome: 'app',
				root: { props: { title: TITLE } },
				content: [{ type: 'Text', props: { id: 'text-1', markdown: `${MARKER} is live.`, align: 'left', width: 'normal' } }],
			}),
		})
		expect(stored.status()).toBe(200)

		const page = merchantPage
		await page.goto('/admin/pages')
		await expect(page.getByRole('heading', { name: 'Pages' }).first()).toBeVisible({ timeout: 20_000 })

		// Routes has left the menu; Pages is the place.
		const sidebar = page.locator('nav, aside').filter({ hasText: 'Site homepage' }).first()
		await expect(sidebar.getByRole('link', { name: /^🧭?\s*Routes$/ })).toHaveCount(0)

		// ADR-0061: one list of every page. Built-in pages are rows too. The
		// site map is the default view; the list is one click away.
		await expect(page.getByTestId('site-map')).toBeVisible({ timeout: 25_000 })
		await page.getByTestId('pages-view-list').click()
		const list = page.getByTestId('site-pages')
		await expect(list).toBeVisible({ timeout: 25_000 })
		await expect(list.locator('[data-row-key="built-in:products"]')).toBeVisible()

		const row = page.getByTestId('site-page-row').filter({ hasText: TITLE })
		await expect(row).toBeVisible({ timeout: 25_000 })
		const show = row.getByTestId('site-page-show')
		const menu = row.getByTestId('site-page-menu')
		await expect(show).toHaveText('Show', { timeout: 15_000 })
		await expect(menu).toBeDisabled()

		await show.click()
		await expect(show).toHaveText('Hide', { timeout: 20_000 })

		await menu.click()
		await expect(menu).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 })
		await expect(row.getByTestId('site-page-menu-label')).toHaveValue(TITLE)
		await expect(page.getByTestId('site-menu-preview')).toContainText(TITLE)
		await page.waitForTimeout(1000)
		await row.scrollIntoViewIfNeeded()
		await page.screenshot({ path: test.info().outputPath('pages-switches-on.png') })

		// A visitor's cold load of the path now renders the page.
		const visitor = await browser.newPage()
		await visitor.goto(`${BASE_URL}/${PATH}`, { waitUntil: 'domcontentloaded' })
		await expect(visitor.getByText(MARKER)).toBeVisible({ timeout: 25_000 })
		// At this width the top menu lives behind the ☰ button.
		await visitor.getByTestId('mobile-menu-button').click()
		await expect(visitor.getByRole('link', { name: TITLE }).first()).toBeVisible({ timeout: 15_000 })
		await visitor.screenshot({ path: test.info().outputPath('visitor-view.png') })
		await visitor.close()

		// And the button takes it back off again.
		await show.click()
		await expect(show).toHaveText('Show', { timeout: 20_000 })
		await expect(menu).toBeDisabled()

		// The old Routes table is retired: its address lands on Pages.
		await page.goto('/admin/routes')
		await expect(page).toHaveURL(/\/admin\/pages$/, { timeout: 15_000 })
	})
})
