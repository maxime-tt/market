import { expect, test } from '../fixtures'
import type { Page } from '@playwright/test'
import { finalizeEvent } from 'nostr-tools/pure'
import { Relay, useWebSocketImplementation } from 'nostr-tools/relay'
import { hexToBytes } from '@noble/hashes/utils.js'
import WebSocket from 'ws'
import { RELAY_URL } from '../test-config'
import { STOREFRONT_PAGE_D_TAG, STOREFRONT_PAGE_KIND, STOREFRONT_PAGE_VERSION } from '../../sdk/commerce/storefront/storefrontPage'

useWebSocketImplementation(WebSocket)

/**
 * The page editor's playful touches (ADR-0056): empty shelves in the editor,
 * Surprise me for colours, and sliders with a live mini-preview. The go-live
 * celebration and its share note are pinned in storefront-page-builder.spec.ts,
 * where the shop actually goes live.
 *
 * Nothing here presses the publish button. The merchant's page is seeded
 * hidden, so other specs see the profile view.
 */

const MERCHANT_SK = '5c81bffa8303bbd7726d6a5a1170f3ee46de2addabefd6a735845166af01f5c0'
const BUILDER_PATH = '/dashboard/catalog/storefront'

function seededPage() {
	return {
		version: STOREFRONT_PAGE_VERSION,
		enabled: false,
		root: { props: { title: '', theme: 'default' } },
		content: [
			{
				type: 'ProductGrid',
				props: {
					id: 'g-empty',
					title: 'Spring things',
					// A collection with nothing in it: empty whatever the
					// merchant scenario has listed.
					source: 'collection',
					collectionDTag: 'e2e-nothing-here',
					limit: 12,
					columns: 3,
					emptyMessage: 'Nothing listed here yet.',
				},
			},
		],
	}
}

async function seed() {
	const relay = await Relay.connect(RELAY_URL)
	try {
		await relay.publish(
			finalizeEvent(
				{
					kind: STOREFRONT_PAGE_KIND,
					created_at: Math.floor(Date.now() / 1000),
					tags: [['d', STOREFRONT_PAGE_D_TAG]],
					content: JSON.stringify(seededPage()),
				},
				hexToBytes(MERCHANT_SK),
			),
		)
	} finally {
		relay.close()
	}
}

/** Puck renders the root fields twice (one copy hidden); act on the visible one. */
function visible(page: Page, testId: string) {
	return page.getByTestId(testId).filter({ visible: true }).first()
}

function canvas(page: Page) {
	return page.getByTestId('storefront-builder').frameLocator('iframe').first()
}

async function openBuilder(page: Page) {
	await page.setViewportSize({ width: 1440, height: 900 })
	await page.goto(BUILDER_PATH)
	await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
	await expect(page.getByTestId('storefront-status')).toBeVisible({ timeout: 20_000 })
}

test.describe('page editor playful touches', () => {
	test.use({ scenario: 'merchant', recordVideo: true })
	test.beforeAll(seed)
	test.afterAll(seed)

	test('an empty product grid shows sketched shelves in the editor only', async ({ merchantPage: page }) => {
		await openBuilder(page)
		const empty = canvas(page).getByTestId('storefront-product-grid-empty-editor')
		await expect(empty).toBeVisible({ timeout: 20_000 })
		await expect(empty).toContainText('This collection is ready for products')
		await expect(empty).toContainText('Add a product to this collection')
		// Visitors never see the editor's shelves.
		await expect(canvas(page).getByTestId('storefront-product-grid-empty')).toHaveCount(0)
	})

	test('Surprise me picks a different colourway and says which', async ({ merchantPage: page }) => {
		await openBuilder(page)
		const surprise = visible(page, 'storefront-colour-surprise')
		await expect(surprise).toBeVisible({ timeout: 20_000 })
		const selected = visible(page, 'storefront-colour-selected')
		const before = await selected.textContent()
		await surprise.click()
		await expect(page.getByText(/^Trying .+\. Not feeling it\? Press again\.$/)).toBeVisible()
		await expect(selected).not.toHaveText(before ?? '')
		// The change is an edit: the page now has changes to save.
		await expect(page.getByTestId('storefront-publish')).toBeEnabled()
		const after = await selected.textContent()
		await surprise.click()
		await expect(selected).not.toHaveText(after ?? '')
	})

	test('each tune slider shows a live mini-preview beside its word', async ({ merchantPage: page }) => {
		await openBuilder(page)
		for (const key of ['radiusPx', 'shadow', 'glass', 'spacing', 'texture', 'handmade']) {
			await expect(visible(page, `storefront-tune-mini-${key}`)).toBeVisible({ timeout: 20_000 })
			await expect(visible(page, `storefront-tune-word-${key}`)).toBeVisible()
		}
		const square = visible(page, 'storefront-tune-mini-handmade').locator('span')
		await visible(page, 'storefront-tune-handmade').fill('0')
		await expect(visible(page, 'storefront-tune-word-handmade')).toHaveText('Precise')
		await expect(square).toHaveAttribute('style', /rotate\(0(\.0)?deg\)/)
		await visible(page, 'storefront-tune-handmade').fill('1')
		await expect(visible(page, 'storefront-tune-word-handmade')).toHaveText('Wonky')
		await expect(square).toHaveAttribute('style', /rotate\(-12(\.0)?deg\)/)
	})
})
