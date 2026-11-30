/**
 * `ArenaAuctionsListHost.tsx` — the `/auctions` **index** surface: every live
 * 1440 lot, as cards, with the arena read's honesty rules kept intact.
 *
 * ## Why a host and not the route
 *
 * `platform/web/routes/*` assembles; it does not define presentational
 * components (`ADR-0007` §1b, enforced by `scripts/check-ui-assembler.sh`). The
 * route therefore holds the filter `useState` and the read, and this host is a
 * pure function of props — which is also what makes it testable without a relay:
 * the read's state is handed in, so a test can render every state literally.
 *
 * ## Two sources behind one prop
 *
 * The `indexCards` prop is the switch: **absent** → the relay read (`snapshot` +
 * `selectArenaListCards`), exactly as this host always worked; **present** → the
 * lots index, whose cards the route projected
 * (`platform/web/auctions/relay/arenaIndexRead.ts`) and which the host orders and
 * filters with `selectArenaIndexCards`. The index is not a relay fan-out, so its
 * empty and partial sentences are its own (`arenaIndexListEmptyMessage`), never
 * the relay wording about relays that were never asked.
 *
 * ## The read is `useArenaSurfacesRead`, and nothing here reconstructs it
 *
 * The cards come from `toAuctionCardModel`, the same projection
 * `auctions.$auctionId.tsx` uses, so a lot reads identically in a list and on its
 * own page. `status` and `relayHealth` are passed **through** to every card and to
 * the list's own notices; this host never re-derives them, because a second
 * implementation of the read's honesty rule would eventually disagree with the
 * first:
 *
 * - `loading` never states how many lots exist — the only sentence is that the
 *   read has not finished;
 * - `incomplete` keeps every lot that arrived and says the picture is partial;
 * - `no-relays` is a read that got no answer, never "there are no auctions";
 * - **"No auctions yet" is reachable only from `settled`** — every relay answered
 *   and none of them carried a 1440;
 * - relay disagreement reaches the card (`divergent`), never smoothed away.
 *
 * ## What this page offers, and what it deliberately does not
 *
 * The filter bar is the Arena `CatalogueToolbar` (sort chips and a hide-ended
 * toggle), and its vocabulary is now **only what the arena read-model can support**: "hide ended
 * auctions" (a real `phase` filter) and a real sort over fields the card model
 * actually carries. The retired controls are gone rather than left inert:
 *
 * - the 30408 **category chips** are deleted — a 1440 create carries no category
 *   in the read's content (`ArenaCreateContent`), so a chip could not filter
 *   anything;
 * - the **`Show test listings`** control is not rendered here. The reader's
 *   choice still applies, because the gate below reads the same
 *   `testLabelState.showTestListings` the product surfaces read.
 *
 * ## ADR-0009 — the live list honours test labels
 *
 * A `test`-labeled lot is hidden from this discovery surface. The label truth is
 * read from the SDK registry/store (`sdk/config/test-labels`) through the same
 * coordinate filter the product surfaces use, and the relay read that populates
 * it is `fetchTestLabels` — the arena subscription opened first, so the label
 * read is reconciliation, not a second source of lots.
 *
 * Two rules are load-bearing:
 *
 * - **fail-open** — until the label read has populated the store, nothing is
 *   hidden (`filterTestLabeledItems` keeps everything), because a read that did
 *   not happen is not evidence about an item;
 * - **detail stays reachable** — this gate is only on the list projection. The
 *   lot's own page (`auctions.$auctionId.tsx`) reads the same snapshot without a
 *   label filter, as do the seller-profile and owner-dashboard reads.
 */

import {
	followedAuctionViews,
	type ArenaAuctionSnapshot,
	type ArenaAuctionView,
	type ArenaVerdictDivergence,
} from '@sdk/commerce/auctions/arena'
import { lotHref } from '@sdk/commerce/auctions/arena'
import { auctionEndsAt, toAuctionCardModel } from '@sdk/commerce/auctions/arena'
import { fetchTestLabels, useTestLabelState } from '@platform/web/config/testLabelsBinding'
import { filterTestLabeledItems } from '@sdk/config/testLabelFilters'
import { CatalogueEmpty, CatalogueToolbar, CatalogueView } from '@ui/auctions/catalogue/catalogue-view'
import { indexCardPhase } from '@platform/web/auctions/relay/arenaIndexRead'
import type { ArenaAuctionCardModel, ArenaRelayCounts, ArenaSurfaceStatus } from '@sdk/commerce/auctions/arena'
import { useEffect, type ReactNode } from 'react'

// =========================================================================
// The link shape — the `d` tag, plus its seller
// =========================================================================

/**
 * `/auctions/<d>?seller=<seller>`.
 *
 * The route's param is the `d` tag (`auctions.$auctionId.tsx` reads it as the
 * auction id); a `d` is only unique within its seller, so the seller rides along
 * as the `?seller=` disambiguator the route parses. This is `lotHref`
 * (`arenaLotRead.ts`) — the address a candidate lot is linked at when a `d` names
 * more than one lot — reused rather than re-spelled, so there is one shape.
 *
 * The seller is not decoration: the coordinate-tagged kinds (a bid's `a`, a
 * receipt's / verdict's / committed end's `auction`) are addressable only as
 * `1440:<seller>:<d>`. A card model always carries its seller, so a lot card
 * never builds a seller-less address.
 */
export function arenaAuctionHref(d: string, seller: string | null = null): string {
	if (seller === null || seller === '') return `/auctions/${encodeURIComponent(d)}`
	return lotHref(d, seller)
}

// =========================================================================
// Selection — filter and sort over the read-model, never over an event
// =========================================================================

/**
 * The sorts the arena card model can actually perform.
 *
 * Every option here reads a field `ArenaAuctionCardModel` carries; there is no
 * option for a field the read does not deliver (no category, no bid count as an
 * order key — a count that is still arriving is not an order).
 */
export type ArenaListSort = 'newest' | 'ending-soon' | 'highest-starting-bid' | 'title-a-z'

export const arenaListSortOptions: readonly { value: ArenaListSort; title: string }[] = [
	{ value: 'newest', title: 'Newest first' },
	{ value: 'ending-soon', title: 'Ending soonest' },
	{ value: 'highest-starting-bid', title: 'Highest starting bid' },
	{ value: 'title-a-z', title: 'Title A–Z' },
]

export interface ArenaListSelection {
	/** Unix seconds, supplied by the caller so the projection stays pure. */
	now: number
	/** The read state, as `arenaSurfaceStatus` computed it. */
	status: ArenaSurfaceStatus
	sort: ArenaListSort
	hideEnded: boolean
	/**
	 * The reader's `showTestListings` choice, read from the SDK test-label state by
	 * the caller. `true` reveals labeled lots; absent/false keeps the ADR-0009 gate.
	 */
	showTestListings?: boolean
	/**
	 * Whether to keep lots the chain has **not** admitted (`createAdmit === null`).
	 * Absent/false is discovery's rule — the public `/auctions` index, the featured
	 * strip and the storefront list all drop an unadmitted coordinate. `true` is
	 * the **seller's own** list, for whom an unadmitted create is precisely the lot
	 * worth showing: it is the seller's listing that has not reached the chain, and
	 * the one a republish can repair. Even when included, `hideEnded`, the sort and
	 * the test-label gate still apply.
	 */
	includeUnaccepted?: boolean
	/** `snapshot.verdictDivergence`, so a card can flag relay disagreement. */
	divergences?: readonly ArenaVerdictDivergence[]
}

export interface ArenaListSelectionResult {
	/** The cards to render, in the selected order. */
	cards: ArenaAuctionCardModel[]
	/**
	 * How many **discoverable** lots the read delivered, before the hide-ended
	 * filter. Neither test-labeled lots nor — for a discovery caller — lots the
	 * chain has not accepted are in this count: they are not discovery results, so
	 * an all-labeled (or all-unaccepted) list must not be blamed on a filter the
	 * reader set. A caller that opts in with `includeUnaccepted` (the seller's own
	 * list) counts those lots, because for that caller they are the result.
	 */
	total: number
}

/** The label a lot falls back to when the create stated no title. */
function labelOf(view: ArenaAuctionView): string {
	return view.content.title?.trim() || view.d
}

/** A stable last-resort tiebreak, so two renders of one read are the same order. */
function byCoordinate(a: ArenaAuctionView, b: ArenaAuctionView): number {
	return a.coordinate.localeCompare(b.coordinate)
}

/**
 * Order the views before projection.
 *
 * `newest` is the **root** create's `created_at` (`rootCreatedAt`), not the
 * canonical version's: an edit to a title moves the canonical timestamp, and a
 * list that reorders itself when someone fixes a typo is not ordered by time.
 *
 * `null` is ordered **last** in both field orders, never as a zero: a lot with no
 * stated end has no position in a time order (it is not "ending now"), and a lot
 * with no stated price has no position in a price order (it is not "cheapest").
 */
export function orderArenaViews(views: readonly ArenaAuctionView[], sort: ArenaListSort): ArenaAuctionView[] {
	const ordered = [...views]
	if (sort === 'newest') return ordered.sort((a, b) => b.rootCreatedAt - a.rootCreatedAt || byCoordinate(a, b))
	if (sort === 'ending-soon') {
		return ordered.sort((a, b) => {
			const aEnd = auctionEndsAt(a)
			const bEnd = auctionEndsAt(b)
			if (aEnd === null && bEnd === null) return byCoordinate(a, b)
			if (aEnd === null) return 1
			if (bEnd === null) return -1
			return aEnd - bEnd || byCoordinate(a, b)
		})
	}
	if (sort === 'highest-starting-bid') {
		return ordered.sort((a, b) => {
			const aPrice = a.content.startPrice
			const bPrice = b.content.startPrice
			if (aPrice === null && bPrice === null) return byCoordinate(a, b)
			if (aPrice === null) return 1
			if (bPrice === null) return -1
			return bPrice - aPrice || byCoordinate(a, b)
		})
	}
	return ordered.sort((a, b) => labelOf(a).localeCompare(labelOf(b)) || byCoordinate(a, b))
}

/**
 * Project the snapshot, apply the filter, then the sort.
 *
 * `total` is the count **before** the filter and exists for one reason: a
 * settled read that produced lots but no visible lot is a filter's fault, and an
 * empty read is not — the two sentences must not be confused.
 */
export function selectArenaListCards(snapshot: ArenaAuctionSnapshot | null, selection: ArenaListSelection): ArenaListSelectionResult {
	// Discovery follows only what the chain accepted: a create-admission fact
	// (`arena.createadmit.v1`) must have been read for the coordinate, or the lot
	// is not listed at all. The gate is `followedAuctionViews` — one rule, the
	// same one the featured strip and the storefront list apply — and it runs
	// before the test-label filter, so a lot nobody follows is not a discovery
	// result the reader's toggle can reveal.
	//
	// The seller's own list opts out (`includeUnaccepted`) on purpose: a create
	// the chain has not admitted is exactly the lot its seller must see — the
	// listing that has not reached the chain, and the one a republish repairs.
	// Every public surface keeps the drop.
	const views = selection.includeUnaccepted ? [...(snapshot?.auctions ?? [])] : followedAuctionViews(snapshot?.auctions ?? [])
	// ADR-0009: a `test`-labeled lot is not a discovery result. The SDK filter
	// fails open until a label read has populated the store, so an unloaded label
	// state hides nothing. The reader's toggle reveals labeled lots again.
	const discoverable = selection.showTestListings ? views : filterTestLabeledItems(views)
	const context = { now: selection.now, status: selection.status, divergences: selection.divergences }
	const cards = orderArenaViews(discoverable, selection.sort).map((view) => toAuctionCardModel(view, context))
	const kept = selection.hideEnded ? cards.filter((card) => card.phase !== 'ended') : cards
	return { cards: kept, total: cards.length }
}

/**
 * The card-level counterpart of {@link orderArenaViews}, for the lots index.
 *
 * The index is already a projected summary — there is no view to order, only
 * cards — so the same sorts run over the card fields directly. `newest` keeps
 * the index's own order: `AuctionSummary` carries no `created_at`, and the index
 * already orders by its own freshness, so re-deriving "newest" from a field the
 * summary does not have would be an invention. `null` ends and `null` prices
 * order last, exactly as in {@link orderArenaViews}: a lot with no stated end has
 * no position in a time order, and one with no stated price has none in a price
 * order.
 */
export function orderArenaCards(cards: readonly ArenaAuctionCardModel[], sort: ArenaListSort): ArenaAuctionCardModel[] {
	const ordered = [...cards]
	const byCoordinate = (a: ArenaAuctionCardModel, b: ArenaAuctionCardModel) => a.coordinate.localeCompare(b.coordinate)
	if (sort === 'newest') return ordered
	if (sort === 'ending-soon') {
		return ordered.sort((a, b) => {
			if (a.endsAt === null && b.endsAt === null) return byCoordinate(a, b)
			if (a.endsAt === null) return 1
			if (b.endsAt === null) return -1
			return a.endsAt - b.endsAt || byCoordinate(a, b)
		})
	}
	if (sort === 'highest-starting-bid') {
		return ordered.sort((a, b) => {
			if (a.startingBid === null && b.startingBid === null) return byCoordinate(a, b)
			if (a.startingBid === null) return 1
			if (b.startingBid === null) return -1
			return b.startingBid - a.startingBid || byCoordinate(a, b)
		})
	}
	const label = (card: ArenaAuctionCardModel) => card.title?.trim() || card.d
	return ordered.sort((a, b) => label(a).localeCompare(label(b)) || byCoordinate(a, b))
}

/**
 * Filter and sort the index's cards.
 *
 * `phase` is recomputed here from the current `now` rather than trusted from the
 * mapping: the card was mapped when the index answered, and the ticking clock
 * has moved since — a lot that crossed its end between the answer and this
 * render must read `ended` (and be hidden by `hideEnded`), not keep the phase it
 * was born with. `total` is the count before the hide-ended filter, the same
 * contract {@link selectArenaListCards} carries.
 */
export function selectArenaIndexCards(
	cards: readonly ArenaAuctionCardModel[],
	selection: { now: number; sort: ArenaListSort; hideEnded: boolean },
): ArenaListSelectionResult {
	const dated = cards.map((card) => ({ ...card, phase: indexCardPhase(card.endsAt, selection.now) }))
	const kept = selection.hideEnded ? dated.filter((card) => card.phase !== 'ended') : dated
	return { cards: orderArenaCards(kept, selection.sort), total: dated.length }
}

// =========================================================================
// The list's own sentences — one per read state, none interchangeable
// =========================================================================

export interface ArenaListMessage {
	title: string
	detail: string
}

/**
 * What the list says when it has no card to show.
 *
 * Each state gets its own sentence. `settled` alone may say there are no
 * auctions; the other four say what the read is doing (or failed to do), because
 * "nothing on screen" has four different causes and only one of them is a fact
 * about the world.
 */
export function arenaListEmptyMessage(status: ArenaSurfaceStatus): ArenaListMessage {
	switch (status) {
		case 'loading':
			return {
				title: 'Reading auctions from relays…',
				detail: 'Nothing has arrived yet. An empty list here means the read has not finished, not that there are no auctions.',
			}
		case 'incomplete':
			return {
				title: 'The read stopped before every relay answered.',
				detail: 'Anything listed here is what arrived, not the whole picture.',
			}
		case 'no-relays':
			return {
				title: 'No relay answered, so no auctions could be read.',
				detail: 'This is not the same as there being no auctions.',
			}
		case 'error':
			return {
				title: 'Auctions could not be read right now.',
				detail: 'The read failed rather than answering. Retrying is the only honest next step.',
			}
		case 'settled':
			return {
				title: 'No auctions yet.',
				detail: 'Every relay answered and none of them carry a 1440 auction.',
			}
	}
}

/**
 * What the list says when the index is the source and has no card to show.
 *
 * The relay sentences name relays ("every relay answered"); the index is not a
 * relay fan-out, so it gets its own words rather than borrowing a sentence about
 * relays that were never asked. `loading`, `settled` and `error` are the only
 * states the index read can be in — `incomplete` and `no-relays` describe a
 * fan-out it does not do — so those fall back to the relay wording rather than
 * claiming a state the index cannot be in.
 */
export function arenaIndexListEmptyMessage(status: ArenaSurfaceStatus): ArenaListMessage {
	switch (status) {
		case 'loading':
			return {
				title: 'Reading auctions from the index…',
				detail: 'The index has not answered yet. An empty list here means the read has not finished, not that there are no auctions.',
			}
		case 'settled':
			return {
				title: 'No auctions in the index.',
				detail: 'The index answered and holds no live 1440 lot.',
			}
		case 'error':
			return {
				title: 'The auction index could not be read.',
				detail: 'The index failed to answer rather than answering empty. Retrying is the only honest next step.',
			}
		default:
			return arenaListEmptyMessage(status)
	}
}

/**
 * The band a list shows **above** the lots while the read is not finished, or
 * `null` once it has settled.
 *
 * It states no count on purpose: a lot count while the read runs would be a
 * verdict about a read that has not reached one. The cards below it are what the
 * read has delivered; each card qualifies its own numbers.
 */
export function arenaListPartialNotice(status: ArenaSurfaceStatus): string | null {
	switch (status) {
		case 'loading':
			return 'Still reading from relays — what is listed below is what has arrived so far.'
		case 'incomplete':
			return 'The read stopped before every relay answered — what is listed below is what arrived, not the whole picture.'
		case 'error':
			return 'The read failed — what is listed below is what had arrived when it stopped.'
		case 'no-relays':
			return 'No relay answered, so nothing could be read.'
		case 'settled':
			return null
	}
}

// =========================================================================
// The host
// =========================================================================

export interface ArenaAuctionsListHostProps {
	/** The read's snapshot, or `null` while nothing has been projected yet. */
	snapshot: ArenaAuctionSnapshot | null
	status: ArenaSurfaceStatus
	relayHealth: ArenaRelayCounts
	/**
	 * The lots index as this list's source: the cards it produced, or `null`
	 * while it reads. **Present** (including `null`) selects the index — the host
	 * orders and filters these cards and ignores `snapshot`; **absent** keeps the
	 * relay read, exactly as before. The route decides which, from the provider
	 * switch (`platform/web/auctions/relay/arenaIndexRead.ts`).
	 */
	indexCards?: readonly ArenaAuctionCardModel[] | null
	/** Unix seconds, supplied by the route so the projection is deterministic. */
	now: number
	sort: ArenaListSort
	hideEnded: boolean
	onSortChange: (value: string) => void
	onToggleHideEnded: () => void
	onReset: () => void
	/** Opens the create-auction drawer (or the login dialog); the route decides. */
	onCreate?: () => void
	/**
	 * Renders the featured lot (the Arena three-panel view) for the card the
	 * list picks: the open lot closing soonest, else the newest lot shown.
	 */
	renderFeatured?: (card: ArenaAuctionCardModel) => ReactNode
}

/** The open lot that closes soonest; failing that, the first card in list order. */
export function pickFeaturedCard(cards: readonly ArenaAuctionCardModel[], now: number): ArenaAuctionCardModel | null {
	const open = cards
		.filter((card) => card.phase === 'open' && card.endsAt !== null && card.endsAt > now)
		.sort((a, b) => (a.endsAt as number) - (b.endsAt as number))
	return open[0] ?? cards[0] ?? null
}

/**
 * The index list: the Layout A `CatalogueView` over the live 1440 lots.
 *
 * Controlled on purpose — the route owns the filter state, so the host is a pure
 * function of props and a test renders any state with literals.
 */
export function ArenaAuctionsListHost({
	snapshot,
	status,
	relayHealth,
	indexCards,
	now,
	sort,
	hideEnded,
	onSortChange,
	onToggleHideEnded,
	onReset,
	onCreate,
	renderFeatured,
}: ArenaAuctionsListHostProps) {
	const { showTestListings } = useTestLabelState()
	// `undefined` keeps the relay read; `null` is the index still reading. The
	// distinction is the prop's whole contract, so it is tested here, once.
	const fromIndex = indexCards !== undefined

	// ADR-0009: the arena read is the live lot source; the label read reconciles
	// it against the registry. Batch one fetch for the snapshot's coordinates
	// whenever the set changes (or the reader switches the toggle back off), so
	// the labels resolve without a per-lot read. Skipped entirely while the reader
	// is revealing labeled lots — nothing is gated, so nothing needs reading.
	//
	// The index is not gated this way: it carries no per-lot label facts to
	// reconcile, so with the index as the source the snapshot is not read and no
	// label read is opened for it.
	const coordinatesKey = fromIndex ? '' : (snapshot?.auctions ?? []).map((view) => view.coordinate).join('|')
	useEffect(() => {
		if (showTestListings) return
		const coordinates = coordinatesKey === '' ? [] : coordinatesKey.split('|')
		if (coordinates.length === 0) return

		void fetchTestLabels(coordinates).catch((error: unknown) => {
			console.warn('Test label fetch failed for the auction list:', error)
		})
	}, [coordinatesKey, showTestListings])

	const { cards, total } = fromIndex
		? selectArenaIndexCards(indexCards ?? [], { now, sort, hideEnded })
		: selectArenaListCards(snapshot, {
				now,
				status,
				sort,
				hideEnded,
				showTestListings,
				divergences: snapshot?.verdictDivergence,
			})

	const featuredCard = pickFeaturedCard(cards, now)
	const partialNotice = fromIndex ? null : arenaListPartialNotice(status)
	const appliedFilterCount = (hideEnded ? 1 : 0) + (sort === 'newest' ? 0 : 1)
	// Settled, lots exist, none visible: the filter did this, not the read.
	const filteredToNothing = status === 'settled' && total > 0 && cards.length === 0
	const emptyMessage = fromIndex ? arenaIndexListEmptyMessage(status) : arenaListEmptyMessage(status)

	const toolbar = (
		<CatalogueToolbar
			sortOptions={arenaListSortOptions}
			sort={sort}
			onSortChange={onSortChange}
			hideEnded={hideEnded}
			onToggleHideEnded={onToggleHideEnded}
		/>
	)
	const notice =
		cards.length > 0 && partialNotice !== null ? (
			<p data-slot="arena-auctions-list-notice" data-state={status} role="status" className="cat__note">
				{partialNotice}
			</p>
		) : null
	const empty = filteredToNothing ? (
		<CatalogueEmpty
			state="filtered"
			title="No auctions match the current filter"
			detail={
				fromIndex
					? 'The index answered and the lots were read — the filter above is hiding them all.'
					: 'Every relay answered and the lots were read — the filter above is hiding them all.'
			}
			actionLabel={appliedFilterCount > 0 ? 'Reset filters' : undefined}
			onAction={onReset}
		/>
	) : (
		<CatalogueEmpty
			state={status}
			title={emptyMessage.title}
			detail={emptyMessage.detail}
			footnote={relayHealth.total > 0 ? `${relayHealth.answered} of ${relayHealth.total} relays answered` : undefined}
		/>
	)

	return (
		<CatalogueView
			mode="dark"
			cards={cards}
			status={status}
			relayHealth={relayHealth}
			now={now}
			hrefFor={(card) => arenaAuctionHref(card.d, card.seller)}
			toolbar={toolbar}
			onCreate={onCreate}
			notice={notice}
			empty={empty}
			featured={featuredCard !== null && renderFeatured ? renderFeatured(featuredCard) : undefined}
		/>
	)
}
