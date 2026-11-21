import { expect, test } from '../fixtures'
import { devUser3 } from '../../scripts/fixtures'

/**
 * A signed-in user with no saved profile (ADR-0040 amendment).
 *
 * The account menu's Profile item opens `/profile/<your pubkey>`. A new key
 * has no kind-0 metadata yet, so that page must offer the way to set one up
 * rather than a "Profile not found" dead end.
 */
test.describe('own profile with no metadata', () => {
	test.use({ scenario: 'base', recordVideo: true })

	test('offers Set up profile and opens the profile editor', async ({ newUserPage: page }) => {
		await page.goto(`/profile/${devUser3.pk}`)

		const cta = page.getByTestId('profile-setup-cta')
		await expect(cta).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('heading', { name: 'Set up your profile' })).toBeVisible()
		await expect(page.getByText('Profile not found')).toHaveCount(0)

		await cta.click()
		await expect(page).toHaveURL(/\/dashboard\/account\/profile$/)
	})
})
