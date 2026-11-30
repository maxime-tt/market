import { expect, test } from '../fixtures'
import { BASE_URL } from '../test-config'

/**
 * ADR-0061: a built-in page's Top menu switch on Pages writes the site's app
 * settings (`menuBuiltIns`, or `showNostrLink` for Nostr), and a visitor's
 * menu follows. Each switch is put back, so the run leaves the menu as found.
 */
test.use({ scenario: 'merchant', viewport: { width: 1400, height: 1000 } })
test.describe('built-in pages in the top menu (ADR-0061)', () => {
	test('the switch adds FAQs to a visitor’s menu and takes it off again', async ({ merchantPage: page, browser }) => {
		await page.goto('/admin/pages')
		await page.getByTestId('pages-view-list').click()
		const faqs = page.locator('[data-row-key="built-in:faqs"]').getByTestId('site-page-menu')
		await expect(faqs).toHaveAttribute('aria-checked', 'false', { timeout: 25_000 })
		await faqs.click()
		await expect(page.locator('[data-row-key="built-in:faqs"]').getByTestId('site-page-menu')).toHaveAttribute('aria-checked', 'true', {
			timeout: 20_000,
		})
		await expect(page.getByTestId('site-menu-preview')).toContainText('FAQs')
		const visitor = await browser.newPage({ viewport: { width: 1400, height: 900 } })
		await visitor.goto(`${BASE_URL}/products`)
		await expect(visitor.locator('header').getByRole('link', { name: 'FAQs' })).toBeVisible({ timeout: 20_000 })
		await visitor.close()
		await page.locator('[data-row-key="built-in:faqs"]').getByTestId('site-page-menu').click()
		await expect(page.locator('[data-row-key="built-in:faqs"]').getByTestId('site-page-menu')).toHaveAttribute('aria-checked', 'false', {
			timeout: 20_000,
		})
		const nostr = page.locator('[data-row-key="built-in:nostr"]').getByTestId('site-page-menu')
		await nostr.click()
		await expect(page.locator('[data-row-key="built-in:nostr"]').getByTestId('site-page-menu')).toHaveAttribute('aria-checked', 'true', {
			timeout: 20_000,
		})
		await page.locator('[data-row-key="built-in:nostr"]').getByTestId('site-page-menu').click()
		await expect(page.locator('[data-row-key="built-in:nostr"]').getByTestId('site-page-menu')).toHaveAttribute('aria-checked', 'false', {
			timeout: 20_000,
		})
	})
})
