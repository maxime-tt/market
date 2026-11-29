import { expect, test } from '../fixtures'

/**
 * ADR-0061 §8–9: Pages opens on a map of the site, found from the top menu,
 * the footer and the links inside pages. Every page on it has Edit, and a
 * page nothing links to can be added to the menu from the tray.
 */
test.use({ scenario: 'merchant', viewport: { width: 1400, height: 1000 } })
test.describe('the site map on Pages (ADR-0061)', () => {
	test('Home is at the top, menu pages below it, and Edit opens the editor', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages')
		const map = page.getByTestId('site-map')
		await expect(map).toBeVisible({ timeout: 25_000 })
		await expect(map.locator('[data-node-key="home"]')).toBeVisible()
		await expect(map.locator('[data-node-key="built-in:products"]')).toBeVisible()
		// The footer links to FAQs, so it is on the map, one click from Home.
		await expect(map.locator('[data-node-key="built-in:faqs"]')).toBeVisible()
		await expect(map.locator('path[data-edge-kind="menu"]').first()).toBeAttached()

		await map
			.locator('[data-node-key="built-in:products"]')
			.getByRole('button', { name: /details/ })
			.click()
		const panel = page.getByTestId('site-map-panel')
		await expect(panel).toContainText('Linked from')
		await expect(panel.getByRole('link', { name: 'Featured items' })).toBeVisible()

		await map.locator('[data-node-key="built-in:products"]').getByTestId('site-map-edit').click()
		await expect(page).toHaveURL(/\/admin\/pages\/products$/, { timeout: 20_000 })
	})

	test('a page nothing links to goes in the menu from the tray, and back', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages')
		const tray = page.getByTestId('site-map-unlinked')
		await expect(tray).toBeVisible({ timeout: 25_000 })
		const posts = tray.locator('[data-node-key="built-in:posts"]')
		await expect(posts).toBeVisible()
		await posts.getByTestId('site-map-add-to-menu').click()
		await expect(page.getByTestId('site-map').locator('[data-node-key="built-in:posts"]')).toBeVisible({ timeout: 20_000 })

		// Put it back the way it was, from the list.
		await page.getByTestId('pages-view-list').click()
		const menu = page.locator('[data-row-key="built-in:posts"]').getByTestId('site-page-menu')
		await expect(menu).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 })
		await menu.click()
		await expect(page.locator('[data-row-key="built-in:posts"]').getByTestId('site-page-menu')).toHaveAttribute('aria-checked', 'false', {
			timeout: 20_000,
		})
	})
})
