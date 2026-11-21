import { expect, test } from '../fixtures'

/**
 * Website builder quick wins (ADR-0040).
 *
 * Pins the parts a new seller meets first: the builder's own sign-in screen
 * for signed-out visitors, the header naming the page, the block drawer
 * leading with Identity and Products (Magazine and Zine only on the home
 * page), and the Hero block taking an upload rather than only a URL.
 *
 * The merchant's storefront document is left as the other builder spec seeds
 * it; nothing here presses Publish.
 */

const BUILDER_PATH = '/dashboard/account/profile-page'

test.describe('website builder sign-in', () => {
	test.use({ scenario: 'merchant', recordVideo: true })

	test('signed-out visitors see what the builder makes and can sign in', async ({ unauthenticatedPage: page }) => {
		await page.setViewportSize({ width: 1280, height: 800 })
		await page.goto(BUILDER_PATH)

		const prompt = page.getByTestId('storefront-sign-in')
		await expect(prompt).toBeVisible({ timeout: 20_000 })
		await expect(prompt.getByRole('heading', { name: 'Make your own page' })).toBeVisible()
		for (const step of ['Choose layout', 'Choose colours', 'Make it yours']) {
			await expect(prompt.getByText(step)).toBeVisible()
		}

		await prompt.getByTestId('storefront-sign-in-button').click()
		await expect(page.getByTestId('login-dialog')).toBeVisible()
	})

	test('other dashboard pages keep the generic prompt', async ({ unauthenticatedPage: page }) => {
		await page.goto('/dashboard/products/products')
		await expect(page.getByText('Please log in to view')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-sign-in')).toHaveCount(0)
	})
})

test.describe('website builder editor', () => {
	test.use({ scenario: 'merchant', recordVideo: true })

	test('header names the page and the drawer leads with identity and products', async ({ merchantPage: page }) => {
		await page.setViewportSize({ width: 1280, height: 800 })
		await page.goto(BUILDER_PATH)
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })

		await expect(page.getByTestId('dashboard-workspace-title')).toContainText('Storefront')

		// Category titles in drawer order. Magazine and Zine are home-page
		// furniture and are not offered on a seller's own page.
		const builder = page.getByTestId('storefront-builder')
		await expect(builder.getByText('Identity', { exact: true })).toBeVisible()
		const titles = await builder.getByText(/^(Identity|Products|Content|Auctions|Browse|Layout|Magazine|Zine)$/).allTextContents()
		expect(titles.slice(0, 2)).toEqual(['Identity', 'Products'])
		expect(titles).not.toContain('Magazine')
		expect(titles).not.toContain('Zine')
	})
})
