import { expect, test } from '../fixtures'

/**
 * ADR-0062: a built-in page is a layout of blocks. `/faqs` renders its default
 * layout (one FAQ list block), and Edit on it opens that layout in the editor,
 * not the template wizard.
 */
test.use({ scenario: 'merchant', viewport: { width: 1400, height: 1000 } })

test.describe('built-in pages as layouts (ADR-0062)', () => {
	test('/faqs renders its default layout and looks as before', async ({ merchantPage: page }) => {
		await page.goto('/faqs')
		const layout = page.getByTestId('built-in-layout-faqs')
		await expect(layout).toBeVisible({ timeout: 20_000 })
		const faq = layout.getByTestId('faq-page')
		await expect(faq.getByRole('heading', { name: 'Frequently asked questions' })).toBeVisible()
		await faq.getByRole('button', { name: 'How do I pay?' }).click()
		await expect(faq).toContainText('Lightning')
	})

	test('Edit on FAQs opens its real layout, not the template wizard', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages/faqs')
		await expect(page.getByTestId('built-in-layout-notice')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-wizard')).toHaveCount(0)
		const canvas = page.getByTestId('storefront-builder').frameLocator('iframe').first()
		await expect(canvas.getByRole('heading', { name: 'Frequently asked questions' })).toBeVisible({ timeout: 20_000 })
	})

	test('/products renders its default layout', async ({ merchantPage: page }) => {
		await page.goto('/products')
		const layout = page.getByTestId('built-in-layout-products')
		await expect(layout).toBeVisible({ timeout: 20_000 })
		await expect(layout.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 20_000 })
	})

	test('Edit on Products opens its real layout, not the template wizard', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages/products')
		await expect(page.getByTestId('built-in-layout-notice')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-wizard')).toHaveCount(0)
	})

	test('/auctions renders its default layout', async ({ merchantPage: page }) => {
		await page.goto('/auctions')
		await expect(page.getByTestId('built-in-layout-auctions')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('heading', { name: 'Auctions', level: 1 })).toBeVisible({ timeout: 20_000 })
	})

	test('Edit on Auctions opens its real layout, not the template wizard', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages/auctions')
		await expect(page.getByTestId('built-in-layout-notice')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-wizard')).toHaveCount(0)
	})

	test('/community renders its default layout', async ({ merchantPage: page }) => {
		await page.goto('/community')
		await expect(page.getByTestId('built-in-layout-community')).toBeVisible({ timeout: 20_000 })
	})

	test('Edit on Community opens its real layout, not the template wizard', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages/community')
		await expect(page.getByTestId('built-in-layout-notice')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-wizard')).toHaveCount(0)
	})

	test('/posts renders its default layout', async ({ merchantPage: page }) => {
		await page.goto('/posts')
		await expect(page.getByTestId('built-in-layout-posts')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('heading', { name: 'Nostr Posts', level: 1 })).toBeVisible({ timeout: 20_000 })
	})

	test('Edit on Posts opens its real layout, not the template wizard', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages/posts')
		await expect(page.getByTestId('built-in-layout-notice')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-wizard')).toHaveCount(0)
	})

	test('/lists renders its default layout', async ({ merchantPage: page }) => {
		await page.goto('/lists')
		await expect(page.getByTestId('built-in-layout-lists')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('heading', { name: 'Lists', level: 1 })).toBeVisible({ timeout: 20_000 })
	})

	test('Edit on Lists opens its real layout, not the template wizard', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages/lists')
		await expect(page.getByTestId('built-in-layout-notice')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-wizard')).toHaveCount(0)
	})

	test('/workshop renders its default layout', async ({ merchantPage: page }) => {
		await page.goto('/workshop')
		await expect(page.getByTestId('built-in-layout-workshop')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('heading', { name: 'Workshop', level: 1 })).toBeVisible({ timeout: 20_000 })
	})

	test('Edit on Workshop opens its real layout, not the template wizard', async ({ merchantPage: page }) => {
		await page.goto('/admin/pages/workshop')
		await expect(page.getByTestId('built-in-layout-notice')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByTestId('storefront-wizard')).toHaveCount(0)
	})
})
