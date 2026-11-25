/**
 * `auctionWinPromptState.test.ts` — the per-win prompt memory.
 *
 * What is pinned: a dismissed win is suppressed (the modal never returns) and
 * becomes a reminder; a claimed win is suppressed but is NOT a reminder; a
 * read that stops naming the bidder the winner forgets the entry; retaining a
 * bidder narrows the reactive view without deleting another bidder's durable
 * entries; and the payload survives a reload through `localStorage`.
 *
 * Each case imports the module with a fresh cache key (`?case=N`), because the
 * store and its maps are module-scoped and hydrate from storage at load — that
 * is exactly the reload path being tested. A memory `localStorage` is installed
 * on `globalThis.window` before those imports, so the module's SSR guard sees a
 * browser.
 */
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import type { AuctionWonPayload } from '@sdk/commerce/auctions/arena'
import type * as AuctionWinPromptStateModule from './auctionWinPromptState'

const items = new Map<string, string>()

const memoryStorage = {
	getItem: (key: string): string | null => items.get(key) ?? null,
	setItem: (key: string, value: string): void => {
		items.set(key, value)
	},
	removeItem: (key: string): void => {
		items.delete(key)
	},
	clear: (): void => {
		items.clear()
	},
	key: (index: number): string | null => [...items.keys()][index] ?? null,
	get length(): number {
		return items.size
	},
}

const hadWindow = 'window' in globalThis
Object.defineProperty(globalThis, 'window', {
	value: { localStorage: memoryStorage },
	configurable: true,
	writable: true,
})

afterAll(() => {
	if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
})

let caseId = 0
/** A fresh module instance: its own maps, hydrated from the current memory storage. */
function loadFresh(): Promise<typeof AuctionWinPromptStateModule> {
	caseId += 1
	return import(`./auctionWinPromptState?case=${caseId}`) as Promise<typeof AuctionWinPromptStateModule>
}

const STORAGE_KEY = 'auction_win_prompts_v1'

const BIDDER = 'bidder-me'
const OTHER_BIDDER = 'bidder-other'

function win(over: Partial<AuctionWonPayload> = {}): AuctionWonPayload {
	return {
		bidderPubkey: BIDDER,
		auctionRootEventId: 'root-1',
		bidEventId: 'bid-1',
		verdictEventId: 'verdict-1',
		bidAmount: 5000,
		lotD: 'lot-1',
		lotSeller: 'seller-1',
		...over,
	}
}

/** The persisted entries, as an object — the map order is irrelevant to these assertions. */
function persisted(): readonly { win: AuctionWonPayload; status: string }[] {
	const raw = items.get(STORAGE_KEY)
	return raw ? (JSON.parse(raw) as { win: AuctionWonPayload; status: string }[]) : []
}

beforeEach(() => {
	items.clear()
})

describe('markAuctionWinDismissed', () => {
	test('suppresses the win and leaves one reminder for that bidder', async () => {
		const state = await loadFresh()
		const won = win()

		state.markAuctionWinDismissed(won)

		expect(state.isAuctionWinSuppressed(won)).toBe(true)
		expect(state.auctionWinRemindersFor(state.auctionWinPromptStore.state, BIDDER)).toEqual([{ win: won, status: 'reminder' }])
		expect(state.auctionWinRemindersFor(state.auctionWinPromptStore.state, OTHER_BIDDER)).toEqual([])
		expect(persisted()).toEqual([{ win: won, status: 'reminder' }])
	})
})

describe('markAuctionWinClaimed', () => {
	test('suppresses the win but never shows a reminder', async () => {
		const state = await loadFresh()
		const won = win()

		state.markAuctionWinClaimed(won)

		expect(state.isAuctionWinSuppressed(won)).toBe(true)
		expect(state.auctionWinRemindersFor(state.auctionWinPromptStore.state, BIDDER)).toEqual([])
		expect(persisted()).toEqual([{ win: won, status: 'claimed' }])
	})

	test('a later dismissal cannot downgrade a claim back to a reminder', async () => {
		const state = await loadFresh()
		const won = win()

		state.markAuctionWinClaimed(won)
		state.markAuctionWinDismissed(won)

		expect(persisted()).toEqual([{ win: won, status: 'claimed' }])
		expect(state.auctionWinRemindersFor(state.auctionWinPromptStore.state, BIDDER)).toEqual([])
	})
})

describe('refreshAuctionWinPromptPayload', () => {
	test('keeps a dismissed reminder claimable once the read states the amount', async () => {
		const state = await loadFresh()
		const beforeRead = win({ bidAmount: null })
		const afterRead = win({ bidAmount: 4200 })

		state.markAuctionWinDismissed(beforeRead)
		state.refreshAuctionWinPromptPayload(afterRead)

		expect(state.auctionWinPromptStore.state.entries).toEqual([{ win: afterRead, status: 'reminder' }])
		expect(persisted()).toEqual([{ win: afterRead, status: 'reminder' }])
	})

	test('does not touch a claimed entry', async () => {
		const state = await loadFresh()
		const won = win()

		state.markAuctionWinClaimed(won)
		state.refreshAuctionWinPromptPayload(win({ bidAmount: 4200 }))

		expect(persisted()).toEqual([{ win: won, status: 'claimed' }])
	})
})

describe('forgetAuctionWinPromptsForAuction', () => {
	test('removes the entry for that lot, and only that lot', async () => {
		const state = await loadFresh()
		const first = win()
		const second = win({ auctionRootEventId: 'root-2', lotD: 'lot-2' })

		state.markAuctionWinDismissed(first)
		state.markAuctionWinDismissed(second)
		state.forgetAuctionWinPromptsForAuction('root-1')

		expect(state.isAuctionWinSuppressed(first)).toBe(false)
		expect(state.isAuctionWinSuppressed(second)).toBe(true)
		expect(state.auctionWinRemindersFor(state.auctionWinPromptStore.state, BIDDER).map((entry) => entry.win.lotD)).toEqual(['lot-2'])
		expect(persisted().map((entry) => entry.win.lotD)).toEqual(['lot-2'])
	})

	test('with a bidder, only that bidder’s entry for the lot is removed', async () => {
		const state = await loadFresh()
		const mine = win()
		const other = win({ bidderPubkey: OTHER_BIDDER })

		state.markAuctionWinDismissed(mine)
		state.markAuctionWinDismissed(other)
		state.forgetAuctionWinPromptsForAuction('root-1', OTHER_BIDDER)

		expect(state.isAuctionWinSuppressed(mine)).toBe(true)
		expect(state.isAuctionWinSuppressed(other)).toBe(false)
	})
})

describe('retainAuctionWinPromptsForBidder', () => {
	test('narrows the reactive view to one bidder while keeping the other persisted', async () => {
		const state = await loadFresh()
		const mine = win()
		const other = win({ bidderPubkey: OTHER_BIDDER, auctionRootEventId: 'root-2' })

		state.markAuctionWinDismissed(mine)
		state.markAuctionWinDismissed(other)
		state.retainAuctionWinPromptsForBidder(OTHER_BIDDER)

		expect(state.auctionWinPromptStore.state.entries.map((entry) => entry.win.bidderPubkey)).toEqual([OTHER_BIDDER])
		// The view is filtered; the durable record still holds both bidders.
		expect(persisted()).toHaveLength(2)

		state.retainAuctionWinPromptsForBidder(BIDDER)
		expect(state.auctionWinPromptStore.state.entries.map((entry) => entry.win.bidderPubkey)).toEqual([BIDDER])
	})
})

describe('persistence', () => {
	test('the payload round-trips through storage into a fresh module instance', async () => {
		const first = await loadFresh()
		const won = win()

		first.markAuctionWinDismissed(won)

		const reloaded = await loadFresh()
		expect(reloaded.isAuctionWinSuppressed(won)).toBe(true)
		expect(reloaded.auctionWinRemindersFor(reloaded.auctionWinPromptStore.state, BIDDER)).toEqual([{ win: won, status: 'reminder' }])
	})

	test('a malformed record is dropped instead of resurrecting a prompt', async () => {
		items.set(STORAGE_KEY, JSON.stringify([{ win: { auctionRootEventId: 'root-1' }, status: 'reminder' }]))

		const reloaded = await loadFresh()

		expect(reloaded.auctionWinPromptStore.state.entries).toEqual([])
		expect(reloaded.isAuctionWinSuppressed(win())).toBe(false)
	})
})
