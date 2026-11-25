/**
 * Feature gate: the wallet's transaction history is shown and tracked live.
 *
 * What is proved, end to end, against the LOCAL Cashu mint (nutshell FakeWallet
 * on port 3338 — ADR-0005: no external network):
 *
 *   1. `/wallet` renders the Transactions section backed by the coco engine's
 *      own history.
 *   2. A send executed through the UI (Send ecash → Generate Token) appears as
 *      a history row WITHOUT a reload — the engine's `history:updated` event is
 *      the tracking signal.
 *   3. The account menu's wallet panel carries the glance depth (ADR-0049 §8):
 *      the same row in "Recent activity", and "See all" exits to `/wallet`.
 *
 * Funding uses the dev bridge's `mintTestEcash` (fallback disabled), which
 * saves proofs directly and deliberately produces NO history entry — so the
 * send row the test asserts on is provably the UI flow's own.
 */

import { test, expect } from '../fixtures'
import type { Page } from '@playwright/test'

test.use({ recordVideo: true })

const LOCAL_MINT = 'http://localhost:3338'

async function waitForWalletReady(page: Page, timeoutMs = 30_000) {
	const start = Date.now()
	while (Date.now() - start < timeoutMs) {
		const status = await page.evaluate(() => {
			const w = (window as any).__nip60
			return w ? w.getStatus().status : 'unavailable'
		})
		if (status === 'ready') return
		await page.waitForTimeout(500)
	}
	throw new Error('Wallet did not initialize within timeout')
}

async function fundWallet(page: Page, amount: number) {
	// ADR-0005: local mint only — never fall back to the external dev testnet mints.
	await page.evaluate(
		async ({ amount: amt, mintUrl }) => {
			const w = (window as any).__nip60
			if (!w) throw new Error('__nip60 bridge not available')
			return await w.mintTestEcash(amt, mintUrl, { allowFallback: false })
		},
		{ amount, mintUrl: LOCAL_MINT },
	)
}

async function waitForWalletBalance(page: Page, minBalance: number, timeoutMs = 30_000) {
	const start = Date.now()
	while (Date.now() - start < timeoutMs) {
		const status = await page.evaluate(() => {
			const w = (window as any).__nip60
			return w ? w.getStatus() : { balance: 0, status: 'unavailable' }
		})
		if (status.balance >= minBalance && status.status === 'ready') return
		await page.waitForTimeout(500)
	}
	throw new Error(`Wallet balance did not reach ${minBalance} within timeout`)
}

test('transaction history shows a UI send live and carries the account-menu glance', async ({ buyerPage }) => {
	// --- 1. Fund from the home page, where the wallet panel host is not
	// mounted: on /wallet the panel host races the auth bootstrap for
	// `cashuActions.initialize()`, and the loser returns before the manager
	// exists — so the dev bridge (`__nip60`, registered at the end of
	// `walletOps.initialize`) is only reliably present away from /wallet. ---
	await waitForWalletReady(buyerPage)
	await fundWallet(buyerPage, 1_000)
	await waitForWalletBalance(buyerPage, 1_000)

	// --- 2. The screen shows the history section ---
	await buyerPage.goto('/wallet')
	const section = buyerPage.getByTestId('wallet-transactions')
	await expect(section).toBeVisible()
	// The read settles to a list or the empty state — never a stuck spinner.
	await expect(section.getByText('Loading transactions…')).toHaveCount(0, { timeout: 30_000 })

	const sendRows = section.getByTestId('wallet-history-row').filter({ hasText: 'Sent ecash' })
	const sendRowsBefore = await sendRows.count()

	// --- 3. Send through the UI (the engine's own send operation) ---
	const sendButton = buyerPage.getByRole('button', { name: 'Send ecash' })
	// Enabled only once the funded balance is loaded.
	await expect(sendButton).toBeEnabled({ timeout: 30_000 })
	await sendButton.click()
	await buyerPage.getByPlaceholder('Enter amount in sats').fill('21')
	await buyerPage.getByRole('button', { name: 'Generate Token' }).click()
	// The token view confirms the engine executed the send operation. The tall
	// QR dialog can push "Done" off-viewport, so close with Escape (Radix
	// Dialog's own close gesture) rather than scrolling after the button.
	await expect(buyerPage.getByRole('button', { name: 'Done' })).toBeVisible({ timeout: 30_000 })
	await buyerPage.keyboard.press('Escape')

	// --- 3. The row appears WITHOUT a reload: the history is tracked live ---
	await expect(sendRows).toHaveCount(sendRowsBefore + 1, { timeout: 15_000 })
	const newRow = sendRows.first()
	await expect(newRow.getByTestId('wallet-history-amount')).toContainText('21')
	await expect(newRow.getByTestId('wallet-history-state')).toBeVisible()

	// --- 4. The glance depth: the account menu's wallet panel shows it too ---
	await buyerPage.getByTestId('account-menu-trigger').click()
	await buyerPage.getByTestId('wallet-button').click()
	const glance = buyerPage.getByTestId('wallet-recent-activity')
	await expect(glance).toBeVisible({ timeout: 15_000 })
	await expect(glance.getByTestId('wallet-history-row').filter({ hasText: 'Sent ecash' }).first()).toBeVisible({ timeout: 15_000 })
	await buyerPage.getByTestId('wallet-panel').screenshot({ path: test.info().outputPath('wallet-glance.png') })

	// --- 5. "See all" is the exit to the screen (ADR-0049 §8) ---
	await glance.getByTestId('wallet-history-see-all').click()
	await expect(buyerPage).toHaveURL(/\/wallet$/)
	await expect(buyerPage.getByTestId('wallet-transactions')).toBeVisible()
	await buyerPage.screenshot({ path: test.info().outputPath('wallet-screen.png') })

	// --- 6. The wallet screen's back button returns to the home page ---
	await buyerPage.getByRole('button', { name: 'Back to home' }).click()
	await expect.poll(() => new URL(buyerPage.url()).pathname).toBe('/')
})
