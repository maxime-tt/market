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
 * The page editor made intuitive (ADR-0057): ready-made sections, See it as a
 * buyer, and the getting-started checklist.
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
			{ type: 'Text', props: { id: 't-intro', markdown: 'Intro', align: 'left', width: 'normal' } },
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

test.describe('page editor, intuitive', () => {
	test.use({ scenario: 'merchant', recordVideo: true })
	test.beforeAll(seed)
	test.afterAll(seed)

	test('a ready-made section adds several blocks after the selected one', async ({ merchantPage: page }) => {
		await openBuilder(page)
		const sections = page.getByTestId('storefront-sections')
		await expect(sections).toBeVisible({ timeout: 20_000 })
		for (const id of ['welcome', 'story', 'categories', 'auction', 'about']) {
			await expect(page.getByTestId(`storefront-section-${id}`)).toBeVisible()
		}
		// Select the intro text, then add a section: it lands straight after it.
		await canvas(page).getByText('Intro', { exact: true }).click()
		await page.getByTestId('storefront-section-story').click()
		await expect(page.getByText('Added “Your story and three favourites” to your page')).toBeVisible()
		const story = canvas(page).getByText("Hello, I'm the maker")
		await expect(story).toBeVisible()
		await expect(canvas(page).getByText('A few favourites')).toBeVisible()
		// Order on the canvas: intro, the new text, the new grid, the seeded grid.
		const headings = await canvas(page).locator('h2, h3, p').allTextContents()
		const at = (text: string) => headings.findIndex((h) => h.includes(text))
		expect(at('Intro')).toBeLessThan(at("Hello, I'm the maker"))
		expect(at('A few favourites')).toBeLessThan(at('Spring things'))
		// It is an edit like any other.
		await expect(page.getByTestId('storefront-publish')).toBeEnabled()
		// The shelf folds away.
		await page.getByTestId('storefront-sections-toggle').click()
		await expect(page.getByTestId('storefront-section-story')).toHaveCount(0)
	})

	test('See it as a buyer hides the editor and Escape brings it back', async ({ merchantPage: page }) => {
		await openBuilder(page)
		await expect(canvas(page).getByTestId('storefront-product-grid-empty-editor')).toBeVisible({ timeout: 20_000 })
		await page.getByTestId('storefront-buyer-view').click()
		await expect(page.getByTestId('storefront-buyer-bar')).toContainText("You're seeing your shop the way buyers will.")
		await expect(page.getByTestId('storefront-header-toolbar-row')).toHaveCount(0)
		await expect(page.getByTestId('storefront-sections')).toBeHidden()
		// Editor-only shelves give way to what visitors see.
		await expect(canvas(page).getByTestId('storefront-product-grid-empty-editor')).toHaveCount(0)
		await expect(canvas(page).getByTestId('storefront-product-grid-empty')).toBeVisible()
		// Screen sizes.
		await page.getByTestId('storefront-buyer-viewport-390').click()
		await expect(page.getByTestId('storefront-buyer-viewport-390')).toHaveAttribute('aria-pressed', 'true')
		await page.getByTestId('storefront-buyer-viewport-1280').click()
		await expect(page.getByTestId('storefront-buyer-viewport-1280')).toHaveAttribute('aria-pressed', 'true')
		await page.keyboard.press('Escape')
		await expect(page.getByTestId('storefront-buyer-bar')).toHaveCount(0)
		await expect(page.getByTestId('storefront-header-toolbar-row')).toBeVisible()
		await expect(page.getByTestId('storefront-sections')).toBeVisible()
		await expect(canvas(page).getByTestId('storefront-product-grid-empty-editor')).toBeVisible()
		// And the button does the same.
		await page.getByTestId('storefront-buyer-view').click()
		await page.getByTestId('storefront-buyer-exit').click()
		await expect(page.getByTestId('storefront-header-toolbar-row')).toBeVisible()
	})

	test('the checklist ticks itself off, jumps to a step, and can be hidden', async ({ merchantPage: page }) => {
		await openBuilder(page)
		await page.evaluate(() => {
			for (const key of Object.keys(localStorage)) if (key.startsWith('reckless:storefront-checklist-hidden:')) localStorage.removeItem(key)
		})
		await page.reload()
		const pill = page.getByTestId('storefront-checklist-pill')
		await expect(pill).toBeVisible({ timeout: 20_000 })
		await pill.click()
		await expect(page.getByTestId('storefront-checklist-step-colours')).toHaveAttribute('data-done', 'false')
		await expect(page.getByTestId('storefront-checklist-step-live')).toHaveAttribute('data-done', 'false')
		await expect(page.getByTestId('storefront-checklist-step-banner')).toHaveAttribute('data-done', 'false')
		// Do it: colours opens the page settings at Surprise me.
		await page.getByTestId('storefront-checklist-do-colours').click()
		await expect(page.getByTestId('storefront-checklist')).toHaveCount(0)
		const surprise = visible(page, 'storefront-colour-surprise')
		await expect(surprise).toBeInViewport()
		await surprise.click()
		await pill.click()
		await expect(page.getByTestId('storefront-checklist-step-colours')).toHaveAttribute('data-done', 'true')
		// Do it: banner adds a hero and selects it.
		await page.getByTestId('storefront-checklist-do-banner').click()
		await expect(canvas(page).getByText('Welcome to my shop')).toBeVisible()
		// Hidden stays hidden on this browser.
		await pill.click()
		await page.getByTestId('storefront-checklist-hide').click()
		await expect(pill).toHaveCount(0)
		await page.reload()
		await expect(page.getByTestId('storefront-status')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-checklist-pill')).toHaveCount(0)
		await page.evaluate(() => {
			for (const key of Object.keys(localStorage)) if (key.startsWith('reckless:storefront-checklist-hidden:')) localStorage.removeItem(key)
		})
	})
})
