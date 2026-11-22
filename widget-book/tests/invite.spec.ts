import { expect, test } from '@playwright/test'

/** Invite links, causes and influence (ADR-0042). */

test('renders the invite landing states', async ({ page }) => {
	await page.goto('/?library=invite')
	await expect(page.getByTestId('widget-InviteLanding')).toContainText('Alice invited you to Plebeian')
	await expect(page.getByTestId('widget-InviteLanding').getByRole('button', { name: 'Join with Nostr' })).toBeVisible()
	await expect(page.getByTestId('widget-InviteLandingCause')).toContainText('Clean Cornish beaches')
	await expect(page.getByTestId('widget-InviteLandingNotFound')).toContainText('isn’t active')
})

test('renders the dashboard views', async ({ page }) => {
	await page.goto('/?library=invite')
	await expect(page.getByTestId('widget-InviteLinks')).toContainText('/600bn/@alice')
	await expect(page.getByTestId('widget-InviteLinks')).toContainText('/join/@alice')
	await expect(page.getByTestId('widget-InfluenceSummary')).toContainText('Connector')
	await expect(page.getByTestId('widget-CauseList')).toContainText('/21/@alice/c/beaches')
})
