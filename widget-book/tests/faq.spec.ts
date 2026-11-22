import { expect, test } from '@playwright/test'

test('renders the FAQ page with its sections and questions', async ({ page }) => {
	await page.goto('/?library=faq')

	const view = page.getByTestId('widget-FaqView')
	await expect(view.getByRole('heading', { name: 'Frequently asked questions' })).toBeVisible()
	await expect(view.getByRole('heading', { name: 'Buying' })).toBeVisible()
	await expect(view.getByRole('button', { name: 'How do I pay?' })).toBeVisible()
	await expect(view).toContainText('Plebeian Market is a marketplace built on Nostr')
})

test('expands an answer when its question is clicked', async ({ page }) => {
	await page.goto('/?library=faq')

	const view = page.getByTestId('widget-FaqView')
	await view.getByRole('button', { name: 'How do I pay?' }).click()
	await expect(view).toContainText('Nostr Wallet Connect (NWC)')
})

test('uses the instance display name', async ({ page }) => {
	await page.goto('/?library=faq')

	await expect(page.getByTestId('widget-FaqViewNoSupportContact').getByRole('button', { name: 'What is Corner Shop?' })).toBeVisible()
})
