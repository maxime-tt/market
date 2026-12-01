/**
 * `AuctionBidPendingSurface.render.test.tsx` — the pending-bid contradiction and
 * the Lightning top-up, against the REAL controller.
 *
 * Two defects measured on the served host:
 *
 * - **T7:** the amount field was never empty (the floor was folded into it), the
 *   "dirty" test was therefore always true, and the retained value of a bid the
 *   chain had just admitted was re-judged against the floor that same bid had
 *   raised — producing `at-or-below-own-position` about a bid the chain took.
 * - **T6:** an empty wallet only failed the escrow lock. The bid now states the
 *   exact shortfall as a Lightning invoice at the escrow mint and resumes the
 *   submission when it is paid.
 *
 * The suite renders the real hook with React 19 (`createRoot` + `act`) on the
 * repo's headless DOM shim (there is no jsdom), and stubs only the seams: auth,
 * relays, the wallet manager, the escrow terms/assembly and the publish. The
 * amount/pending state machine and the top-up decision are NOT stubbed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Store } from '@tanstack/react-store'
import type { Event } from '@sdk/core/nostr-io'
import type { ArenaAuctionDetailModel, ArenaBidSubmissionState } from '@sdk/commerce/auctions/arena'

// =============================================================================
// Minimal DOM shim — `react-dom/client` needs a DOM to render into.
// Copied from `ArenaAuctionBidLoop.render.test.tsx` (the repo has no jsdom).
// =============================================================================

class FakeNode {
	nodeType: number
	childNodes: FakeNode[] = []
	parentNode: FakeNode | null = null
	constructor(nodeType: number) {
		this.nodeType = nodeType
	}
	appendChild(child: FakeNode) {
		if (child.parentNode) child.parentNode.childNodes.splice(child.parentNode.childNodes.indexOf(child), 1)
		this.childNodes.push(child)
		child.parentNode = this
		return child
	}
	insertBefore(child: FakeNode, ref: FakeNode | null) {
		const idx = ref ? this.childNodes.indexOf(ref) : -1
		if (idx >= 0) this.childNodes.splice(idx, 0, child)
		else this.childNodes.push(child)
		if (child.parentNode) child.parentNode.childNodes.splice(child.parentNode.childNodes.indexOf(child), 1)
		child.parentNode = this
		return child
	}
	removeChild(child: FakeNode) {
		const idx = this.childNodes.indexOf(child)
		if (idx >= 0) this.childNodes.splice(idx, 1)
		child.parentNode = null
		return child
	}
	contains(node: FakeNode): boolean {
		let cursor: FakeNode | null = node
		while (cursor) {
			if (cursor === this) return true
			cursor = cursor.parentNode
		}
		return false
	}
	addEventListener() {}
	removeEventListener() {}
}

class FakeElement extends FakeNode {
	tagName: string
	attributes: Record<string, string> = {}
	style: Record<string, string> = {}
	innerHTML = ''
	ownerDocument: FakeDocument
	constructor(tag: string, ownerDocument: FakeDocument) {
		super(1)
		this.tagName = tag.toUpperCase()
		this.ownerDocument = ownerDocument
	}
	setAttribute(key: string, value: string) {
		this.attributes[key] = value
	}
	removeAttribute(key: string) {
		delete this.attributes[key]
	}
	getAttribute(key: string) {
		return this.attributes[key] ?? null
	}
	set textContent(text: string) {
		for (const child of [...this.childNodes]) {
			if (child.nodeType === 3) this.removeChild(child)
		}
		if (text !== '') this.appendChild(this.ownerDocument.createTextNode(text))
	}
	get textContent(): string {
		return this.childNodes
			.map((child) => (child.nodeType === 3 ? (child as FakeTextNode).nodeValue : (child as FakeElement).textContent))
			.join('')
	}
}

class FakeTextNode extends FakeNode {
	nodeValue: string
	constructor(text: string) {
		super(3)
		this.nodeValue = text
	}
}

class FakeDocument extends FakeElement {
	documentElement!: FakeElement
	head!: FakeElement
	body!: FakeElement
	activeElement!: FakeElement
	implementation!: { hasFeature: () => boolean }
	defaultView: unknown
	constructor() {
		super('#document', null as unknown as FakeDocument)
		this.ownerDocument = this
	}
	createElement(tag: string) {
		return new FakeElement(tag, this)
	}
	createTextNode(text: string) {
		return new FakeTextNode(text)
	}
	createDocumentFragment() {
		return new FakeElement('#fragment', this)
	}
}

const shim = { document: null as unknown as FakeDocument, previous: {} as Record<string, unknown>, restore: () => {} }

const installHeadlessDom = (): void => {
	const doc = new FakeDocument()
	doc.documentElement = doc.createElement('html')
	doc.head = doc.createElement('head')
	doc.body = doc.createElement('body')
	doc.activeElement = doc.body
	doc.implementation = { hasFeature: () => true }
	doc.addEventListener = () => {}
	doc.removeEventListener = () => {}

	const win = {
		document: doc,
		navigator: { userAgent: 'bun-test', product: 'bun' },
		setTimeout,
		clearTimeout,
		requestAnimationFrame: (callback: () => void) => setTimeout(callback, 16),
		cancelAnimationFrame: () => {},
		addEventListener: () => {},
		removeEventListener: () => {},
		getComputedStyle: () => ({ getPropertyValue: () => '' }),
		location: { href: 'http://localhost/', hostname: 'localhost' },
		MutationObserver: class {
			observe() {}
			disconnect() {}
		},
		HTMLIFrameElement: class HTMLIFrameElement {},
		HTMLElement: class HTMLElement {},
		Element: FakeElement,
		Node: FakeNode,
	}
	doc.defaultView = win

	const globalsToSet: Record<string, unknown> = {
		document: doc,
		window: win,
		navigator: win.navigator,
		MutationObserver: win.MutationObserver,
		IS_REACT_ACT_ENVIRONMENT: true,
	}
	const previous: Record<string, unknown> = {}
	const globalScope = globalThis as Record<string, unknown>
	for (const [key, value] of Object.entries(globalsToSet)) {
		previous[key] = key in globalScope ? globalScope[key] : undefined
		globalScope[key] = value
	}
	shim.document = doc
	shim.previous = previous
	shim.restore = () => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete globalScope[key]
			else globalScope[key] = value
		}
	}
}

/** Every element below `node`, depth first. */
function elementsIn(node: FakeNode): FakeElement[] {
	const out: FakeElement[] = []
	for (const child of node.childNodes) {
		if (child instanceof FakeElement) out.push(child, ...elementsIn(child))
	}
	return out
}

/** The one input in the rendered panel (React sets its live props as properties). */
interface InputProps {
	placeholder?: string
	value?: string
	disabled?: boolean
}

function amountInput(): (FakeElement & InputProps) | null {
	return (elementsIn(container).find((el) => el.tagName === 'INPUT') as (FakeElement & InputProps) | undefined) ?? null
}

/** React may carry `disabled` as a property or an attribute; either is the fact. */
function inputDisabled(): boolean {
	const input = amountInput()
	return input !== null && (input.disabled === true || 'disabled' in input.attributes)
}

// =============================================================================
// Fixtures
// =============================================================================

const SELLER = 'seller-alice'
const BIDDER = 'be'.repeat(32)
const RELAY_A = 'wss://relay-a.test'
const NOW = 2000
const ROOT = 'ab'.repeat(32)
const BID_ID = 'c1'.repeat(32)
const ESCROW_LOCKTIME = 1_800_000_000
const MINT = 'http://127.0.0.1:3338'

function detail(over: Partial<ArenaAuctionDetailModel> = {}): ArenaAuctionDetailModel {
	return {
		coordinate: `1440:${SELLER}:lot-1`,
		seller: SELLER,
		d: 'lot-1',
		title: 'A handmade mug',
		imageUrl: null,
		startingBid: 1000,
		topBidTotal: null,
		bidCount: 0,
		bidsWithoutAmount: 0,
		endsAt: 4600,
		endSource: 'create-derived',
		createDerivedEndsAt: 4600,
		committedEndHeight: null,
		committedEndOrdinal: null,
		phase: 'open',
		verdict: null,
		verdictCount: 0,
		validatorCount: 0,
		divergent: false,
		relayCount: 2,
		description: null,
		media: [],
		minIncrement: 100,
		minIncrementBps: 200,
		mode: 'fixed',
		windowSec: null,
		durationSec: 3600,
		sellerWallet: null,
		v4vSplit: null,
		versions: 1,
		rootEventId: ROOT,
		canonicalEventId: ROOT,
		rootCreatedAt: 1000,
		bids: [],
		positions: [],
		receipts: [],
		refundsByBidder: {},
		refundsByBid: {},
		settleReceipt: null,
		createRefusal: null,
		acceptance: { accepted: true, acceptedHeight: 4210, admitEventId: 'admit-event-1' },
		bidRefusals: {},
		admissions: {},
		...over,
	}
}

const BID_ROW: ArenaAuctionDetailModel['bids'][number] = {
	eventId: BID_ID,
	bidder: BIDDER,
	createdAt: NOW,
	amount: 1000,
	relays: [RELAY_A],
}
const ADMISSION: ArenaAuctionDetailModel['admissions'][string] = {
	bidId: BID_ID,
	bidder: BIDDER,
	amount: 1000,
	position: 1000,
	highBid: 'high-1',
	height: 3490,
	blockHash: 'ab'.repeat(32),
	eventId: 'admit-1',
	validatorPubkey: 'v1',
}

/** What the read has delivered, as the lot host would project it. */
const readState: { over: Partial<ArenaAuctionDetailModel> } = { over: {} }

/** The wallet balance the escrow pre-check reads. */
const walletState: { manager: unknown; balances: Record<string, number> } = { manager: null, balances: {} }
/** Set when a test pays the invoice: only then does a balance read find the sats (a stale-store re-read must not). */
let invoicePaid = false

// =============================================================================
// The stubs at the seams (relays, wallet, escrow, publish)
// =============================================================================

const authStore = new Store({ isAuthenticated: true, user: { pubkey: BIDDER } })

const realAuth = await import('@platform/web/auth/authStore')
mock.module('@platform/web/auth/authStore', () => ({
	...realAuth,
	authStore,
	getActiveSignerCapability: () => ({
		pubkey: BIDDER,
		signEvent: async (template: Record<string, unknown>) => ({ ...template, pubkey: BIDDER, id: 'f'.repeat(64), sig: 's'.repeat(128) }),
	}),
}))

const realNostrIo = await import('@platform/web/sdkNostrIo')
mock.module('@platform/web/sdkNostrIo', () => ({
	...realNostrIo,
	webRelayPolicy: () => [RELAY_A],
	createWebNostrIo: () => ({
		publish: async (event: Event) => ({ id: event.id, acks: [{ url: RELAY_A, accepted: true }] }),
	}),
}))

const realWalletOps = await import('@platform/web/wallet/walletOps')
mock.module('@platform/web/wallet/walletOps', () => ({
	...realWalletOps,
	walletOps: {
		...realWalletOps.walletOps,
		ensureAuctionWalletKey: async () => {},
		getAuctionBidWalletSigner: () => null,
	},
}))

const realCashuStore = await import('@platform/web/wallet/cashuStore')
mock.module('@platform/web/wallet/cashuStore', () => ({
	...realCashuStore,
	cashuStore: { state: walletState },
	// The invoice being paid is simulated exactly as the deposit host observes
	// it: the balance at the escrow mint appears, then the submission resumes.
	cashuActions: {
		...realCashuStore.cashuActions,
		refreshBalances: async () => {
			if (invoicePaid) walletState.balances[MINT] = 1_000_000
		},
	},
}))

// The funding pre-check reads the committed terms and resolves the escrow mint
// before it decides whether a top-up is needed. Both answer at once here; the
// real reads are relay/mint round-trips this suite does not make.
const realParamsRead = await import('@platform/web/auctions/relay/arenaParamsRead')
mock.module('@platform/web/auctions/relay/arenaParamsRead', () => ({
	...realParamsRead,
	createWebArenaParamsRead: () => async () => ({
		params: {
			terms: {
				mint_url: MINT,
				keyset_id: 'keyset-1',
				group_key: '02' + 'ab'.repeat(32),
				keys: {},
				settlement_safety_sec: 900,
				bid_to_consensus_latency_sec: 15,
				min_window_sec: 30,
				max_window_sec: 3600,
				min_duration_sec: 60,
				max_duration_sec: 86400,
				max_proofs: 64,
				threshold: 3,
			},
		},
	}),
}))

const realChainMint = await import('@platform/web/chainMint')
mock.module('@platform/web/chainMint', () => ({
	...realChainMint,
	resolveEscrowMintUrl: async () => ({ ok: true, mintUrl: MINT, keysetId: 'keyset-1' }),
}))

// The escrow assembly and the publish are stubbed; the input/state machine and
// the top-up decision are the real code under test.
const presumedState: ArenaBidSubmissionState = {
	phase: 'presumed',
	amount: 1000,
	eventId: BID_ID,
	acceptedBy: [RELAY_A],
	totalRelays: 1,
}
const realSdkArena = await import('@sdk/commerce/auctions/arena')
mock.module('@sdk/commerce/auctions/arena', () => ({
	...realSdkArena,
	assembleArenaBidFunding: async () => ({ funding: { locktime: ESCROW_LOCKTIME }, fundingTerms: null }),
	publishArenaBid: async () => ({ state: presumedState, eventId: BID_ID }),
}))

mock.module('@platform/web/auctions/relay/arenaFreshAdmissions', () => ({
	readFreshArenaAdmissions: async () => [],
}))

const { useAuctionBidController } = await import('@platform/web/auctions/relay/AuctionBidHost')
const { ArenaBidPanel, isTerminalSubmission } = await import('@ui/auction/arena/bid-panel')

// =============================================================================
// The probe — the lot host's own projection shape
// =============================================================================

let latest: ReturnType<typeof useAuctionBidController> = null as unknown as ReturnType<typeof useAuctionBidController>

function LotHostLikeProbe() {
	const model = detail(readState.over)
	const bid = useAuctionBidController({ model, readStatus: 'settled', now: NOW, chainAdvancing: false, onRefresh: () => {} })
	latest = bid
	return React.createElement(ArenaBidPanel, {
		model,
		readStatus: 'settled',
		check: bid.check,
		blockedReason: bid.blockedReason,
		amountInput: bid.amountInput,
		prefill: bid.prefill,
		dirty: bid.dirty,
		onAmountChange: bid.onAmountChange,
		pending: bid.pending,
		submission: bid.submission,
		onSubmit: bid.onSubmit,
	})
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

let root: Root
let container: FakeElement

beforeAll(() => {
	installHeadlessDom()
})

afterAll(() => {
	shim.restore()
})

beforeEach(async () => {
	readState.over = {}
	walletState.balances = { [MINT]: 1_000_000 }
	container = shim.document.createElement('div')
	root = createRoot(container as unknown as HTMLElement)
	await act(async () => {
		root.render(React.createElement(LotHostLikeProbe))
	})
})

const unmount = async () => {
	await act(async () => {
		root.unmount()
	})
}

// =============================================================================
// T7 — the retained value is never re-judged
// =============================================================================

describe('T7 — a moving submission owns the amount field', () => {
	test('the field starts empty with the floor as its placeholder, and is not dirty', async () => {
		expect(latest.amountInput).toBe('')
		expect(latest.prefill).toBe('1000')
		expect(latest.dirty).toBe(false)
		expect(amountInput()?.attributes['placeholder']).toBe('1,000')
		// A controlled empty value is carried as the empty string, never the floor.
		expect(amountInput()?.value ?? amountInput()?.attributes['value']).toBe('')
		await unmount()
	})

	test('while the bid is submitted the input is inert and no floor/validation copy is shown', async () => {
		await act(async () => {
			latest.onAmountChange('1000')
			latest.onSubmit()
			await flush()
		})
		expect(['presumed', 'unconfirmed']).toContain(latest.submission.phase)
		// The ACK has landed, so `pending` is already false; the field must still be
		// inert because the submission is not terminal.
		expect(latest.pending).toBe(false)
		expect(isTerminalSubmission(latest.submission.phase)).toBe(false)
		expect(latest.dirty).toBe(false)
		expect(inputDisabled()).toBe(true)
		expect(container.textContent).not.toContain('must raise your position')
		expect(container.textContent).not.toContain('Bids add to your position')

		// The read delivers the bid and the floor moves above it, while the chain
		// has not admitted it yet: the retained 1000 is now at-or-below the 1020
		// floor. That contradiction must not be painted.
		readState.over = { bids: [BID_ROW], positions: [{ bidder: BIDDER, total: 1000 }], topBidTotal: 1000, bidCount: 1 }
		await act(async () => {
			root.render(React.createElement(LotHostLikeProbe))
		})
		expect(latest.submission.phase).toBe('seen')
		expect(latest.check?.allowed).toBe(false)
		expect(latest.dirty).toBe(false)
		expect(container.textContent).not.toContain('must raise your position')
		expect(container.textContent).not.toContain('Bids add to your position')
		await unmount()
	})

	test('after admission the input is cleared to the new floor and the bid is not re-judged', async () => {
		await act(async () => {
			latest.onAmountChange('1000')
			latest.onSubmit()
			await flush()
		})
		readState.over = {
			bids: [BID_ROW],
			positions: [{ bidder: BIDDER, total: 1000 }],
			topBidTotal: 1000,
			bidCount: 1,
		}
		await act(async () => {
			root.render(React.createElement(LotHostLikeProbe))
		})
		expect(latest.submission.phase).toBe('seen')

		readState.over = {
			bids: [BID_ROW],
			positions: [{ bidder: BIDDER, total: 1000 }],
			topBidTotal: 1000,
			bidCount: 1,
			admissions: { [BID_ID]: ADMISSION },
		}
		await act(async () => {
			root.render(React.createElement(LotHostLikeProbe))
			await flush()
		})
		expect(latest.submission.phase).toBe('admitted')
		// The retained 1000 was replaced: the post-bid floor (1020) is the prefill,
		// and the check on it is allowed, so nothing claims a contradiction.
		expect(latest.amountInput).toBe('')
		expect(latest.prefill).toBe('1020')
		expect(latest.dirty).toBe(true)
		expect(latest.check?.allowed).toBe(true)
		expect(container.textContent).not.toContain('must raise your position')
		expect(container.textContent).toContain('Bids add to your position. Yours is 1,000 sats')
		// Editing is possible again only now that the submission is terminal.
		expect(inputDisabled()).toBe(false)
		await unmount()
	})

	test('a genuinely dirty, too-low value still shows the floor message', async () => {
		readState.over = { bids: [BID_ROW], positions: [{ bidder: BIDDER, total: 1000 }], topBidTotal: 1000, bidCount: 1 }
		await act(async () => {
			root.render(React.createElement(LotHostLikeProbe))
			latest.onAmountChange('1000')
			await flush()
		})
		expect(latest.dirty).toBe(true)
		expect(latest.check?.allowed).toBe(false)
		expect(container.textContent).toContain('Bids add to your position. Yours is 1,000 sats')
		expect(container.textContent).toContain('Your bid must raise your position above the 1,000 sats you already hold.')
		await unmount()
	})
})

// =============================================================================
// T6 — the shortfall becomes a Lightning invoice, and paying it resumes the bid
// =============================================================================

describe('T6 — an empty wallet opens the Lightning top-up for the exact shortfall', () => {
	test('submitting a bid the escrow mint cannot cover opens the deposit host, not a lock', async () => {
		walletState.balances = {}
		await act(async () => {
			latest.onSubmit()
			await flush()
			await flush()
		})
		const props = (latest.depositModal as React.ReactElement<Record<string, unknown>>).props
		expect(props.open).toBe(true)
		expect(props.initialAmount).toBe(1000)
		expect(props.preferredMint).toBe(MINT)
		expect(props.allowedMints).toEqual([MINT])
		expect(props.includeFeePadding).toBe(false)
		expect(props.variant).toBe('bid')
		// The bid did not proceed: nothing is locking and nothing was published.
		expect(latest.submission.phase).toBe('idle')
		await unmount()
	})

	test('the invoice is the exact shortfall, not the whole delta', async () => {
		// The wallet already holds 400 of the 1000-sat delta; only the remaining
		// 600 may be invoiced.
		walletState.balances = { [MINT]: 400 }
		await act(async () => {
			latest.onAmountChange('1000')
			latest.onSubmit()
			await flush()
			await flush()
		})
		const props = (latest.depositModal as React.ReactElement<Record<string, unknown>>).props
		expect(props.open).toBe(true)
		expect(props.initialAmount).toBe(600)
		await unmount()
	})

	test('paying the invoice resumes the same bid without a reload', async () => {
		walletState.balances = {}
		await act(async () => {
			latest.onAmountChange('1000')
			latest.onSubmit()
			await flush()
			await flush()
		})
		expect((latest.depositModal as React.ReactElement<Record<string, unknown>>).props.open).toBe(true)

		// The deposit host calls `onSuccess` when the mint issues the ecash; the
		// mock's `refreshBalances` puts the shortfall at the escrow mint.
		const onSuccess = (latest.depositModal as React.ReactElement<Record<string, unknown>>).props.onSuccess as () => void
		invoicePaid = true
		await act(async () => {
			onSuccess()
			await flush()
			await flush()
		})
		expect(['presumed', 'unconfirmed']).toContain(latest.submission.phase)
		expect((latest.depositModal as React.ReactElement<Record<string, unknown>>).props.open).toBe(false)
		invoicePaid = false
		await unmount()
	})

	test('a stale empty store that the balance read fills spends the ecash, with no invoice (ADR-0065)', async () => {
		walletState.balances = {}
		invoicePaid = true
		await act(async () => {
			latest.onAmountChange('1000')
			latest.onSubmit()
			await flush()
			await flush()
		})
		expect((latest.depositModal as React.ReactElement<Record<string, unknown>>).props.open).toBe(false)
		expect(['presumed', 'unconfirmed']).toContain(latest.submission.phase)
		invoicePaid = false
		await unmount()
	})

	test('closing the invoice unpaid leaves the bid idle and offers no false failure', async () => {
		walletState.balances = {}
		await act(async () => {
			latest.onSubmit()
			await flush()
			await flush()
		})
		const onClose = (latest.depositModal as React.ReactElement<Record<string, unknown>>).props.onClose as () => void
		await act(async () => {
			onClose()
			await flush()
		})
		expect((latest.depositModal as React.ReactElement<Record<string, unknown>>).props.open).toBe(false)
		expect(latest.submission.phase).toBe('idle')
		await unmount()
	})
})
