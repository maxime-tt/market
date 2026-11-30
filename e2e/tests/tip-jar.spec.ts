/**
 * e2e/tests/tip-jar.spec.ts — the Tip Jar (ADR-0062), end to end and on video.
 *
 * The owner adds the plugin and names a dedicated tip wallet. A visitor zaps
 * 10,000 sats with a message through a mocked Lightning address. The page
 * counts the tip only once the provider-signed zap receipt arrives, keeps the
 * message hidden until it is approved, and shows the spend the tip paid for.
 *
 * No real Lightning or onchain funds move: LNURL is intercepted with
 * `page.route`, WebLN is a stub, and the receipt is published to the local relay.
 */
import { expect, test, type Page } from '@playwright/test'
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type EventTemplate } from 'nostr-tools/pure'
import { Relay, useWebSocketImplementation } from 'nostr-tools/relay'
import { hexToBytes } from '@noble/hashes/utils.js'
import WebSocket from 'ws'
import { BASE_URL, RELAY_URL, TEST_APP_PRIVATE_KEY } from '../test-config'
import { buildHideTemplate, buildSpendTemplate } from '../../sdk/core/tip/tipJar'

useWebSocketImplementation(WebSocket)

const OWNER_SK = hexToBytes(TEST_APP_PRIVATE_KEY)
const TIP_SK = generateSecretKey()
const TIP_PK = getPublicKey(TIP_SK)
const PROVIDER_SK = generateSecretKey()
const PROVIDER_PK = getPublicKey(PROVIDER_SK)
const LN_DOMAIN = 'tips.e2e.example'
const MESSAGE = 'Keep building, plebs'

async function publishToRelay(event: Event) {
	const relay = await Relay.connect(RELAY_URL)
	try {
		await relay.publish(event)
	} finally {
		relay.close()
	}
}

/** Send signed site settings to the app server, the same way the admin screens do. */
async function submitSettings(mutate: (settings: Record<string, unknown>) => Record<string, unknown>) {
	const config = (await (await fetch(`${BASE_URL}/api/config`)).json()) as { appSettings: Record<string, unknown>; handlerId?: string }
	const settings = mutate({ ...config.appSettings })
	const event = finalizeEvent(
		{
			kind: 31990,
			created_at: Math.floor(Date.now() / 1000),
			content: JSON.stringify(settings),
			tags: [
				['d', config.handlerId ?? 'plebeian-market-handler'],
				['k', '30402'],
				['k', '30405'],
				['k', '30406'],
			],
		},
		OWNER_SK,
	)
	const ws = new WebSocket(BASE_URL.replace(/^http/, 'ws'))
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('settings: no OK from server')), 10_000)
		ws.on('open', () => ws.send(JSON.stringify(['EVENT', event])))
		ws.on('message', (raw) => {
			const msg = JSON.parse(String(raw))
			if (msg[0] !== 'OK') return
			clearTimeout(timer)
			ws.close()
			msg[2] ? resolve() : reject(new Error(`settings refused: ${msg[3]}`))
		})
	})
}

async function mockTipWallet(page: Page) {
	const zapRequests = new Map<string, string>()
	await page.route(`https://${LN_DOMAIN}/.well-known/lnurlp/*`, (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				tag: 'payRequest',
				callback: `https://${LN_DOMAIN}/lnurlp/callback`,
				minSendable: 1_000,
				maxSendable: 1_000_000_000,
				metadata: JSON.stringify([['text/plain', 'e2e tip wallet']]),
				allowsNostr: true,
				nostrPubkey: PROVIDER_PK,
			}),
		}),
	)
	let n = 0
	await page.route(`https://${LN_DOMAIN}/lnurlp/callback**`, (route) => {
		const url = new URL(route.request().url())
		const msat = Number(url.searchParams.get('amount'))
		// lnbc<amount/100>n: the amount in the prefix, so the page's amount check sees it.
		const bolt11 = `lnbc${msat / 100}n1tipmock${++n}${Date.now()}`
		zapRequests.set(bolt11, url.searchParams.get('nostr') ?? '')
		return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ pr: bolt11, routes: [] }) })
	})
	await page.exposeFunction('__e2eTipPaid', async (bolt11: string) => {
		const description = zapRequests.get(bolt11) ?? ''
		const template: EventTemplate = {
			kind: 9735,
			created_at: Math.floor(Date.now() / 1000),
			content: '',
			tags: [
				['p', TIP_PK],
				['bolt11', bolt11],
				['description', description],
			],
		}
		await publishToRelay(finalizeEvent(template, PROVIDER_SK))
	})
	await page.addInitScript(() => {
		;(window as unknown as { webln: unknown }).webln = {
			enable: async () => {},
			sendPayment: async (bolt11: string) => {
				await (window as unknown as { __e2eTipPaid: (b: string) => Promise<void> }).__e2eTipPaid(bolt11)
				return {}
			},
		}
	})
}

test.describe('Tip Jar', () => {
	test.beforeAll(async () => {
		// The dedicated tip wallet's profile: a Lightning address that supports zaps.
		await publishToRelay(
			finalizeEvent(
				{
					kind: 0,
					created_at: Math.floor(Date.now() / 1000),
					content: JSON.stringify({ name: 'tipjar', lud16: `jar@${LN_DOMAIN}` }),
					tags: [],
				},
				TIP_SK,
			),
		)
		await submitSettings((s) => ({
			...s,
			tipJar: { pubkey: TIP_PK },
			plugins: [
				...((s.plugins as unknown[]) ?? []),
				{ id: 'plebeian.tip-jar', enabled: true, addedAt: Math.floor(Date.now() / 1000), version: '0.1.0' },
			],
		}))
	})

	test.afterAll(async () => {
		await submitSettings((s) => {
			const { tipJar: _drop, ...rest } = s
			return { ...rest, plugins: ((s.plugins as { id: string }[]) ?? []).filter((p) => p.id !== 'plebeian.tip-jar') }
		})
	})

	test('a visitor zaps, the receipt counts, the message waits for approval', async ({ browser }) => {
		test.setTimeout(120_000)
		// Recorded on video: the feature-gate evidence for this flow.
		const context = await browser.newContext({ baseURL: BASE_URL, recordVideo: { dir: test.info().outputPath('videos') } })
		const page = await context.newPage()
		await mockTipWallet(page)
		await page.goto('/tip')

		await expect(page.getByRole('heading', { level: 1 })).toContainText('Your sats', { timeout: 20_000 })
		await page.getByRole('button', { name: /10k/ }).first().click()
		await page.getByLabel('Message').fill(MESSAGE)
		await page.screenshot({ path: test.info().outputPath('tip-box.png') })
		await page.getByRole('button', { name: /Zap 10,000 sats/ }).click()

		const webln = page.getByRole('button', { name: 'Pay with WebLN' })
		await expect(webln).toBeVisible({ timeout: 20_000 })
		await webln.click()
		// The processor waits up to 20s for its own receipt check before taking the wallet's word.
		await expect(page.getByText(/10,000 sats are in the jar/)).toBeVisible({ timeout: 45_000 })

		// The receipt arrives from the provider key, so the books count it.
		// (The footer balance, not the sample receipt, which also says 10,000.)
		await expect(page.getByText('tip wallet balance: 10,000 sats')).toBeVisible({ timeout: 30_000 })
		// The message is held until the tip wallet or the owner approves it.
		await expect(page.getByText(MESSAGE)).toHaveCount(0)
		await page.screenshot({ path: test.info().outputPath('tip-after-zap.png'), fullPage: true })

		// The tip wallet records what the sats paid for, and approves the message.
		const relay = await Relay.connect(RELAY_URL)
		try {
			const receipts = await new Promise<Event[]>((resolve) => {
				const found: Event[] = []
				const sub = relay.subscribe([{ kinds: [9735], '#p': [TIP_PK] }], {
					onevent: (e) => found.push(e),
					oneose: () => {
						sub.close()
						resolve(found)
					},
				})
			})
			expect(receipts.length).toBe(1)
			await relay.publish(
				finalizeEvent(
					buildSpendTemplate(TIP_PK, {
						id: 'faster-search-e2e001',
						title: 'Faster search on mobile',
						sats: 4_200,
						pr: 'https://github.com/PlebeianApp/Reckless/pull/1',
						status: 'shipped',
						spentAt: Math.floor(Date.now() / 1000),
						shippedAt: Math.floor(Date.now() / 1000),
						note: '',
					}),
					TIP_SK,
				),
			)
			await relay.publish(finalizeEvent(buildHideTemplate(receipts[0].id, false), TIP_SK))
		} finally {
			relay.close()
		}

		// 4,200 of the 10,000 sats are spent; the rest waits for the next job.
		await expect(page.getByText('tip wallet balance: 5,800 sats')).toBeVisible({ timeout: 30_000 })
		await expect(page.getByText(MESSAGE).first()).toBeVisible({ timeout: 30_000 })

		await page.screenshot({ path: test.info().outputPath('tip-after-spend.png'), fullPage: true })
		await page.getByRole('heading', { name: /Where your sats/ }).scrollIntoViewIfNeeded()
		await page.locator('.flow3').screenshot({ path: test.info().outputPath('tip-flow.png') })

		// One link opens every tip, with where its sats went.
		await page.getByRole('link', { name: /See every tip/ }).click()
		await expect(page).toHaveURL(/\/tip\/all$/)
		await expect(page.getByText('1 tip · 10,000 sats', { exact: false })).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('link', { name: 'Faster search on mobile' })).toBeVisible()
		await expect(page.getByText('5,800 waiting for the next job')).toBeVisible()
		await page.screenshot({ path: test.info().outputPath('tip-all.png'), fullPage: true })
		await page.setViewportSize({ width: 390, height: 844 })
		await page.goto('/tip')
		await page.getByRole('heading', { name: /Where your sats/ }).scrollIntoViewIfNeeded()
		await page.locator('.flow3').screenshot({ path: test.info().outputPath('tip-flow-mobile.png') })
		await page.setViewportSize({ width: 1280, height: 720 })

		await page.goto('/tip/r/faster-search-e2e001')
		await expect(page.getByText('Faster search on mobile').first()).toBeVisible({ timeout: 20_000 })
		await page.screenshot({ path: test.info().outputPath('tip-spend-page.png'), fullPage: true })
		await context.close()
	})

	test('a spend signed by a stranger is ignored', async ({ page }) => {
		const stranger = generateSecretKey()
		await publishToRelay(
			finalizeEvent(
				buildSpendTemplate(TIP_PK, {
					id: 'fake-spend-e2e002',
					title: 'Not a real spend',
					sats: 1_000,
					pr: null,
					status: 'shipped',
					spentAt: Math.floor(Date.now() / 1000),
					shippedAt: Math.floor(Date.now() / 1000),
					note: '',
				}),
				stranger,
			),
		)
		await page.goto('/tip')
		await expect(page.getByRole('heading', { level: 1 })).toContainText('Your sats', { timeout: 20_000 })
		await page.waitForTimeout(3_000)
		await expect(page.getByText('Not a real spend')).toHaveCount(0)
	})
})
