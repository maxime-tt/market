import { expect, test } from '../fixtures'
import type { Page } from '@playwright/test'
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate } from 'nostr-tools/pure'
import { Relay, useWebSocketImplementation } from 'nostr-tools/relay'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import WebSocket from 'ws'
import { RELAY_URL } from '../test-config'
import { STOREFRONT_PAGE_D_TAG, STOREFRONT_PAGE_KIND, STOREFRONT_PAGE_VERSION } from '../../sdk/commerce/storefront/storefrontPage'

useWebSocketImplementation(WebSocket)

/**
 * Feature gate for the Puck-based profile page builder (ADR-019 / ADR-0006).
 *
 * Covers the flow the ADR names: build a page in the dashboard → publish it as
 * a kind 30024 event → visit the author's public URL → the blocks render. Plus
 * the guardrail the same ADR requires: a hostile page event renders inert.
 *
 * The hostile case uses a throwaway keypair rather than a seeded fixture user.
 * A storefront page replaces the profile view for whoever authored it, so
 * enabling one on a shared fixture account would silently change what every
 * other spec sees on that account's profile.
 */

test.describe('storefront page builder', () => {
	test.use({ scenario: 'merchant', recordVideo: true })

	const MERCHANT_SK = '5c81bffa8303bbd7726d6a5a1170f3ee46de2addabefd6a735845166af01f5c0'

	const SEED_MARKER = 'Draft copy the builder loads'

	/**
	 * Seed a known document before the builder opens.
	 *
	 * Without this the spec would depend on whatever the relay still held from a
	 * previous run — the builder loads the published page when one exists, so a
	 * leftover event decides what is on the canvas. Seeding makes the starting
	 * state the test's own.
	 */
	function baselinePage(enabled: boolean) {
		return {
			version: STOREFRONT_PAGE_VERSION,
			enabled,
			root: { props: { title: '', theme: 'default' } },
			content: [
				{
					type: 'ProfileHeader',
					props: { id: 'p1', showBanner: true, fullScreen: true, showAbout: true, showNip05: true, align: 'center' },
				},
				{ type: 'Text', props: { id: 't1', markdown: SEED_MARKER, align: 'center', width: 'normal' } },
				{
					type: 'ProductGrid',
					props: {
						id: 'g1',
						title: 'What I am selling',
						source: 'all',
						collectionDTag: '',
						limit: 12,
						columns: 3,
						emptyMessage: 'Nothing listed here yet.',
					},
				},
			],
		}
	}

	test.beforeAll(async () => {
		await publishStorefrontPage(MERCHANT_SK, baselinePage(false))
	})

	// The merchant account is shared with every other spec, and an enabled page
	// replaces their profile view. Switch it off unconditionally after this file
	// so a failure part-way through cannot change what other specs see.
	test.afterAll(async () => {
		await publishStorefrontPage(MERCHANT_SK, baselinePage(false))
	})

	const BUILDER_PATH = '/dashboard/catalog/storefront'
	const MERCHANT_PK = '86a82cab18b293f53cbaaae8cdcbee3f7ec427fdf9f9c933db77800bb5ef38a0'

	async function openBuilder(page: Page) {
		await page.goto(BUILDER_PATH)
		await expect(page.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		const header = page.getByTestId('storefront-editor-header')
		const topRow = header.getByTestId('storefront-header-top-row')
		const toolbarRow = header.getByTestId('storefront-header-toolbar-row')
		await expect(header.getByRole('heading', { name: 'Storefront' })).toBeVisible()
		await expect(topRow.getByTestId('storefront-view-live')).toBeVisible()
		await expect(topRow.getByTestId('storefront-status')).toBeVisible({ timeout: 20_000 })
		await expect(topRow.getByTestId('storefront-publish')).toBeVisible({ timeout: 20_000 })
		await expect(toolbarRow.getByTestId('storefront-sidebar-toggle')).toBeVisible()
		await expect(toolbarRow.getByTestId('storefront-right-sidebar-toggle')).toBeVisible()
		await expect(toolbarRow.getByTestId('storefront-undo')).toBeVisible()
		await expect(toolbarRow.getByTestId('storefront-redo')).toBeVisible()
		await expect(toolbarRow.getByTestId('storefront-fullscreen-toggle')).toBeVisible()
		// Change template and the header/footer switch live in Page settings (ADR-0041).
		await topRow.getByTestId('page-settings-menu').click()
		await expect(page.getByTestId('storefront-change-template')).toBeVisible()
		await expect(page.getByTestId('page-chrome-toggle')).toBeVisible()
		// "Show to visitors" moved here from the top bar (ADR-0055).
		await expect(page.getByTestId('storefront-enable-toggle')).toBeVisible()
		await page.keyboard.press('Escape')
	}

	/**
	 * Flip "Show to visitors" in Page settings (ADR-0055) and close the menu.
	 * Retried as a unit: the builder can re-render once while relay answers
	 * for the published copy are still arriving, which closes an open menu.
	 */
	async function setShownToVisitors(page: Page, shown: boolean) {
		const toggle = page.getByTestId('storefront-enable-toggle')
		await expect(async () => {
			if (!(await toggle.isVisible())) await page.getByTestId('page-settings-menu').click()
			if ((await toggle.getAttribute('aria-checked', { timeout: 2_000 })) !== String(shown)) await toggle.click({ timeout: 2_000 })
			await expect(toggle).toHaveAttribute('aria-checked', String(shown), { timeout: 1_000 })
		}).toPass({ timeout: 15_000 })
		await page.keyboard.press('Escape')
	}

	test('toggles the editor sidebars and fullscreen mode', async ({ merchantPage }) => {
		await merchantPage.setViewportSize({ width: 1280, height: 800 })
		await openBuilder(merchantPage)

		for (const testId of ['storefront-sidebar-toggle', 'storefront-right-sidebar-toggle']) {
			const toggle = merchantPage.getByTestId(testId)
			const initialState = await toggle.getAttribute('aria-pressed')
			await toggle.click()
			await expect(toggle).not.toHaveAttribute('aria-pressed', initialState ?? 'false')
			await toggle.click()
			await expect(toggle).toHaveAttribute('aria-pressed', initialState ?? 'false')
		}

		const fullscreenToggle = merchantPage.getByTestId('storefront-fullscreen-toggle')
		await fullscreenToggle.click()
		await expect(fullscreenToggle).toHaveAttribute('aria-pressed', 'true')
		await fullscreenToggle.click()
		await expect(fullscreenToggle).toHaveAttribute('aria-pressed', 'false')
	})

	test('builds, publishes, and serves a custom profile page', async ({ merchantPage }) => {
		const headline = `Handmade by TestMerchant ${Date.now()}`

		await openBuilder(merchantPage)

		// The builder loads the author's published document.
		await expect(canvas(merchantPage).getByText(SEED_MARKER)).toBeVisible({ timeout: 20_000 })

		// Select that block by clicking it in the canvas. The canvas is the
		// production renderer with editor chrome, so this is the same element a
		// visitor would see.
		await canvas(merchantPage).getByText(SEED_MARKER).click()

		// Plain words (ADR-0055): a formatting bar over a field called "Text".
		await expect(merchantPage.getByRole('button', { name: 'Bold' })).toBeVisible({ timeout: 10_000 })
		const markdownField = merchantPage.getByRole('textbox', { name: 'Text', exact: true })
		await expect(markdownField).toBeVisible({ timeout: 10_000 })
		await markdownField.fill(`# ${headline}\n\nEverything here is made to order.`)
		const draftViewLiveButton = merchantPage.getByTestId('storefront-header-top-row').getByTestId('storefront-view-live')
		const [draftPreview] = await Promise.all([merchantPage.waitForEvent('popup'), draftViewLiveButton.click()])
		await expect(draftPreview.getByTestId('storefront-page')).toBeVisible({ timeout: 25_000 })
		await expect(draftPreview.getByRole('heading', { name: headline })).toBeVisible({ timeout: 15_000 })
		await draftPreview.close()

		// Nothing reaches a relay until the author opts the page in and presses
		// the one button — the editor's single network write. Hidden and never
		// live, the status says so; showing it turns the button into "Go live".
		await expect(merchantPage.getByTestId('storefront-status')).toHaveAttribute('data-tone', 'hidden')
		await setShownToVisitors(merchantPage, true)
		await expect(merchantPage.getByTestId('storefront-status')).toHaveText(/Draft — not live yet/)
		await expect(merchantPage.getByTestId('storefront-publish')).toHaveText(/Go live/)
		await merchantPage.getByTestId('storefront-publish').click()

		// The first go-live is celebrated instead of a toast (ADR-0056).
		// Sharing is opt-in: the note is shown for editing and posted only
		// on Post, as an ordinary kind-1 share note pointing at the page.
		const celebration = merchantPage.getByTestId('storefront-celebration')
		await expect(celebration).toBeVisible({ timeout: 20_000 })
		await expect(celebration.getByRole('heading', { name: 'Your shop is live' })).toBeVisible()
		await expect(celebration.getByTestId('storefront-celebration-url')).toContainText(MERCHANT_PK.slice(0, 12))
		await celebration.getByTestId('storefront-celebration-share').click()
		const note = celebration.getByTestId('storefront-celebration-note')
		await expect(note).toHaveValue(/is open on Plebeian\. Come and have a look: http/)
		const shareText = `E2E go-live share ${Date.now()}`
		await note.fill(shareText)
		await celebration.getByTestId('storefront-celebration-post').click()
		await expect(celebration.getByTestId('storefront-celebration-share')).toHaveText(/Shared on Nostr/, { timeout: 20_000 })
		const shared = await fetchShareNote(MERCHANT_PK, shareText)
		expect(shared?.tags).toContainEqual(['a', `${STOREFRONT_PAGE_KIND}:${MERCHANT_PK}:${STOREFRONT_PAGE_D_TAG}`])
		expect(shared?.tags.find((tag) => tag[0] === 'r')?.[1]).toContain(MERCHANT_PK)
		await celebration.getByTestId('storefront-celebration-close').click()
		await expect(celebration).toHaveCount(0)
		await expect(merchantPage.getByTestId('storefront-status')).toHaveAttribute('data-tone', 'live')
		await expect(merchantPage.getByTestId('storefront-publish')).toBeDisabled()
		await expect(merchantPage.getByTestId('storefront-publish-errors')).toHaveCount(0)
		const publishedViewLiveButton = merchantPage.getByTestId('storefront-header-top-row').getByTestId('storefront-view-live')
		await expect(publishedViewLiveButton).toBeVisible()
		const [livePage] = await Promise.all([merchantPage.waitForEvent('popup'), publishedViewLiveButton.click()])
		await expect(livePage.getByTestId('storefront-page')).toBeVisible({ timeout: 25_000 })
		await livePage.close()

		// The published event is addressable at the author's coordinate.
		const event = await fetchStorefrontEvent(MERCHANT_PK)
		expect(event).not.toBeNull()
		expect(event?.kind).toBe(STOREFRONT_PAGE_KIND)
		expect(event?.pubkey).toBe(MERCHANT_PK)
		expect(event?.tags).toContainEqual(['d', STOREFRONT_PAGE_D_TAG])

		const document = JSON.parse(event!.content)
		expect(document.version).toBe(STOREFRONT_PAGE_VERSION)
		expect(document.enabled).toBe(true)
		expect(document.content[0].props.fullScreen).toBe(true)

		// A visitor who is not signed in gets the custom page, not the profile.
		const visitor = await merchantPage.context().browser()!.newContext()
		const visitorPage = await visitor.newPage()
		try {
			await visitorPage.goto(`/profile/${MERCHANT_PK}`)
			await expect(visitorPage.getByTestId('storefront-page')).toBeVisible({ timeout: 25_000 })
			await expect(visitorPage.getByTestId('storefront-profile-header')).toHaveAttribute('data-full-screen', 'true')
			await expect(visitorPage.getByRole('heading', { name: headline })).toBeVisible({ timeout: 15_000 })
			await expect(visitorPage.getByText('Everything here is made to order.')).toBeVisible()
			// The product grid block resolves the author's live listings.
			await expect(visitorPage.getByText('What I am selling')).toBeVisible()
		} finally {
			await visitorPage.close()
			await visitor.close()
		}

		// Switching the page off restores the profile without destroying content.
		await openBuilder(merchantPage)
		await expect(canvas(merchantPage).getByRole('heading', { name: headline })).toBeVisible({ timeout: 20_000 })
		await setShownToVisitors(merchantPage, false)
		await expect(merchantPage.getByTestId('storefront-publish')).toHaveText(/Hide shop/)
		await merchantPage.getByTestId('storefront-publish').click()
		await expect(merchantPage.getByText('Your shop is hidden from visitors')).toBeVisible({ timeout: 20_000 })

		const disabled = await fetchStorefrontEvent(MERCHANT_PK)
		const disabledDocument = JSON.parse(disabled!.content)
		expect(disabledDocument.enabled).toBe(false)
		// R6: the blocks survive being switched off.
		expect(disabledDocument.content.length).toBeGreaterThan(0)
	})

	test('publishes at the address the dashboard URL names', async ({ merchantPage }) => {
		const d = `spec-page-${Date.now()}`
		const marker = `Custom address page ${Date.now()}`

		// A named page is the same kind of document at a different address, so
		// seeding it leaves the default page every other test reads untouched.
		await publishStorefrontPage(
			MERCHANT_SK,
			{
				version: STOREFRONT_PAGE_VERSION,
				enabled: false,
				root: { props: { title: 'Custom address' } },
				content: [{ type: 'Text', props: { id: 't1', markdown: marker, align: 'left', width: 'normal' } }],
			},
			d,
		)

		// The editor at `/pages/$d` reads, drafts and publishes at exactly that
		// address — the seam this spec exists to pin.
		await merchantPage.goto(`/admin/pages/${d}`)
		await expect(merchantPage.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(canvas(merchantPage).getByText(marker)).toBeVisible({ timeout: 20_000 })

		await setShownToVisitors(merchantPage, true)
		await merchantPage.getByTestId('storefront-publish').click()
		await expect(merchantPage.getByText('Your page is live')).toBeVisible({ timeout: 20_000 })

		const event = await fetchStorefrontEvent(MERCHANT_PK, d)
		expect(event).not.toBeNull()
		expect(event?.tags).toContainEqual(['d', d])
		const document = JSON.parse(event!.content)
		expect(document.enabled).toBe(true)
		expect(document.content[0].props.markdown).toBe(marker)
	})

	test('a hostile page event renders inert', async ({ unauthenticatedPage }) => {
		const sk = generateSecretKey()
		const pk = getPublicKey(sk)

		await publishStorefrontPage(bytesToHex(sk), {
			version: STOREFRONT_PAGE_VERSION,
			enabled: true,
			// An invalid theme id is hostile input too — it must fall back to the
			// default theme rather than taking the whole page down with it.
			root: { props: { title: 'Hostile', theme: 'javascript:alert(1)' } },
			content: [
				// Safe block: proves the page rendered at all, so a passing
				// assertion below is "the hostile block was dropped", not "the
				// whole page failed to load".
				{ type: 'Text', props: { id: 't1', markdown: 'Legitimate content', align: 'left', width: 'normal' } },
				// Script-bearing href.
				{
					type: 'LinkList',
					props: { id: 'l1', title: 'Links', layout: 'row', links: [{ label: 'Tap here', href: 'javascript:alert(1)' }] },
				},
				// Script-bearing image source.
				{
					type: 'Image',
					props: { id: 'i1', url: 'data:text/html,<script>alert(1)</script>', alt: 'x', width: 'normal', rounded: true, href: '' },
				},
				// Unknown block type from a newer or hostile client.
				{ type: 'RemoteScript', props: { id: 'r1', src: 'https://evil.example/payload.js' } },
				// Protocol-relative link that would leave the app.
				{ type: 'Hero', props: { id: 'h1', title: 'Offer', ctaLabel: 'Claim', ctaHref: '//evil.example/phish' } },
			],
		})

		await unauthenticatedPage.goto(`/profile/${pk}`)
		const storefront = unauthenticatedPage.getByTestId('storefront-page')
		await expect(storefront).toBeVisible({ timeout: 25_000 })
		await expect(unauthenticatedPage.getByText('Legitimate content')).toBeVisible()

		// The invalid theme id fell back to the default rather than failing the
		// whole document — the page above would not have rendered at all otherwise.
		await expect(storefront).toHaveAttribute('data-storefront-theme', 'default')

		// None of the hostile blocks produced anything navigable or loadable.
		await expect(unauthenticatedPage.locator('a[href^="javascript:"]')).toHaveCount(0)
		await expect(unauthenticatedPage.locator('a[href^="data:"]')).toHaveCount(0)
		await expect(unauthenticatedPage.locator('a[href^="//evil.example"]')).toHaveCount(0)
		await expect(unauthenticatedPage.locator('img[src^="data:text/html"]')).toHaveCount(0)
		await expect(unauthenticatedPage.locator('script[src*="evil.example"]')).toHaveCount(0)
		await expect(unauthenticatedPage.getByText('Tap here')).toHaveCount(0)

		// The Hero's protocol-relative CTA fails the schema's safeHref gate, so the
		// whole block is dropped at parse time ("Offer" never renders) — the same
		// closed-union rule that removes the unknown block entirely.
		await expect(unauthenticatedPage.getByText('Offer')).toHaveCount(0)
	})

	test('an unreadable page event falls back to the profile instead of erroring', async ({ unauthenticatedPage }) => {
		const sk = generateSecretKey()
		const pk = getPublicKey(sk)

		await publishRaw(bytesToHex(sk), {
			kind: STOREFRONT_PAGE_KIND,
			created_at: Math.floor(Date.now() / 1000),
			tags: [['d', STOREFRONT_PAGE_D_TAG]],
			content: 'this is not a page document',
		})

		await unauthenticatedPage.goto(`/profile/${pk}`)
		// No storefront, no crash — the ordinary profile view takes over.
		await expect(unauthenticatedPage.getByTestId('storefront-page')).toHaveCount(0)
		await expect(unauthenticatedPage.locator('body')).toBeVisible()
	})
})

test.describe('storefront setup wizard', () => {
	test.use({ scenario: 'merchant', recordVideo: true })

	// devUser3 is the fixture's intentionally-fresh account: the 'merchant'
	// scenario seeds profiles and products for devUser1/devUser2 only, and no
	// prior test in this file publishes a 30024 event for it. That is exactly
	// the "no usable content yet" condition the wizard exists for — using a
	// seeded account here would risk the wizard never appearing at all, because
	// a leftover page from a previous run would route straight to the editor.
	const NEW_USER_SK = 'e61ae5a4f505026e3d2b5aeba82c748b6b799346a1e98e266d7252cddb8f502b'
	const NEW_USER_PK = '2edec1b799cd2f41f70a5ff0edc10d2260a57d62f39072aab4eb8174b7ca912a'

	const BUILDER_PATH = '/dashboard/catalog/storefront'

	// Disabled unconditionally, win or fail — `newUserPage` is shared with other
	// spec files (user-profile.spec.ts), and an enabled page would change what
	// a visit to this account's profile shows there.
	test.afterAll(async () => {
		await publishStorefrontPage(NEW_USER_SK, {
			version: STOREFRONT_PAGE_VERSION,
			enabled: false,
			root: { props: { title: '', theme: 'default' } },
			content: [],
		})
	})

	test('a first-time author is offered the wizard, picks a template and a theme, and publishes it', async ({ newUserPage }) => {
		await newUserPage.goto(BUILDER_PATH)

		const wizard = newUserPage.getByTestId('storefront-wizard')
		await expect(wizard).toBeVisible({ timeout: 20_000 })

		// Step 1: template. No "Cancel" on first-time setup — there is nothing
		// yet to cancel back to.
		await expect(newUserPage.getByTestId('storefront-wizard-cancel')).toHaveCount(0)
		await expect(newUserPage.getByTestId('storefront-template-shop')).toBeVisible()
		await newUserPage.getByTestId('storefront-template-showcase').click()
		await newUserPage.getByTestId('storefront-wizard-next').click()

		// Step 2: colours. "Back" is available here. Step 3 is make it yours.
		await expect(newUserPage.getByTestId('storefront-wizard-back')).toBeVisible()
		await expect(newUserPage.getByTestId('storefront-colour-sunset-sunset')).toBeVisible()
		await newUserPage.getByTestId('storefront-colour-sunset-sunset').click()
		await newUserPage.getByTestId('storefront-wizard-next').click()
		await newUserPage.getByTestId('storefront-wizard-finish').click()

		// The editor opens seeded with the showcase template's blocks — proof the
		// wizard's choice, not some other default, is what landed in Puck.
		await expect(newUserPage.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(canvas(newUserPage).getByText('More from this shop')).toBeVisible({ timeout: 20_000 })

		// A page that has never been published starts Public (ADR-0040), so
		// the first Publish makes it visible without touching the switch.
		await expect(newUserPage.getByTestId('storefront-status')).toHaveText(/Draft — not live yet/)
		await newUserPage.getByTestId('page-settings-menu').click()
		await expect(newUserPage.getByTestId('storefront-enable-toggle')).toHaveAttribute('aria-checked', 'true')
		await newUserPage.keyboard.press('Escape')
		await newUserPage.getByTestId('storefront-publish').click()
		// First go-live: the celebration says it (ADR-0056).
		await expect(newUserPage.getByTestId('storefront-celebration').getByRole('heading', { name: 'Your shop is live' })).toBeVisible({
			timeout: 20_000,
		})
		await newUserPage.getByTestId('storefront-celebration-close').click()

		const event = await fetchStorefrontEvent(NEW_USER_PK)
		expect(event).not.toBeNull()
		const document = JSON.parse(event!.content)
		expect(document.enabled).toBe(true)
		expect(document.root.props.theme).toBe('sunset')
		expect(document.content.map((b: { type: string }) => b.type)).toEqual(['ProfileHeader', 'FeaturedProduct', 'ProductGrid'])

		// The published page actually renders with the chosen theme.
		const visitor = await newUserPage.context().browser()!.newContext()
		const visitorPage = await visitor.newPage()
		try {
			await visitorPage.goto(`/profile/${NEW_USER_PK}`)
			const storefront = visitorPage.getByTestId('storefront-page')
			await expect(storefront).toBeVisible({ timeout: 25_000 })
			await expect(storefront).toHaveAttribute('data-storefront-theme', 'sunset')
		} finally {
			await visitorPage.close()
			await visitor.close()
		}
	})

	test('"Change template" asks for confirmation before replacing the canvas', async ({ newUserPage }) => {
		// Seed existing content so the builder opens straight into the editor —
		// this test is about reopening the wizard from there, not reaching it
		// the first time (covered above).
		await publishStorefrontPage(NEW_USER_SK, {
			version: STOREFRONT_PAGE_VERSION,
			enabled: false,
			root: { props: { title: '', theme: 'default' } },
			content: [{ type: 'Text', props: { id: 't1', markdown: 'Existing content', align: 'left', width: 'normal' } }],
		})

		await newUserPage.goto(BUILDER_PATH)
		await expect(newUserPage.getByTestId('storefront-builder')).toBeVisible({ timeout: 20_000 })
		await expect(canvas(newUserPage).getByText('Existing content')).toBeVisible({ timeout: 20_000 })

		await newUserPage.getByTestId('page-settings-menu').click()
		await newUserPage.getByTestId('storefront-change-template').click()
		await expect(newUserPage.getByText(/replaces every block/i)).toBeVisible()

		// Backing out of the confirmation leaves the existing canvas untouched.
		await newUserPage.getByRole('button', { name: 'Keep editing' }).click()
		await expect(newUserPage.getByTestId('storefront-builder')).toBeVisible()
		await expect(canvas(newUserPage).getByText('Existing content')).toBeVisible()

		// Confirming reopens the wizard, this time with a way back (there is now
		// an editor session to return to).
		await newUserPage.getByTestId('page-settings-menu').click()
		await newUserPage.getByTestId('storefront-change-template').click()
		await newUserPage.getByTestId('storefront-change-template-confirm').click()
		await expect(newUserPage.getByTestId('storefront-wizard')).toBeVisible({ timeout: 10_000 })
		await expect(newUserPage.getByTestId('storefront-wizard-cancel')).toBeVisible()

		await newUserPage.getByTestId('storefront-wizard-cancel').click()
		await expect(newUserPage.getByTestId('storefront-builder')).toBeVisible({ timeout: 10_000 })
		await expect(canvas(newUserPage).getByText('Existing content')).toBeVisible()
	})
})

// The editor renders its canvas in an iframe (Puck `iframe.enabled`), so
// block content is read from inside that frame.
function canvas(page: Page) {
	return page.getByTestId('storefront-builder').frameLocator('iframe').first()
}

// --- relay helpers -------------------------------------------------------

async function publishRaw(skHex: string, template: EventTemplate) {
	const relay = await Relay.connect(RELAY_URL)
	try {
		const event = finalizeEvent(template, hexToBytes(skHex))
		await relay.publish(event)
		return event
	} finally {
		relay.close()
	}
}

async function publishStorefrontPage(skHex: string, document: unknown, dTag = STOREFRONT_PAGE_D_TAG) {
	return publishRaw(skHex, {
		kind: STOREFRONT_PAGE_KIND,
		created_at: Math.floor(Date.now() / 1000),
		tags: [['d', dTag]],
		content: JSON.stringify(document),
	})
}

async function fetchStorefrontEvent(pubkey: string, dTag: string = STOREFRONT_PAGE_D_TAG) {
	const relay = await Relay.connect(RELAY_URL)
	try {
		return await new Promise<{ kind: number; pubkey: string; tags: string[][]; content: string } | null>((resolve) => {
			let latest: { kind: number; pubkey: string; tags: string[][]; content: string; created_at: number } | null = null
			const sub = relay.subscribe([{ kinds: [STOREFRONT_PAGE_KIND], authors: [pubkey], '#d': [dTag] }], {
				onevent(event) {
					if (!latest || event.created_at >= latest.created_at) latest = event
				},
				oneose() {
					sub.close()
					resolve(latest)
				},
			})
			setTimeout(() => {
				sub.close()
				resolve(latest)
			}, 8_000)
		})
	} finally {
		relay.close()
	}
}

async function fetchShareNote(pubkey: string, content: string) {
	const relay = await Relay.connect(RELAY_URL)
	try {
		return await new Promise<{ tags: string[][]; content: string } | null>((resolve) => {
			let found: { tags: string[][]; content: string } | null = null
			const sub = relay.subscribe([{ kinds: [1], authors: [pubkey], '#t': ['plebeian'] }], {
				onevent(event) {
					if (event.content === content) found = event
				},
				oneose() {
					sub.close()
					resolve(found)
				},
			})
			setTimeout(() => {
				sub.close()
				resolve(found)
			}, 8_000)
		})
	} finally {
		relay.close()
	}
}
