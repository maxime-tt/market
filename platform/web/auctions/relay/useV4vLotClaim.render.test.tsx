/**
 * `useV4vLotClaim.render.test.tsx` — the lot wiring, against a fake claim host.
 *
 * What this pins, and why it needs a DOM: the hook's contract is "one
 * `discover()` per (lot, key), only for a recipient", and its claim contract is
 * "one `claim()` per enabled press, the outcome rendered, no retry after a
 * terminal one". Both are observable only through a rendered panel plus call
 * counts, so the panel is the real `ui/` component and the hook is the real
 * wiring; the claim host and the mint are the only doubles, so no relay and no
 * mint is touched.
 *
 * The DOM is installed from happy-dom **before** `react-dom` is evaluated (the
 * pattern `platform/web/auctions/AuctionWonModal.test.tsx` uses; there is no
 * jsdom). Modules that read the globals at load are therefore dynamically
 * imported inside `beforeAll`.
 *
 * Pubkeys are built from repeated short literals on purpose: a 64-hex literal in
 * a test file is indistinguishable from a key to the pre-commit scanner.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { createElement, type ReactElement } from 'react'
import type * as ReactModule from 'react'
import type * as ReactDomClientModule from 'react-dom/client'
import type * as V4vClaimViewModule from '@ui/auction/v4v-claim-view'
import type * as UseV4vLotClaimModule from './useV4vLotClaim'
import type * as UseV4vClaimModule from '@platform/web/wallet/useV4vClaim'
import type { Root } from 'react-dom/client'
import type { ArenaAuctionView, ArenaCreateV4vSplitRow } from '@sdk/commerce/auctions/arena'
import type { V4vClaimDiscoveryResult } from '@sdk/commerce/auctions/arena/v4vClaimDiscovery'
import type { V4vClaimDiscoveryOutcome, V4vClaimHost, V4vClaimHostDeps, V4vClaimResult } from '@platform/web/wallet/useV4vClaim'
import type { V4vLotClaimDeps } from './useV4vLotClaim'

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

// Loaded after the DOM exists (`react-dom` captures the globals at load).
let useV4vLotClaim: (typeof UseV4vLotClaimModule)['useV4vLotClaim']
let V4vClaimPanel: (typeof V4vClaimViewModule)['V4vClaimPanel']
let v4vClaimOutcomeMessage: (typeof UseV4vClaimModule)['v4vClaimOutcomeMessage']
let act: (typeof ReactModule)['act']
let createRoot: (typeof ReactDomClientModule)['createRoot']
beforeAll(async () => {
	;({ useV4vLotClaim } = await import('./useV4vLotClaim'))
	;({ v4vClaimOutcomeMessage } = await import('@platform/web/wallet/useV4vClaim'))
	;({ V4vClaimPanel } = await import('@ui/auction/v4v-claim-view'))
	;({ act } = await import('react'))
	;({ createRoot } = await import('react-dom/client'))
})

// ---------------------------------------------------------------------------
// The lot, the viewer, and the doubles
// ---------------------------------------------------------------------------

const COORDINATE = '1440:seller-one:lot-1'
const ROOT_EVENT_ID = 'root-event-1'
const MINT = 'https://mint.example'
const VIEWER_XONLY = 'ab'.repeat(32)
/** The wallet's own key: compressed, real parity. */
const VIEWER_KEY = `02${VIEWER_XONLY}`
const OTHER_XONLY = 'cd'.repeat(32)
const SPENDING_KEY = '11'.repeat(32)
const CLAIM_AMOUNT = 250

function row(recipientPubkey: string): ArenaCreateV4vSplitRow {
	return { role: 'v4v', recipientPubkey, allocationBps: 250 }
}

/**
 * A structural double of the lot read's view: the hook reads only these four
 * facts (identity, the committed split, and the settle receipt's outputs), so
 * building the other thirty fields would assert nothing.
 */
function makeView(split: readonly ArenaCreateV4vSplitRow[] | null): ArenaAuctionView {
	return {
		coordinate: COORDINATE,
		rootEventId: ROOT_EVENT_ID,
		content: { v4vSplit: split } as ArenaAuctionView['content'],
		settleReceipt: null,
	} as unknown as ArenaAuctionView
}

function discovery(moves: number): V4vClaimDiscoveryResult {
	return {
		coordinate: COORDINATE,
		recipientLockPubkey: VIEWER_XONLY,
		bidIds: moves > 0 ? ['bid-1'] : [],
		moves:
			moves > 0
				? [
						{
							moveKey: `bid-1\u0000settle`,
							bidId: 'bid-1',
							outcome: 'settle',
							carrierEventId: 'carrier-1',
							legs: [],
							total: moves,
						},
					]
				: [],
		refusals: [],
		total: moves,
	}
}

interface Counters {
	discover: number
	claim: number
}

/** A fake host: `discover()` answers what the lot read found, `claim()` the scripted outcome. */
function fakeHost(counters: Counters, found: V4vClaimDiscoveryOutcome, result: V4vClaimResult): (deps: V4vClaimHostDeps) => V4vClaimHost {
	return () => ({
		async discover() {
			counters.discover += 1
			return found
		},
		async claim() {
			counters.claim += 1
			return result
		},
	})
}

/** The real receive path is never reached: the fake host scripts the money outcome. */
function depsFor(
	counters: Counters,
	found: V4vClaimDiscoveryOutcome,
	result: V4vClaimResult,
	keys: { lock: string | null; spending?: string | null },
): V4vLotClaimDeps {
	return {
		getLockPubkey: () => keys.lock,
		getSpendingKey: () => keys.spending ?? SPENDING_KEY,
		resolveMintUrl: async () => ({ ok: true, mintUrl: MINT }),
		createHost: fakeHost(counters, found, result),
	}
}

const claimed: V4vClaimResult = { status: 'claimed', amount: CLAIM_AMOUNT, mintUrl: MINT, moveKeys: [], refusals: [] }
const noLegs: V4vClaimResult = { status: 'no-legs', coordinate: COORDINATE, refusals: [] }
const mintUnreachable: V4vClaimResult = { status: 'mint-unreachable', reason: 'connection refused', mintUrl: MINT }
const receiveRefused: V4vClaimResult = { status: 'receive-refused', reason: 'proofs are already spent', mintUrl: MINT, moveKeys: [] }

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let root: Root | null = null
let container: HTMLElement | null = null

function Harness({ view, deps }: { view: ArenaAuctionView | null; deps: V4vLotClaimDeps }) {
	return createElement(V4vClaimPanel, useV4vLotClaim(view, deps))
}

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve()
		await Promise.resolve()
	})
}

async function mount(view: ArenaAuctionView | null, deps: V4vLotClaimDeps): Promise<void> {
	container = document.createElement('div')
	document.body.appendChild(container)
	await act(async () => {
		root = createRoot(container as HTMLElement)
		root.render(createElement(Harness, { view, deps }) as ReactElement)
	})
	await flush()
}

afterEach(async () => {
	if (root) await act(async () => root?.unmount())
	root = null
	container?.remove()
	container = null
})

function claimButton(): HTMLButtonElement {
	const buttons = [...(container?.querySelectorAll('button') ?? [])]
	const match = buttons.find((button) => button.textContent?.includes('Claim'))
	if (!match) throw new Error('no Claim button rendered')
	return match
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useV4vLotClaim — the recipient gate and the one read', () => {
	test('a recipient reads the carriers once, even when the view object is rebuilt', async () => {
		const counters: Counters = { discover: 0, claim: 0 }
		const found: V4vClaimDiscoveryOutcome = { status: 'discovered', discovery: discovery(CLAIM_AMOUNT) }
		const deps = depsFor(counters, found, claimed, { lock: VIEWER_KEY })

		await mount(makeView([row(`02${VIEWER_XONLY}`)]), deps)
		expect(counters.discover).toBe(1)
		expect(container?.textContent).toContain(`${CLAIM_AMOUNT} sats`)
		expect(claimButton().disabled).toBe(false)

		// A relay event rebuilds the view every progress tick; that must not re-read.
		await act(async () => {
			root?.render(createElement(Harness, { view: makeView([row(`02${VIEWER_XONLY}`)]), deps }) as ReactElement)
		})
		await flush()
		expect(counters.discover).toBe(1)
	})

	test('a non-recipient never reads, and the panel renders nothing', async () => {
		const counters: Counters = { discover: 0, claim: 0 }
		const found: V4vClaimDiscoveryOutcome = { status: 'discovered', discovery: discovery(CLAIM_AMOUNT) }
		const deps = depsFor(counters, found, claimed, { lock: VIEWER_KEY })

		await mount(makeView([row(OTHER_XONLY)]), deps)
		expect(counters.discover).toBe(0)
		expect(container?.innerHTML).toBe('')
	})

	test('a viewer with no wallet key never reads, and the panel renders nothing', async () => {
		const counters: Counters = { discover: 0, claim: 0 }
		const found: V4vClaimDiscoveryOutcome = { status: 'discovered', discovery: discovery(CLAIM_AMOUNT) }
		const deps = depsFor(counters, found, claimed, { lock: null })

		await mount(makeView([row(`02${VIEWER_XONLY}`)]), deps)
		expect(counters.discover).toBe(0)
		expect(container?.innerHTML).toBe('')
	})

	test('a lot with no split never reads, and the panel renders nothing', async () => {
		const counters: Counters = { discover: 0, claim: 0 }
		const found: V4vClaimDiscoveryOutcome = { status: 'discovered', discovery: discovery(CLAIM_AMOUNT) }
		const deps = depsFor(counters, found, claimed, { lock: VIEWER_KEY })

		await mount(makeView(null), deps)
		expect(counters.discover).toBe(0)
		expect(container?.innerHTML).toBe('')
	})
})

describe('useV4vLotClaim — the claim, once, and its outcome', () => {
	const cases: Array<{ name: string; result: V4vClaimResult; terminal: boolean }> = [
		{ name: 'claimed', result: claimed, terminal: true },
		{ name: 'no-legs', result: noLegs, terminal: false },
		{ name: 'mint-unreachable', result: mintUnreachable, terminal: false },
		{ name: 'receive-refused', result: receiveRefused, terminal: true },
	]

	for (const item of cases) {
		test(`${item.name}: the Claim action calls claim() once and renders the canonical outcome`, async () => {
			const counters: Counters = { discover: 0, claim: 0 }
			const found: V4vClaimDiscoveryOutcome = { status: 'discovered', discovery: discovery(CLAIM_AMOUNT) }
			const deps = depsFor(counters, found, item.result, { lock: VIEWER_KEY })

			await mount(makeView([row(VIEWER_KEY)]), deps)
			await act(async () => claimButton().click())
			await flush()

			expect(counters.claim).toBe(1)
			expect(container?.textContent).toContain(v4vClaimOutcomeMessage(item.result))
			expect(claimButton().disabled).toBe(item.terminal)
		})
	}

	test('after a claimed outcome the button is disabled and a second press is not a second claim', async () => {
		const counters: Counters = { discover: 0, claim: 0 }
		const found: V4vClaimDiscoveryOutcome = { status: 'discovered', discovery: discovery(CLAIM_AMOUNT) }
		const deps = depsFor(counters, found, claimed, { lock: VIEWER_KEY })

		await mount(makeView([row(VIEWER_KEY)]), deps)
		await act(async () => claimButton().click())
		await flush()
		expect(counters.claim).toBe(1)

		await act(async () => claimButton().click())
		await flush()
		expect(counters.claim).toBe(1)
		expect(claimButton().disabled).toBe(true)
	})

	test('nothing to claim yet: the carriers were read, hold no share, and the panel says so', async () => {
		const counters: Counters = { discover: 0, claim: 0 }
		const found: V4vClaimDiscoveryOutcome = { status: 'discovered', discovery: discovery(0) }
		const deps = depsFor(counters, found, noLegs, { lock: VIEWER_KEY })

		await mount(makeView([row(VIEWER_KEY)]), deps)
		expect(counters.discover).toBe(1)
		expect(container?.textContent).toContain('Nothing to claim yet')
		// The affordance stays usable: a courier that publishes later is a retry, not a verdict.
		expect(claimButton().disabled).toBe(false)
	})

	test('a mint that cannot be established builds no host: canonical copy, nothing read, nothing claimable', async () => {
		const counters: Counters = { discover: 0, claim: 0 }
		const found: V4vClaimDiscoveryOutcome = { status: 'discovered', discovery: discovery(CLAIM_AMOUNT) }
		const deps: V4vLotClaimDeps = {
			getLockPubkey: () => VIEWER_KEY,
			getSpendingKey: () => SPENDING_KEY,
			resolveMintUrl: async () => ({ ok: false, message: 'no reachable origin' }),
			createHost: fakeHost(counters, found, claimed),
		}

		await mount(makeView([row(VIEWER_KEY)]), deps)
		expect(counters.discover).toBe(0)
		expect(container?.textContent).toContain('This share cannot be claimed right now.')
		expect(container?.textContent).toContain(
			v4vClaimOutcomeMessage({ status: 'mint-unreachable', reason: 'no reachable origin', mintUrl: '' }),
		)
		expect(claimButton().disabled).toBe(true)
	})
})
