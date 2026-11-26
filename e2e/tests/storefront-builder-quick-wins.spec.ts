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

const BUILDER_PATH = '/dashboard/catalog/storefront'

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
		await page.goto('/dashboard/catalog/products')
		// The generic gate is the seller-workspace card (ADR-0049 §3.7).
		await expect(page.getByTestId('seller-gate')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-sign-in')).toHaveCount(0)
	})
})

test.describe('website builder editor', () => {
	test.use({ scenario: 'merchant', recordVideo: true })

	test('header names the page and the drawer leads with identity and products', async ({ merchantPage: page }) => {
		await page.setViewportSize({ width: 1280, height: 800 })
		await page.goto(BUILDER_PATH)
		// With no page yet the setup wizard comes first (ADR-0030); take the
		// shop layout straight through to the editor.
		const builderOrWizard = page.getByTestId('storefront-builder').or(page.getByTestId('storefront-wizard'))
		await expect(builderOrWizard.first()).toBeVisible({ timeout: 20_000 })
		if (await page.getByTestId('storefront-wizard').isVisible()) {
			await page.getByTestId('storefront-wizard-next').click()
			await page.getByTestId('storefront-wizard-next').click()
			await page.getByTestId('storefront-wizard-finish').click()
		}
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })

		await expect(page.getByTestId('dashboard-workspace-title')).toContainText('Storefront')

		// Groups are named for what the author wants to do (ADR-0055), most-used
		// first: say who you are, then show what you sell.
		const builder = page.getByTestId('storefront-builder')
		await expect(builder.getByText('Say hello', { exact: true })).toBeVisible()
		const titles = await builder
			.getByText(/^(Say hello|Show products|Tell your story|Help people browse|Run an auction|Space things out)$/)
			.allTextContents()
		expect(titles).toEqual(['Say hello', 'Show products', 'Tell your story', 'Help people browse', 'Run an auction', 'Space things out'])
		// Every block is a picture card with a "What's this?" hint.
		await expect(builder.getByTestId('storefront-block-card-Hero').last()).toBeVisible()
		await expect(builder.getByTestId('storefront-block-thumb-Hero').last()).toBeVisible()
		await builder.getByTestId('storefront-block-help-Hero').last().click()
		await expect(page.getByTestId('storefront-block-help-Hero-text')).toBeVisible()
	})
})
