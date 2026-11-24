import { expect, test } from '../fixtures'
import { ensureScenario } from '../scenarios'

/**
 * ADR-0044: the Products page opens with category tiles instead of the
 * Featured carousel, and a product page shows the gallery and a buy card.
 * Seeded by the merchant scenario: three Bitcoin listings and a T-shirt in
 * Clothing, all priced in sats.
 */
test.use({ video: 'on' })

test.describe('products browse and product page', () => {
	// The signed-in fixtures wait on app-bar test ids that the new header no
	// longer has, so this spec seeds directly and browses signed out.
	test.beforeAll(async () => {
		await ensureScenario('merchant')
	})

	test('category tiles filter the list and clear again', async ({ page }) => {
		await page.goto('/products')

		await expect(page.getByRole('heading', { name: /Things people made/ })).toBeVisible()
		await expect(page.getByRole('button', { name: 'Start Selling' })).toBeVisible()

		const bitcoin = page.getByTestId('category-tile-bitcoin')
		await expect(bitcoin).toBeVisible({ timeout: 15_000 })
		// One large tile, for the category with the most listings; every tile shows its count.
		await expect(page.locator('.pp-tile--big')).toHaveCount(1)
		await expect(page.getByTestId('category-tile-clothing')).toContainText(/\d+ listings?/)

		const shirt = page.locator('[data-testid="product-card"]').filter({ hasText: 'Nostr T-Shirt' })
		await expect(shirt).toBeVisible({ timeout: 15_000 })
		await expect(shirt).toContainText('15,000 sats')

		await bitcoin.click()
		// ADR-0047: a category has its own path.
		await expect(page).toHaveURL(/\/products\/bitcoin$/)
		await expect(bitcoin).toHaveAttribute('aria-current', 'page')
		await expect(page.getByRole('heading', { name: 'Bitcoin', exact: true })).toBeVisible()
		await expect(shirt).toHaveCount(0)
		await expect(page.locator('[data-testid="product-card"]').filter({ hasText: 'Bitcoin Hardware Wallet' })).toBeVisible()

		await page.getByRole('link', { name: 'Show all' }).click()
		await expect(page).toHaveURL(/\/products$/)
		await expect(page.getByRole('heading', { name: 'Newest listings' })).toBeVisible()
		await expect(shirt).toBeVisible()
	})

	test('old category links move to the category path (ADR-0047)', async ({ page }) => {
		await page.goto('/products?tag=Bitcoin')
		await expect(page).toHaveURL(/\/products\/bitcoin$/)
		await expect(page.getByTestId('category-tile-bitcoin')).toHaveAttribute('aria-current', 'page', { timeout: 15_000 })

		await page.goto('/products?tag=Food%20%26%20Drink')
		await expect(page).toHaveURL(/\/products\/food-and-drink$/)
	})

	test('zap is available on the product page, not on product cards', async ({ page }) => {
		await page.route(/^https?:\/\/(?!localhost(?::|\/)|127\.0\.0\.1(?::|\/)).*/, (route) => route.abort())
		await page.goto('/products')

		const cards = page.getByTestId('product-card')
		const wallet = cards.filter({ hasText: 'Bitcoin Hardware Wallet' })
		await expect(wallet).toBeVisible({ timeout: 15_000 })
		await expect(cards.getByTestId('zap-button')).toHaveCount(0)
		await wallet.getByRole('heading', { name: 'Bitcoin Hardware Wallet' }).click()

		await expect(page.getByRole('heading', { name: 'Bitcoin Hardware Wallet', level: 1 })).toBeVisible({ timeout: 15_000 })
		await expect(page.getByTestId('social-interactions').first().getByTestId('zap-button')).toBeVisible()
	})

	test('product page shows the buy card and adds to cart', async ({ page }) => {
		await page.goto('/products')
		const wallet = page.locator('[data-testid="product-card"]').filter({ hasText: 'Bitcoin Hardware Wallet' })
		await expect(wallet).toBeVisible({ timeout: 15_000 })
		await wallet.getByRole('heading', { name: 'Bitcoin Hardware Wallet' }).click()

		await expect(page.getByRole('heading', { name: 'Bitcoin Hardware Wallet', level: 1 })).toBeVisible({ timeout: 15_000 })
		const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' })
		await expect(crumbs.getByRole('link', { name: 'Bitcoin', exact: true })).toBeVisible()
		await expect(page.getByTestId('product-buy-pills')).toContainText('in stock')
		await expect(page.getByTestId('price-display').first()).toContainText('50,000')
		await expect(page.getByText('Sold by:')).toBeVisible()
		await expect(page.getByTestId('product-facts')).toContainText('Lightning or Cashu ecash')

		await expect(page.getByRole('button', { name: 'Add to cart', exact: true })).toBeEnabled()
		await expect(page.getByText('More from')).toBeVisible()

		// The product has a clean URL (ADR-0047): /products/<category>/<title>-<code>.
		await expect(page).toHaveURL(/\/products\/bitcoin\/bitcoin-hardware-wallet-[0-9a-hjkmnp-tv-z]{8}$/)

		// The breadcrumb's category goes back to the filtered list.
		await crumbs.getByRole('link', { name: 'Bitcoin', exact: true }).click()
		await expect(page).toHaveURL(/\/products\/bitcoin$/)
	})

	test('add to cart opens the cart drawer straight away (ADR-0045)', async ({ page }) => {
		await page.goto('/products')
		const wallet = page.locator('[data-testid="product-card"]').filter({ hasText: 'Bitcoin Hardware Wallet' })
		await expect(wallet).toBeVisible({ timeout: 15_000 })
		await wallet.getByRole('heading', { name: 'Bitcoin Hardware Wallet' }).click()

		const addToCart = page.getByRole('button', { name: 'Add to cart', exact: true })
		await expect(addToCart).toBeEnabled({ timeout: 15_000 })
		await addToCart.click()

		// Exchange rates never load in this test setup; the drawer used to wait
		// for them (about 18 s). It should open within a few seconds now.
		const drawer = page.getByRole('dialog')
		await expect(drawer).toBeVisible({ timeout: 3_000 })
		await expect(drawer).toContainText('Bitcoin Hardware Wallet')
	})
})
