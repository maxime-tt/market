import { test, expect } from '../fixtures'

/**
 * `/faqs` — the page the footer's FAQ link points at. It used to fall through
 * to the unmatched-path 404; it is now a compiled-in page (`COMPILED_IN_NAMES`)
 * served with the SPA shell. Video is on so the run is the gate evidence.
 */
test.use({ scenario: 'base', video: 'on' })

test.describe('FAQ page', () => {
	test('the server answers /faqs with the app, not a 404', async ({ request }) => {
		const response = await request.get('/faqs')
		expect(response.status()).toBe(200)
	})

	test('the footer FAQ link opens the FAQ and an answer expands', async ({ page }) => {
		await page.goto('/')

		const footer = page.locator('footer[data-slot="footer"]')
		await expect(footer).toContainText('Powered by Plebeian.')
		await footer.getByRole('link', { name: 'FAQ' }).click()

		await expect(page).toHaveURL(/\/faqs$/)
		const faq = page.getByTestId('faq-page')
		await expect(faq.getByRole('heading', { name: 'Frequently asked questions' })).toBeVisible()
		await expect(page.getByTestId('route-not-found')).toHaveCount(0)
		await expect(faq).toContainText('New to Plebeian.Market?')

		await faq.getByRole('button', { name: 'How do I pay?' }).click()
		await expect(faq).toContainText('Lightning')
		await expect(faq).toContainText('Cashu')
	})
})
