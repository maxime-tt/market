import { expect, test } from '../fixtures'
import type { Page } from '@playwright/test'

/**
 * The authoring surfaces the routes track added: the page list, and the routes
 * table's create form.
 *
 * Both sit behind the dashboard's admin gate, so navigation goes through the
 * same retry helper `app-settings.spec.ts` uses — the admin check is an async
 * NDK query and the first navigation can be interrupted by the guard's
 * redirect.
 *
 * The page list reads the author's kind-30024 events from the relay, so the
 * merchant fixture must have at least one published page for the row
 * assertions to mean anything. This spec seeds one at a `d` of its own and
 * leaves the profile page's default `d` alone.
 */

test.use({ scenario: 'merchant' })

async function gotoAdminRoute(page: Page, path: string) {
	await page.goto(path, { waitUntil: 'commit' }).catch(() => {})

	const currentUrl = page.url()
	if (!currentUrl.includes('app-settings')) {
		await page.waitForTimeout(2000)
		await page.goto(path)
	}

	await page.waitForLoadState('domcontentloaded')
}

test.describe('pages and routes authoring', () => {
	test('the pages list opens the editor at a page address', async ({ merchantPage }) => {
		await gotoAdminRoute(merchantPage, '/admin/pages')
		await expect(merchantPage.getByRole('heading', { name: 'Pages' }).first()).toBeVisible({ timeout: 15_000 })

		// ADR-0061: every page is listed — the homepage and the built-in pages
		// even on a site with no custom pages — and Edit opens the editor.
		await merchantPage.getByTestId('pages-view-list').click()
		const list = merchantPage.getByTestId('site-pages')
		await expect(list).toBeVisible({ timeout: 20_000 })
		await expect(list.locator('[data-row-key="home"]')).toBeVisible()
		await expect(list.locator('[data-kind="built-in"]')).toHaveCount(8)

		await list.locator('[data-row-key="home"]').getByTestId('site-page-edit').click()
		await expect(merchantPage).toHaveURL(/\/admin\/pages\/home$/, { timeout: 20_000 })
		// A fixture with no home yet opens the layout chooser; one with a home
		// opens the builder. Either way the editor is at that page.
		await expect(merchantPage.getByText('Page: home').first()).toBeVisible({ timeout: 20_000 })
	})

	test('the retired Routes screens land on Pages', async ({ merchantPage }) => {
		await gotoAdminRoute(merchantPage, '/admin/routes/new')
		await expect(merchantPage).toHaveURL(/\/admin\/pages$/, { timeout: 15_000 })
		await expect(merchantPage.getByTestId('site-map')).toBeVisible({ timeout: 20_000 })
	})
})
