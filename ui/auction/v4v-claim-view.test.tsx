/**
 * `v4v-claim-view.test.tsx` — the recipient's claim panel, rendered for real.
 *
 * The panel is props-only, so a click is the only thing that needs a DOM. It is
 * installed from happy-dom before `react-dom` is evaluated (the pattern
 * `platform/web/auctions/AuctionWonModal.test.tsx` uses; there is no jsdom).
 *
 * The assertions pin the four user-visible promises: the owed figure and a
 * Claim affordance for a recipient, "Nothing to claim yet" when no carrier holds
 * a share, the canonical outcome copy with the button disabled once the attempt
 * is terminal, and **no markup at all** for a viewer that is not a recipient.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { createElement, type ReactElement } from 'react'
import type * as ReactModule from 'react'
import type * as ReactDomClientModule from 'react-dom/client'
import type * as V4vClaimViewModule from './v4v-claim-view'
import type { Root } from 'react-dom/client'
import type { V4vClaimPanelProps } from './v4v-claim-view'

// ---------------------------------------------------------------------------
// A DOM for this file — installed before any DOM-touching module is imported
// ---------------------------------------------------------------------------

interface HappyWindow {
	document: Document
}

/** happy-dom is in the lockfile as the `@tiptap/html` peer; it is not a direct dependency. */
const HAPPY_DOM = 'happy-dom'

const { Window } = (await import(HAPPY_DOM)) as { Window: new (options: { url: string }) => HappyWindow }

const happyWindow = new Window({ url: 'http://localhost/' })
const globals = globalThis as Record<string, unknown>
const installedGlobals: string[] = []

globals.IS_REACT_ACT_ENVIRONMENT = true

for (const key of Object.getOwnPropertyNames(happyWindow)) {
	if (key in globalThis) continue
	try {
		Object.defineProperty(globalThis, key, {
			value: Reflect.get(happyWindow, key),
			configurable: true,
			writable: true,
		})
		installedGlobals.push(key)
	} catch {
		// A window property Bun already owns (timers, fetch, …) stays Bun's.
	}
}

afterAll(() => {
	for (const key of installedGlobals) delete globals[key]
	delete globals.IS_REACT_ACT_ENVIRONMENT
})

// Imported after the DOM exists (`react-dom` captures the globals at load).
let V4vClaimPanel: (typeof V4vClaimViewModule)['V4vClaimPanel']
let act: (typeof ReactModule)['act']
let createRoot: (typeof ReactDomClientModule)['createRoot']
beforeAll(async () => {
	;({ V4vClaimPanel } = await import('./v4v-claim-view'))
	;({ act } = await import('react'))
	;({ createRoot } = await import('react-dom/client'))
})

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let root: Root | null = null
let container: HTMLElement | null = null

async function mount(props: V4vClaimPanelProps): Promise<void> {
	container = document.createElement('div')
	document.body.appendChild(container)
	await act(async () => {
		root = createRoot(container as HTMLElement)
		root.render(createElement(V4vClaimPanel, props) as ReactElement)
	})
}

afterEach(async () => {
	if (root) await act(async () => root?.unmount())
	root = null
	container?.remove()
	container = null
})

const baseProps: V4vClaimPanelProps = {
	recipient: true,
	state: 'claimable',
	amount: 250,
	claiming: false,
	canClaim: true,
	outcome: null,
	onClaim: () => {},
}

function claimButton(): HTMLButtonElement {
	const buttons = [...(container?.querySelectorAll('button') ?? [])]
	const match = buttons.find((button) => button.textContent?.includes('Claim'))
	if (!match) throw new Error('no Claim button rendered')
	return match
}

describe('V4vClaimPanel', () => {
	test('shows the owed amount and an enabled Claim affordance for a recipient', async () => {
		await mount(baseProps)

		expect(container?.querySelector('[data-slot="v4v-claim-panel"]')).not.toBeNull()
		expect(container?.querySelector('[data-slot="v4v-claim-amount"]')?.textContent).toContain('250 sats')
		expect(claimButton().disabled).toBe(false)
		expect(claimButton().textContent).toContain('Claim 250 sats')
	})

	test('clicking Claim runs the one callback', async () => {
		const calls: number[] = []
		await mount({ ...baseProps, onClaim: () => calls.push(calls.length + 1) })

		await act(async () => claimButton().click())

		expect(calls).toHaveLength(1)
	})

	test('states "Nothing to claim yet" when no carrier holds a share', async () => {
		await mount({ ...baseProps, state: 'nothing', amount: null })

		expect(container?.textContent).toContain('Nothing to claim yet')
		expect(container?.querySelector('[data-slot="v4v-claim-amount"]')).toBeNull()
	})

	test('a terminal outcome is shown and the Claim button is disabled', async () => {
		const calls: number[] = []
		await mount({
			...baseProps,
			canClaim: false,
			outcome: { message: 'Claimed 250 sats to your wallet.', tone: 'success' },
			onClaim: () => calls.push(calls.length + 1),
		})

		expect(container?.textContent).toContain('Claimed 250 sats to your wallet.')
		expect(claimButton().disabled).toBe(true)
		await act(async () => claimButton().click())
		expect(calls).toHaveLength(0)
	})

	test('a claim in flight disables the button and says so', async () => {
		await mount({ ...baseProps, claiming: true, canClaim: false })

		expect(claimButton().disabled).toBe(true)
		expect(claimButton().textContent).toContain('Claiming…')
	})

	test('says the share cannot be claimed when the host could not establish the mint', async () => {
		await mount({ ...baseProps, state: 'unavailable', amount: null, canClaim: false })

		expect(container?.textContent).toContain('This share cannot be claimed right now.')
		expect(claimButton().disabled).toBe(true)
	})

	test('renders nothing at all for a non-recipient', async () => {
		await mount({ ...baseProps, recipient: false, canClaim: false })

		expect(container?.childNodes.length).toBe(0)
		expect(container?.innerHTML).toBe('')
	})
})
