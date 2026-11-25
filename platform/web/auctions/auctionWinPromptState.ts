/**
 * `auctionWinPromptState.ts` — the per-win memory that stops the "you won"
 * modal from returning after the winner has seen it.
 *
 * The notification queue de-duplicates a win while it is **queued**, but a
 * dismissed win leaves the queue, so the monitor's next pass would enqueue it
 * again. This module is the durable answer: once a win has been dismissed it is
 * recorded as a `reminder` (the floating prompt, not the modal), and once the
 * claim form has been submitted it is recorded as `claimed`. The monitor asks
 * {@link isAuctionWinSuppressed} before it queues, so neither state ever shows
 * the modal again.
 *
 * Entries are keyed by `${auctionRootEventId}:${bidderPubkey}` — the same
 * composite the queue's notification id uses — and persisted to `localStorage`
 * so a reload cannot resurrect the modal. The reactive store only exposes the
 * signed-in bidder's entries: `retainAuctionWinPromptsForBidder` narrows the
 * view without deleting another bidder's durable entries, so switching back
 * restores their reminder.
 *
 * SSR-safe: with no `window`, nothing is read and nothing is written.
 */
import { Store, useStore } from '@tanstack/react-store'
import type { AuctionWonPayload } from '@sdk/commerce/auctions/arena'

/** The dedicated localStorage slot. Bump the version when the shape changes. */
export const AUCTION_WIN_PROMPT_STORAGE_KEY = 'auction_win_prompts_v1'

export type AuctionWinPromptStatus = 'reminder' | 'claimed'

/** One win's prompt state. `reminder` shows the floating button; `claimed` shows nothing. */
export interface AuctionWinPromptEntry {
	readonly win: AuctionWonPayload
	readonly status: AuctionWinPromptStatus
}

export interface AuctionWinPromptState {
	readonly entries: readonly AuctionWinPromptEntry[]
}

/** The canonical, bidder-unfiltered entries. The store holds the visible view. */
const allEntries = new Map<string, AuctionWinPromptEntry>()
/** The bidder whose entries the reactive store exposes; `null` before any account is retained. */
let visibleBidder: string | null = null

const entryKey = (win: AuctionWonPayload): string => `${win.auctionRootEventId}:${win.bidderPubkey}`

function isAuctionWonPayload(value: unknown): value is AuctionWonPayload {
	if (!value || typeof value !== 'object') return false
	const win = value as Record<string, unknown>
	return (
		typeof win.bidderPubkey === 'string' &&
		win.bidderPubkey !== '' &&
		typeof win.auctionRootEventId === 'string' &&
		win.auctionRootEventId !== '' &&
		typeof win.bidEventId === 'string' &&
		typeof win.verdictEventId === 'string' &&
		(win.bidAmount === null || typeof win.bidAmount === 'number') &&
		typeof win.lotD === 'string' &&
		typeof win.lotSeller === 'string'
	)
}

function isEntry(value: unknown): value is AuctionWinPromptEntry {
	if (!value || typeof value !== 'object') return false
	const entry = value as Record<string, unknown>
	return (entry.status === 'reminder' || entry.status === 'claimed') && isAuctionWonPayload(entry.win)
}

/** The browser's storage, or `null` on the server and where storage is unavailable. */
function storage(): Storage | null {
	if (typeof window === 'undefined') return null
	try {
		return window.localStorage ?? null
	} catch {
		// A blocked storage (private mode, denied cookies) is no storage, never a crash.
		return null
	}
}

function hydrate(): void {
	const store = storage()
	if (!store) return
	try {
		const raw = store.getItem(AUCTION_WIN_PROMPT_STORAGE_KEY)
		if (!raw) return
		const parsed: unknown = JSON.parse(raw)
		if (!Array.isArray(parsed)) return
		for (const value of parsed) {
			if (!isEntry(value)) continue
			allEntries.set(entryKey(value.win), value)
		}
	} catch (error) {
		console.error('[AuctionWinPromptState] Failed to read persisted prompts:', error)
	}
}

function persist(): void {
	const store = storage()
	if (!store) return
	try {
		store.setItem(AUCTION_WIN_PROMPT_STORAGE_KEY, JSON.stringify([...allEntries.values()]))
	} catch (error) {
		console.error('[AuctionWinPromptState] Failed to persist prompts:', error)
	}
}

/** The entries the current view may show: all of them before account selection, else one bidder's. */
function visibleEntries(): readonly AuctionWinPromptEntry[] {
	const entries = [...allEntries.values()]
	if (visibleBidder === null) return entries
	return entries.filter((entry) => entry.win.bidderPubkey === visibleBidder)
}

function publish(): void {
	auctionWinPromptStore.setState(() => ({ entries: visibleEntries() }))
}

export const auctionWinPromptStore = new Store<AuctionWinPromptState>({ entries: [] })

hydrate()
publish()

/** Record that the winner saw and dismissed the celebration dialog: a floating reminder remains. */
export function markAuctionWinDismissed(win: AuctionWonPayload): void {
	const key = entryKey(win)
	// A claim already submitted is stronger than a later dismissal: never un-claim.
	if (allEntries.get(key)?.status === 'claimed') return
	allEntries.set(key, { win, status: 'reminder' })
	persist()
	publish()
}

/** Record that the shipping form was submitted: nothing more to prompt for this win. */
export function markAuctionWinClaimed(win: AuctionWonPayload): void {
	allEntries.set(entryKey(win), { win, status: 'claimed' })
	persist()
	publish()
}

/**
 * Whether this win has already had its one modal showing — dismissed (it is a
 * floating reminder now) or claimed (nothing is shown). The monitor asks this
 * before enqueueing, so a pass never resurrects the modal.
 */
export function isAuctionWinSuppressed(win: AuctionWonPayload): boolean {
	return allEntries.has(entryKey(win))
}

/**
 * Keep the recorded payload current while suppressing the modal. A win dismissed
 * before its amount was read must not stay unclaimable forever: the monitor hands
 * the read's later payload here, and the floating reminder opens the form with it.
 * The recorded status (`reminder` / `claimed`) never changes.
 */
export function refreshAuctionWinPromptPayload(win: AuctionWonPayload): void {
	const entry = allEntries.get(entryKey(win))
	if (!entry || entry.status !== 'reminder') return
	// Compare the fields the claim form and display read; the queue's identity is the key itself.
	if (
		entry.win.bidEventId === win.bidEventId &&
		entry.win.verdictEventId === win.verdictEventId &&
		entry.win.bidAmount === win.bidAmount &&
		entry.win.lotD === win.lotD &&
		entry.win.lotSeller === win.lotSeller
	) {
		return
	}
	allEntries.set(entryKey(win), { win, status: entry.status })
	persist()
	publish()
}

/**
 * Forget the prompt state for one lot — the win it recorded is no longer true
 * (the read now names another winner, or the auction was dropped from the watch
 * list). With a bidder, only that bidder's entry is dropped.
 */
export function forgetAuctionWinPromptsForAuction(rootEventId: string, bidderPubkey?: string): void {
	let changed = false
	for (const [key, entry] of allEntries) {
		if (entry.win.auctionRootEventId !== rootEventId) continue
		if (bidderPubkey !== undefined && entry.win.bidderPubkey !== bidderPubkey) continue
		allEntries.delete(key)
		changed = true
	}
	if (!changed) return
	persist()
	publish()
}

/**
 * Expose only `bidderPubkey`'s entries. Other bidders' durable entries are kept
 * — not persisted away — so a later account switch restores them.
 */
export function retainAuctionWinPromptsForBidder(bidderPubkey: string): void {
	visibleBidder = bidderPubkey
	publish()
}

/** The reactive view of the visible entries. */
export function useAuctionWinPromptState(): AuctionWinPromptState {
	return useStore(auctionWinPromptStore)
}

/** This bidder's outstanding reminders, oldest first. `claimed` entries are never reminders. */
export function auctionWinRemindersFor(state: AuctionWinPromptState, bidderPubkey: string): readonly AuctionWinPromptEntry[] {
	if (!bidderPubkey) return []
	return state.entries.filter((entry) => entry.status === 'reminder' && entry.win.bidderPubkey === bidderPubkey)
}
