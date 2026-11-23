import { expect, test } from '../fixtures'

/**
 * The tidied dashboard menu and the builder's Page settings menu (ADR-0041).
 */
test.describe('dashboard menu', () => {
	test.use({ scenario: 'base', recordVideo: true })

	test('folds a section, remembers it, and keeps the current section open', async ({ merchantPage: page }) => {
		await page.setViewportSize({ width: 1366, height: 768 })
		await page.goto('/dashboard/sales/sales')
		const sidebar = page.locator('[data-slot="sidebar-nav"]')
		await expect(sidebar.getByRole('link', { name: /Shipping Options/ })).toBeVisible({ timeout: 20_000 })

		// Fold PRODUCTS: its rows go, and the choice survives a reload.
		const products = page.getByTestId('sidebar-nav-toggle-products')
		await products.click()
		await expect(products).toHaveAttribute('aria-expanded', 'false')
		await expect(sidebar.getByRole('link', { name: /Shipping Options/ })).toHaveCount(0)
		await page.reload()
		await expect(page.getByTestId('sidebar-nav-toggle-products')).toHaveAttribute('aria-expanded', 'false')

		// The section holding the current page cannot fold: PRODUCTS stays folded
		// until a route inside it opens it again.
		await expect(page.getByTestId('sidebar-nav-toggle-sales')).toHaveAttribute('aria-expanded', 'true')
		await page.goto('/dashboard/products/products')
		await expect(page.getByTestId('sidebar-nav-toggle-products')).toHaveAttribute('aria-expanded', 'true')
		// Bids (placed) is a browse concern since ADR-0049 item 5: the seller's
		// lots carry bids received, so the seller panel has no Bids row.
		await expect(sidebar.getByRole('link', { name: /Bids/ })).toHaveCount(0)
	})

	test('merged pages show tabs and keep one menu row lit', async ({ merchantPage: page }) => {
		await page.goto('/dashboard/account/vanity-url')
		const sidebar = page.locator('[data-slot="sidebar-nav"]')
		await expect(page.getByTestId('nav-tab-vanity-url')).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 })
		await page.getByTestId('nav-tab-nostr-address').click()
		await expect(page).toHaveURL(/\/dashboard\/account\/nostr-address/)
		await expect(sidebar.locator('[data-status="active"]')).toHaveText(/Your address/)
		await expect(sidebar.getByRole('link', { name: /Nostr Address/ })).toHaveCount(0)

		await page.goto('/dashboard/account/vanity-url')
		await expect(page.getByTestId('nav-tab-vanity-url')).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 })
		await expect(sidebar.locator('[data-status="active"]')).toHaveText(/Your address/)

		// The payments pair no longer draws a tab row: Receive Payments is the single visible item.
		await page.goto('/dashboard/account/receiving-payments')
		await expect(page.locator('[data-slot="nav-tabs"]')).toHaveCount(0)
	})

	test('About is an Other row and the migration tool is a Products button', async ({ merchantPage: page }) => {
		await page.goto('/dashboard/products/products')
		const sidebar = page.locator('[data-slot="sidebar-nav"]')
		await expect(page.getByTestId('products-migration-tool')).toBeVisible({ timeout: 20_000 })
		await expect(sidebar.getByRole('link', { name: /Migration Tool/ })).toHaveCount(0)
		// About is not a section of its own (there is no INFO heading).
		await expect(page.getByRole('heading', { name: 'INFO' })).toHaveCount(0)

		// About is an ordinary row of the OTHER section now (ADR-0049 §3).
		const about = sidebar.getByRole('link', { name: /About/ })
		await expect(about).toBeVisible()
		await about.click()
		await expect(page).toHaveURL(/\/dashboard\/about/)
		await page.goto('/dashboard/products/products')
		await page.getByTestId('products-migration-tool').click()
		await expect(page).toHaveURL(/\/dashboard\/products\/migration-tool/)
	})

	test('the page builder gathers page options under Page settings', async ({ merchantPage: page }) => {
		await page.setViewportSize({ width: 1280, height: 800 })
		await page.goto('/dashboard/account/profile-page')
		const trigger = page.getByTestId('page-settings-menu')
		const wizard = page.getByTestId('storefront-wizard')
		await expect(trigger.or(wizard)).toBeVisible({ timeout: 20_000 })
		test.skip(await wizard.isVisible(), 'a fresh storefront opens the template wizard first')

		await trigger.click()
		await expect(page.getByTestId('page-chrome-toggle')).toBeVisible()
		await expect(page.getByTestId('storefront-change-template')).toBeVisible()
		await expect(page.getByTestId('page-settings-address')).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(page.getByTestId('storefront-header-toolbar-row').getByTestId('storefront-change-template')).toHaveCount(0)
	})
})
