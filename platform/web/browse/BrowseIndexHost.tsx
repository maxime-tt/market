/**
 * platform/web/browse/BrowseIndexHost.tsx — The Browse index host.
 *
 * Wires the Browse shell to real reads (relay status and the search/results
 * stream). Renders all Phase-2 states:
 * - Idle: full-bleed wall strips above and below the hero
 * - Search results: grid with skeleton shimmer, empty marketplace, relay indicator
 * - Relay error: expanding per-relay detail popover; dead-search error panel
 * - Loading: the results grid's own track sizing holds the skeleton placeholders
 *   (the grid container is the same element in the loading and settled states),
 *   so the cards land without a layout shift.
 * - The home is progressive: the index feed publishes each stream arrival into
 *   the query cache, so the strips, the measured stats line and the category
 *   rows all fill in as listings land — never in one reveal at the caught-up
 *   marker, and never gated on each other.
 * - Every product surface is a real link: results cards, category-row cards and
 *   strip tiles carry the listing's canonical product path (`/products/…`,
 *   ADR-0047), and every seller name links to `/profile/<pubkey>`. A plain left
 *   click on a result reports the pick to the search service (fire-and-forget)
 *   and then lets the link navigate; modifier-clicks and middle-click are the
 *   browser's normal link behaviour.
 *
 * The results grid renders the service's own interleaved page whenever the frame
 * carries one (`result.rows`, or `progress.rows` from the still-running read): a
 * listing becomes a single card, and a seller / collection / category row
 * becomes one full-width scope CARD that spans every card track and draws that
 * row's own sample listings as small previews. A provider-partial now states its
 * page, so the bucket cards paint with the `search` frame — before any relay
 * answers — and the settled result replaces them in place. A frame with no page
 * (the local provider) renders its `products` as single cards.
 *
 * The frame's own order is kept for the product rows, but the scope rows are
 * SPACED by the grid's measured column count: the spacing rule is expressed in
 * GRID ROWS (`SCOPE_ROWS_BEFORE_FIRST` / `SCOPE_ROWS_BETWEEN`), so the host
 * measures the results grid's columns and applies it with the client's own
 * `spaceScopeRows` before rendering — never the raw frame order.
 *
 * One tree, never one branch per state: the frame's `AppBar` owns the search
 * field in every state (it is mounted once by the root layout and never
 * unmounts), so typing cannot unmount the focused input when the first character
 * flips the page. The home's own large field is the idle frame's affordance and
 * is page content: it commits the same `q`, and it is the only branch-scoped
 * search on the surface.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SearchField } from '@ui/browse/search-field'
import { ProductCard } from '@ui/browse/product-card'
import { BrowseIdle } from '@ui/browse/browse-idle'
import { CategoryRow, CategoryRows } from '@ui/browse/category-rows'
import { ScopeRow } from '@ui/browse/scope-row'
import { ScopePreview } from '@ui/browse/scope-preview'
import { SkeletonGrid } from '@ui/browse/skeleton-grid'
import { EmptyStateBrowse } from '@ui/browse/empty-state-browse'
import { ProductArtMount, SKELETON_SHIMMER_CSS } from '@ui/browse/art'
import {
	RelayIndicator,
	DeadSearchError,
	unavailableDisclosureLines,
	unavailableSourceLabel,
	type RelayDetail,
	type RelayUnverified,
} from '@ui/browse/relay-error'
import { formatPriceUnit, formatSats } from '@ui/utils/format'
import { useBrowseSearch, useSampleImage } from '@platform/web/browse/browseQuery'
import { browseResultClickPayload, recordBrowseResultClick } from '@platform/web/browse/browseClickBeacon'
import { browseProductHref, materialForPubkey, type BrowseSearchRow, type BrowseProduct, type UnavailableListing } from '@platform/web/browse/browseProductMap'
import { spaceScopeRows } from '@platform/web/browse/rabbitholeClient'
import { feedStrips, useBrowseIndexFeed } from '@platform/web/browse/browseIndexFeed'
import {
	getNormalizedProfileDisplayName,
	getNormalizedProfilePicture,
	useProfile,
	useProfileNames,
} from '@platform/web/profiles/profileQuery'
import { usePriceDisplay } from '@platform/web/products/PriceDisplayHost'
import { copyToClipboard } from '@platform/web/utils/clipboard'

/** The Browse URL state the host asks the route to write back. */
export interface BrowseSearchState {
	q: string
}

// ---------------------------------------------------------------------------
// Browse index host props
// ---------------------------------------------------------------------------

interface BrowseIndexHostProps {
	q: string
	onNavigate: (search: BrowseSearchState) => void
	/**
	 * The idle hero's "Why Plebeian?" CTA. Page content, not chrome: the app bar
	 * owns the nav destinations; this is the home's own link.
	 */
	onWhyPlebeian: () => void
}

// ---------------------------------------------------------------------------
// The idle index — read, never mocked
// ---------------------------------------------------------------------------

/**
 * How many loaded listings the idle wall shows (split above/below the hero) and
 * how many of them each category row draws. Both are display caps over the
 * *same* bounded feed read (`useBrowseIndexFeed`), not market totals.
 */
const IDLE_WALL_LIMIT = 16
const CATEGORY_ROW_LIMIT = 4

/**
 * How many of the wall's tiles sit above the hero. The wall fills the top strip
 * first and the bottom one after it, so a streaming feed adds a tile to the end
 * and never moves one between the strips — the split is a fixed boundary, not
 * half of whatever has loaded so far.
 */
const IDLE_WALL_ABOVE = Math.ceil(IDLE_WALL_LIMIT / 2)

/** The section the `Browse products` CTA scrolls to. */
const CATEGORY_SECTION_ID = 'browse-categories'

/**
 * The results grid's track sizing.
 *
 * The card is a fixed 320px — the frame's own card width — and the grid sizes
 * its tracks, never its children, so every track is exactly one card whatever
 * the viewport does and only the column COUNT varies. The track's `min(320px,
 * 100%)` clamp keeps the fixed width from overflowing a viewport narrower than
 * one card (the phone case); `justify-content: center` puts the leftover width
 * into the side margins. The classes and style are shared by the loading and
 * settled states, so the same element holds the placeholders and the cards.
 */
const RESULTS_GRID_CLASS = 'grid gap-5 mt-5'
const RESULTS_GRID_STYLE = {
	gridTemplateColumns: 'repeat(auto-fill, minmax(min(320px, 100%), 320px))',
	justifyContent: 'center',
} as const

/**
 * A scope row (a seller, collection or category) is ONE grid item: it spans
 * every card track, so its card — identity header, count, `See all →` and its
 * small previews — reads as a bounded bucket between the listings rather than
 * as more of them.
 */
const SCOPE_ROW_SPAN_STYLE = { gridColumn: '1 / -1' } as const

/** The column count before the grid has been measured — the app's own ≥1024px layout. */
const DEFAULT_RESULTS_GRID_COLUMNS = 3

/**
 * The column count the results grid is ACTUALLY rendering, measured from the
 * DOM, plus the ref to hand that grid's element.
 *
 * WHY measured rather than a CSS breakpoint constant: the grid's tracks are
 * `auto-fill` over a fixed 320px card, so the column count follows the GRID's
 * own width — which the split view narrows without changing the viewport — not
 * the media query a `grid-cols-3` class would encode. At the app's own
 * breakpoints the count is 3 columns at ≥1024px, 2 at ≥640px and 1 below, but
 * only a measurement stays correct when the pane shrinks.
 *
 * WHY the count is needed at all: the scope-spacing rule is expressed in GRID
 * ROWS (`SCOPE_ROWS_BEFORE_FIRST` / `SCOPE_ROWS_BETWEEN`), and one row is
 * `columns` cards — so the host must measure the grid before it can place a
 * scope row with `spaceScopeRows`.
 *
 * `getComputedStyle` resolves `grid-template-columns` to the USED track list
 * (`320px 320px`), so counting its entries IS the column count; it is clamped to
 * at least 1. With no measurement — the static/server render, or an environment
 * without `ResizeObserver` / `getComputedStyle` — the count stays
 * `DEFAULT_RESULTS_GRID_COLUMNS`, so a page rendered without layout still spaces
 * its scope rows.
 */
function useResultsGridColumns(): { gridRef: (node: HTMLDivElement | null) => void; columns: number } {
	const [columns, setColumns] = useState(DEFAULT_RESULTS_GRID_COLUMNS)
	const observerRef = useRef<ResizeObserver | null>(null)
	// A callback ref, not an effect: the grid element renders conditionally (only
	// in the results state), so an effect with an empty dep list would run once —
	// while the grid may still be absent — and never observe it. The callback
	// fires on every attach and detach, which is exactly the grid's lifetime.
	const gridRef = useCallback((node: HTMLDivElement | null) => {
		observerRef.current?.disconnect()
		observerRef.current = null
		if (!node || typeof ResizeObserver === 'undefined' || typeof getComputedStyle !== 'function') return
		const measure = () => {
			const tracks = getComputedStyle(node).gridTemplateColumns.split(' ').filter(Boolean).length
			setColumns(tracks >= 1 ? tracks : DEFAULT_RESULTS_GRID_COLUMNS)
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(node)
		observerRef.current = observer
	}, [])
	useEffect(() => () => observerRef.current?.disconnect(), [])
	return { gridRef, columns }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * A listing's price as the app's existing display path resolves it
 * (`usePriceDisplay` — the same resolution `PriceDisplayHost` renders) for an
 * amount that is NOT in sats. A sats- (or absent-) currency listing gets
 * `undefined`: the card renders its own sats line exactly as before, so a sats
 * listing is untouched by this path.
 *
 * A fiat amount renders the path's own figure in the listing's currency (never
 * the "sats" label, which the amount never carried); a BTC amount renders in
 * BTC. No rate is invented, and no unit is assumed.
 */
function useListingPriceDisplay(price?: number, currency?: string): { label: string; unit: string } | undefined {
	const unit = formatPriceUnit(currency)
	const needsDisplay = typeof price === 'number' && unit !== 'sats'
	// The hook itself is unconditional; a zero amount keeps its conversion query
	// off for the listings that do not need one.
	const { price: resolution } = usePriceDisplay(needsDisplay ? (price as number) : 0, currency || 'SATS')
	if (!needsDisplay) return undefined
	if (unit === 'BTC') return { label: (price as number).toLocaleString(undefined, { maximumFractionDigits: 8 }), unit }
	const fiat = resolution.fiatValue
	return {
		label: (fiat?.value ?? (price as number)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
		unit: fiat?.currency ?? unit,
	}
}

interface BrowseResultCardProps {
	product: BrowseProduct
	menuOpen?: boolean
	/** The listing's canonical product path — the card's real anchor. */
	href: string
	/** The seller's profile link — the card's seller-link target. */
	sellerHref: string
	/** A plain left click's report (the results grid passes the result-click beacon here). */
	onSelect?: (id: string) => void
	onThreeDots: () => void
	onCopyLink: () => void
}

/**
 * One Browse card: resolves the seller's profile (display name + picture, with
 * the pubkey-derived string and the tinted disc as fallbacks) and the listing's
 * price display through the app's existing seams, then renders the props-only
 * card.
 *
 * It is a component of its own because the profile read is a hook and the grid
 * maps over its products — a hook cannot be called inside that `map`.
 */
function BrowseResultCard({ product, menuOpen, href, sellerHref, onSelect, onThreeDots, onCopyLink }: BrowseResultCardProps) {
	const { data: profileData } = useProfile(product.pubkey)
	const sellerName = getNormalizedProfileDisplayName(profileData?.profile) ?? undefined
	const sellerPicture = getNormalizedProfilePicture(profileData?.profile) || undefined
	const price = useListingPriceDisplay(product.price, product.currency)

	return (
		<ProductCard
			id={product.id}
			title={product.title}
			seller={product.pubkey.slice(0, 8)}
			sellerPubkey={product.pubkey}
			sellerName={sellerName}
			sellerPicture={sellerPicture}
			href={href}
			sellerHref={sellerHref}
			image={product.image}
			price={product.price}
			priceCurrency={product.currency}
			priceLabel={price?.label}
			priceUnit={price?.unit}
			priceMin={product.priceMin}
			priceMax={product.priceMax}
			variantLabel={product.variantLabel}
			variantCount={product.variantCount}
			availableVariantCount={product.availableVariantCount}
			specKeys={product.specKeys}
			familyRole={product.familyRole}
			stockNote={typeof product.stock === 'string' ? product.stock : undefined}
			material={materialForPubkey(product.pubkey)}
			menuOpen={menuOpen}
			onSelect={onSelect}
			onThreeDots={onThreeDots}
			onCopyLink={onCopyLink}
		/>
	)
}

/**
 * A listing's IDENTITY (`pubkey:d`) — the key every card in this grid uses, and
 * the key the menu open-state is tracked by. Never the `d` alone: the index
 * holds several sellers' listings that share a `d` (measured on the live market
 * — `barattolo-60` alone is several sellers'), so an `id`-only key collides
 * across the list; React's keyed reconciliation then leaves stale cards in the
 * grid (measured: 70 cards for 68 rows, the two extra repeating an existing
 * href) and a row menu opens on every seller's card that shares the tag. The
 * identity is unique in both lists — `rows` is deduped by it, and so is
 * `products` (by coordinate) — and it is the SAME key in the streaming and
 * settled states, so a card is reused rather than remounted when the frame's
 * rows replace the flat products.
 *
 * Module-level because both the result cards and a scope card's previews key
 * their children by it.
 */
function cardKey(product: BrowseProduct): string {
	return `${product.pubkey}:${product.id}`
}

interface BrowseScopePreviewProps {
	product: BrowseProduct
}

/**
 * One preview in a scope card: the listing's canonical product path, its title,
 * image and the price as the app's display path resolves it.
 *
 * A component of its own because the price read is a hook and the scope card
 * maps over its products — the same reason `BrowseResultCard` exists. A sats
 * listing (which `useListingPriceDisplay` deliberately leaves alone) falls back
 * to the app's own sats formatting, so a preview states the price the card would.
 */
function BrowseScopePreview({ product }: BrowseScopePreviewProps) {
	const price = useListingPriceDisplay(product.price, product.currency)
	// The `id !== eventId` test means the listing carries a real `d` tag; an
	// id-fallback product has no address to resolve.
	const coordinate = !product.image && product.id !== product.eventId ? `30402:${product.pubkey}:${product.id}` : null
	const resolvedImage = useSampleImage(coordinate)

	return (
		<ScopePreview
			href={browseProductHref(product)}
			title={product.title}
			image={product.image ?? resolvedImage}
			priceLabel={price?.label ?? (typeof product.price === 'number' ? formatSats(product.price) : undefined)}
			priceUnit={price?.unit ?? formatPriceUnit(product.currency)}
			material={materialForPubkey(product.pubkey)}
		/>
	)
}

interface BrowseScopeRowProps {
	/** The service's scope row, as it crossed the seam. */
	row: Extract<BrowseSearchRow, { kind: 'scope' }>
}

/**
 * One search-page scope card, host-wired: it resolves the seller's kind-0
 * identity (name + picture) through the same `useProfile` seam a result card
 * uses — `row.pubkey` is present only on a seller row, and `useProfile` is
 * disabled for an absent key — and hands the props-only card one preview per
 * sample listing as its `previews` list (not children), so the card owns the
 * measured cap and decides how many fit its strip.
 *
 * The card keeps the wire's `title` as its fallback heading, so a seller whose
 * kind-0 states no name is still headed by the service's own label rather than
 * a blank.
 */
function BrowseScopeRow({ row }: BrowseScopeRowProps) {
	const { data: profileData } = useProfile(row.pubkey)
	const name = getNormalizedProfileDisplayName(profileData?.profile) ?? undefined
	const picture = getNormalizedProfilePicture(profileData?.profile) || undefined

	return (
		<ScopeRow
			scope={row.scope}
			title={row.title}
			name={name}
			picture={picture}
			pubkey={row.pubkey}
			count={row.count}
			productCount={row.productCount}
			href={row.href}
			previews={row.products.map((product) => <BrowseScopePreview key={cardKey(product)} product={product} />)}
		/>
	)
}

// ---------------------------------------------------------------------------
// The honesty layer — the footnote and the footer under the results
// ---------------------------------------------------------------------------

/**
 * The footnote's counts — the same numbers the popover discloses, from the
 * listings themselves, in ONE pass and from ONE source (the entries' own
 * `source`), so the two surfaces cannot disagree.
 *
 * `indexCheckedAt` is the OLDEST check time in the mark-driven group: the most
 * conservative time to state about a group, since no entry in it is fresher.
 */
function unverifiedCounts(listings: readonly UnavailableListing[]): RelayUnverified {
	let index = 0
	let absent = 0
	let unknown = 0
	let noReachableRelay = 0
	let indexCheckedAt: number | undefined
	for (const listing of listings) {
		const source = listing.source
		if (source.verdict === 'index') {
			index++
			indexCheckedAt = indexCheckedAt === undefined ? source.checkedAt : Math.min(indexCheckedAt, source.checkedAt)
		} else if (source.verdict === 'absent') absent++
		else if (source.verdict === 'unknown') unknown++
		else noReachableRelay++
	}
	return { total: listings.length, index, indexCheckedAt, absent, unknown, noReachableRelay }
}

interface UnavailableFootnoteProps {
	/** The listings the settled read could not show — never cards in the grid. */
	listings: readonly UnavailableListing[]
	/** The same split the popover discloses, so both read identically. */
	unverified: RelayUnverified
}

/**
 * The settled footnote: the listings the index named that are not results.
 * Some are the index's own mark (confirmed gone, with the time it was checked);
 * the rest are rows this read could not deliver. Neither is a result (the grid
 * does not paint them), so they live below it as a muted line plus a disclosure
 * — with each listing's title linked to its product page when a href could be
 * built, and its own source in words. The disclosure is the house `<details>`
 * pattern so nothing is expanded unasked.
 *
 * Both lines come from the popover's own helper
 * ({@link unavailableDisclosureLines}) and the per-listing words from
 * {@link unavailableSourceLabel}, so the footnote and the popover state the same
 * facts in the same words.
 */
function UnavailableFootnote({ listings, unverified }: UnavailableFootnoteProps) {
	const [summary, ...split] = unavailableDisclosureLines(unverified)
	return (
		<div data-slot="unavailable-footnote" className="mt-4 text-xs text-text-mid">
			<p data-slot="unavailable-footnote-line">{summary}</p>
			{split.map((line) => (
				<p key={line} data-slot="unavailable-footnote-split">
					{line}
				</p>
			))}
			<details data-slot="unavailable-footnote-details" className="mt-1.5 rounded border border-border-default px-3 py-2">
				{/* The summary states only what is true of BOTH kinds of entry: a
				    marked listing was verified (and found gone), so "we could not
				    verify" would be false about it. */}
				<summary className="cursor-pointer">
					Show the {listings.length.toLocaleString()} listing{listings.length === 1 ? '' : 's'}
				</summary>
				<ul data-slot="unavailable-list" className="mt-2 flex flex-col gap-1">
					{listings.map((listing) => (
						<li key={listing.coordinate} data-slot="unavailable-listing">
							{listing.href ? (
								<a href={listing.href} className="text-text-mid underline hover:text-text-high">
									{listing.title}
								</a>
							) : (
								<span className="text-text-mid">{listing.title}</span>
							)}
							<span className="text-text-mid"> — {unavailableSourceLabel(listing.source)}</span>
						</li>
					))}
				</ul>
			</details>
		</div>
	)
}

interface ResultsFooterProps {
	/** Relays that answered. */
	answered: number
	/** Every relay the read touched (answered, failed or skipped). */
	totalRelays: number
	/** Products the page shows. */
	products: number
	/** Rows in the page the visitor is reading. */
	pageRows: number
	/** The whole set the page was drawn from (never smaller than `pageRows`). */
	totalRows: number
	/** Whether the page IS the whole set — the caller's own reading of the counts. */
	wholeSet: boolean
}

/**
 * The end of the results, stated honestly.
 *
 * `End of results` is only true when the page IS the whole set; when the index
 * matched more rows than the page holds (or the page's diversity caps kept rows
 * out, or the scan could not read the whole index), the footer says so and names
 * the first N of M. Pagination is deliberately NOT implemented — the wire takes
 * no offset — so the footer says that too, rather than implying a next page.
 *
 * The summary line is the SAME pair of numbers the popover head states
 * (`R relays · P products`, split as `R of T relays answered`), computed once in
 * the host and handed to both.
 */
function ResultsFooter({ answered, totalRelays, products, pageRows, totalRows, wholeSet }: ResultsFooterProps) {
	return (
		<div data-slot="results-footer" className="mt-6 flex flex-col items-center gap-1 text-xs text-text-mid">
			<span data-slot="results-footer-end">End of results</span>
			<span data-slot="results-footer-summary">
				{answered} of {totalRelays} relay{totalRelays === 1 ? '' : 's'} answered · {products.toLocaleString()} product
				{products === 1 ? '' : 's'}
			</span>
			{!wholeSet && (
				<span data-slot="results-footer-page">
					Showing the first {pageRows.toLocaleString()} of {totalRows.toLocaleString()} — pagination is not available yet
				</span>
			)}
		</div>
	)
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Host that wires the Browse shell to the read seam.
 *
 * Two states — the home, or a search's results:
 * - Home (no term) → BrowseIdle: hero with measured facts, wall strips
 *   from the index feed, and the browse-by-category rows below them; the
 *   `Browse products` CTA scrolls to those rows
 * - Query loading → the results grid holding SkeletonGrid (shimmering
 *   placeholders); the grid element is the same one the cards land in
 * - Query error → DeadSearchError (if no relays responded) or EmptyStateBrowse
 * - Query empty results → EmptyStateBrowse (everything answered, none matched)
 * - Query results → RelayIndicator + the grid: the service's own interleaved
 *   rows (a card per listing, a full-width scope row per seller / collection /
 *   category), or single cards when the frame carries no `rows`
 *
 * Two reads, one source each: the grid reads the search stream (`useBrowseSearch`,
 * enabled by a term); the home reads the bounded index feed
 * (`useBrowseIndexFeed`). Relay data comes from the read seam (ctx.stream
 * caught-up event), never fabricated.
 *
 * THERE IS NO TAG FILTER. A category row's `See all →` writes the value as the
 * **keyword**, so the read is always a term. The service searches `all_tags`
 * alongside the title and the body, so a seller's tag is still reachable as a
 * keyword — and relevance ranking orders what an index filter used to narrow.
 * This removes the empty-term state, which was never a sentence, and the second
 * field a tag could be suggested from.
 */
export function BrowseIndexHost({ q, onNavigate, onWhyPlebeian }: BrowseIndexHostProps) {
	const [menuOpenId, setMenuOpenId] = useState<string | null>(null)

	// The results grid's own measured column count — the unit the scope-spacing
	// rule is stated in. The ref is handed to the grid element below.
	const { gridRef: resultsGridRef, columns: resultsGridColumns } = useResultsGridColumns()

	const searchQuery = useBrowseSearch(q, 100)
	const result = searchQuery.data ?? null
	/**
	 * What a still-running read has delivered so far. The settled result always
	 * wins: `progress` is a partial (its `complete` is literally `false`) and is
	 * only used while `data` is absent — which is exactly the window in which the
	 * UI used to show a skeleton for seconds.
	 */
	const progress = searchQuery.progress ?? null
	const products: BrowseProduct[] = result ? result.products : (progress?.products ?? [])
	const isStreamingProducts = !result && products.length > 0

	// The idle index's own feed: one bounded stream that supplies the wall
	// strips, the hero's measured facts and the category rows. It is the same
	// read the grid's cards come from, so nothing here is a second source.
	const feedQuery = useBrowseIndexFeed()
	const feed = feedQuery.data ?? null

	// The wall's sellers, resolved in one batched profile read: a strip tile
	// states the seller's name, not a pubkey prefix. The read is unconditional
	// (hooks cannot be called inside the idle branch) and covers exactly the
	// listings the wall can draw.
	const wallProducts = (feed?.products ?? []).slice(0, IDLE_WALL_LIMIT)
	const wallSellerNames = useProfileNames(wallProducts.map((product) => product.pubkey))

	/** A seller's page — the same `/profile/<pubkey>` convention as `ui/nostr/identity.tsx`. */
	const sellerHrefFor = (pubkey: string): string => `/profile/${encodeURIComponent(pubkey)}`

	// Handlers
	/**
	 * Going somewhere from the hero. The first character typed in the hero's
	 * field ends the idle state; the term is written to `?q=`, which is the only
	 * place the browse state lives. The app bar's own field is mounted by the
	 * frame and never unmounts, so it is already showing the same term above
	 * this page.
	 */
	const handleSearchGo = () => {
		onNavigate({ q })
	}

	/**
	 * A plain left click on a result card reports the pick to the search service:
	 * the query, the listing's canonical coordinate and the row's 1-based rank in
	 * the rendered list. Fire-and-forget — the link navigates regardless, and a
	 * failed report never reaches React (see `browseClickBeacon.ts`). The card
	 * only calls this for a plain click; modifier-clicks never reach it.
	 */
	const handleResultClick = (id: string) => {
		recordBrowseResultClick(browseResultClickPayload(products, id, q))
	}

	/**
	 * A category row: its `See all →` browses that category **as a keyword**.
	 * The value is the term, not a tag filter — the service searches `all_tags`
	 * alongside the title and the body, so the category's listings are reached
	 * by relevance rather than by an exact-match filter that could only narrow
	 * them.
	 */
	const handleCategorySeeAll = (category: string) => {
		onNavigate({ q: category })
	}

	/** The idle wall / hero CTA: the category section is what "Browse products" names. */
	const handleBrowseProducts = () => {
		document.getElementById(CATEGORY_SECTION_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
	}

	const handleMenuToggle = (id: string) => {
		setMenuOpenId((prev) => (prev === id ? null : id))
	}

	/**
	 * "Copy link" copies the listing's canonical product path — the same URL the
	 * card's own anchor navigates to — not this page's query state.
	 */
	const handleCopyLink = (product: BrowseProduct) => {
		void copyToClipboard(new URL(browseProductHref(product), window.location.origin).toString())
		setMenuOpenId(null)
	}

	// Relay state — the settled read's eose/pending arrays, or the running
	// read's own relay frames while it is still going. Both are the same
	// vocabulary (answered / not answered), so the indicator's in-flight counts
	// are the read's counts, not a placeholder.
	const eoseRelays = result ? result.eose : (progress?.relaysAnswered ?? [])
	const pendingRelays = result
		? result.pending
		: (progress?.relaysSeen ?? []).filter((relay) => !(progress?.relaysAnswered ?? []).includes(relay))
	/**
	 * The read's per-relay lines — the ONE source the chip, its popover and the
	 * footer all read. The settled read's own (`result.relays`, each relay with
	 * its state, `asked` and `products`) when it states them; otherwise
	 * synthesised from the seam's `eose` / `pending` (the same vocabulary, one
	 * step coarser: answered vs not). A still-running read has only its own relay
	 * frames, so the same synthesis runs over `progress`.
	 */
	const relayDetails: RelayDetail[] = result?.relays
		? result.relays
		: [
				...eoseRelays.map((relay): RelayDetail => ({ relay, state: 'answered' })),
				...pendingRelays.map((relay): RelayDetail => ({ relay, state: 'failed' })),
			]
	// One summary, computed once: the indicator's verdict line, the popover head
	// and the footer's summary all state THESE numbers, so they cannot disagree.
	const relayTotals = {
		answered: relayDetails.filter((relay) => relay.state === 'answered').length,
		total: relayDetails.length,
		products: products.length,
	}
	const totalRelays = relayTotals.total
	const respondedCount = relayTotals.answered

	/**
	 * What the settled read could not show — the footnote's own list, and the
	 * counts the popover discloses. Empty (and undefined on a still-running read)
	 * is a statement, never a default: the disclosure line only appears once the
	 * read has a verdict to disclose.
	 *
	 * The list is the read's own: the index's MARK (confirmed gone, with the time
	 * checked) unioned with the rows this read painted from the index and no relay
	 * delivered. Both are already one entry per listing address — the client hands
	 * the union, deduped.
	 */
	const unavailable: readonly UnavailableListing[] = result?.unavailable ?? []
	const unverified = unverifiedCounts(unavailable)

	/**
	 * The page's completeness: how many rows the page holds, and how many the
	 * whole set has. `candidateCount` is the index's real total; the page's own
	 * rows plus the rows its caps kept out is the floor when the index stated no
	 * total. A truncated scan makes the page partial too, whatever the counts say.
	 */
	const pageRows = relayTotals.products
	const totalRows = Math.max(result?.candidateCount ?? pageRows, pageRows + (result?.overflowCount ?? 0))
	// The page is the whole set only when nothing says otherwise: a larger
	// candidate total, rows its caps kept out, or a scan that could not even
	// read the index.
	const pageIsWholeSet = !result?.truncated && totalRows <= pageRows

	// The page's own rows: the SETTLED frame's page when it states one, else the
	// running read's own snapshot (`progress.rows`). A provider-partial states its
	// page, so the bucket cards paint with the `search` frame — before any relay
	// answers — and the settled result then replaces them in place. It is absent
	// on the local provider (which interleaves nothing) and on a snapshot that has
	// not reached the frame; the flat `products` render as single cards instead.
	// An empty list counts as absent too: falling back keeps the grid from
	// painting blank over listings that did arrive.
	const frameRows: BrowseSearchRow[] | null = result?.rows?.length ? result.rows : progress?.rows?.length ? progress.rows : null

	// The frame's rows arranged for the grid's CURRENT column count. The spacing
	// rule is stated in GRID ROWS (the client's `SCOPE_ROWS_BEFORE_FIRST` /
	// `SCOPE_ROWS_BETWEEN`), and only the renderer knows the count — so placement
	// is the host's, applied here and nowhere else. Product rows keep their order
	// and positions; a scope row that cannot yet take its place is deferred, never
	// dropped. Memoised on the two inputs so a re-render at the same column count
	// does not re-permute the page.
	const rows: BrowseSearchRow[] | null = useMemo(
		() => (frameRows ? spaceScopeRows(frameRows, resultsGridColumns) : null),
		[frameRows, resultsGridColumns],
	)

	// Empty state hints — real data only
	const EMPTY_HINTS = [{ label: 'local index empty' }]

	/**
	 * The idle index: no term. The results state is a *search* state, so only a
	 * term can leave the home; a home tile is a link to the listing's own page.
	 */
	const isIdle = !q.trim()

	/**
	 * The hero's placeholder states what this index loaded — the frame's
	 * "Search 3,418 items" is that count, never a market total. Without the read
	 * there is no number to state, so the field keeps the plain copy.
	 */
	const heroPlaceholder =
		feed?.stats?.products !== undefined
			? `Search ${feed.stats.products.toLocaleString('en-US')} items — try “ceramic”, “oak bowl”, or a seller’s npub`
			: undefined

	// The idle wall: the loaded listings, split either side of the hero. Each
	// tile carries its own image, title, price and resolved seller name, and its
	// href is the listing's canonical product path (the feed's own default).
	const wall = isIdle ? feedStrips(wallProducts, IDLE_WALL_LIMIT, (pubkey) => wallSellerNames.get(pubkey)) : []

	const hasResults = rows !== null || products.length > 0

	// Relay indicator — always present, with the read's own fetching state.
	// `loading` covers the whole streamed read (react-query's isLoading is true
	// until the query resolves), so the verdict wording cannot appear while
	// products are still arriving; `incomplete` covers a read that stopped
	// without a verdict. It is one line between two rules, centred in the grid
	// container; the rules are the cards' own 1px `border` hairline.
	const relayIndicator = (
		<div data-slot="relay-stats-line" className="flex items-center gap-4">
			<span aria-hidden="true" className="h-px flex-1 bg-border-default" />
			<RelayIndicator
				className="shrink-0"
				responded={relayTotals.answered}
				totalProducts={relayTotals.products}
				relays={relayDetails}
				// The disclosure is a SETTLED read's to make: while the read is
				// running there is no "could not be verified" list yet, so the
				// popover omits the line rather than claiming every result arrived.
				unverified={result ? unverified : undefined}
				loading={searchQuery.isLoading}
				incomplete={Boolean(result?.incomplete)}
			/>
			<span aria-hidden="true" className="h-px flex-1 bg-border-default" />
		</div>
	)

	/**
	 * One card for one listing, with the host's own wiring: its canonical product
	 * path, the seller's profile link, the click report and the row menu. The
	 * caller supplies the `key`, because the same listing can appear in more than
	 * one scope row and the keys must stay unique across the grid.
	 */
	const resultCard = (product: BrowseProduct, key: string): ReactNode => (
		<BrowseResultCard
			key={key}
			product={product}
			href={browseProductHref(product)}
			sellerHref={sellerHrefFor(product.pubkey)}
			onSelect={handleResultClick}
			onThreeDots={() => handleMenuToggle(cardKey(product))}
			onCopyLink={() => handleCopyLink(product)}
			menuOpen={menuOpenId === cardKey(product)}
		/>
	)

	/**
	 * The grid's children, in the order `rows` states. When `rows` is present the
	 * page's own rows ARE the render order — already arranged for the grid's
	 * measured column count by {@link spaceScopeRows} — so a single card per
	 * listing and a full-width scope CARD (spanning every track) per seller /
	 * collection / category, drawing that row's own sample listings as small
	 * previews. Without `rows` the flat `products` are single cards.
	 */
	const cards: ReactNode = rows
		? rows.map((row, rowIndex) =>
				row.kind === 'product' ? (
					resultCard(row.product, cardKey(row.product))
				) : (
					<div key={`scope-${rowIndex}`} data-slot="search-scope-row" style={SCOPE_ROW_SPAN_STYLE}>
						<BrowseScopeRow row={row} />
					</div>
				),
			)
		: products.map((product) => resultCard(product, cardKey(product)))

	// There is no empty-term browse any more, so there is no "nothing under
	// <category>" copy to write: every browse carries a term, and the grid's own
	// empty state names it.
	const emptyCopy = {}

	/**
	 * The loading state and the results share ONE grid element: the skeleton
	 * placeholders are the grid's own items while nothing has arrived, and the
	 * cards replace them in place. The tracks therefore never shift when the
	 * products land. Once cards stream in, they ARE the loading state.
	 */
	const showResultsSkeleton = searchQuery.isLoading && !isStreamingProducts

	/**
	 * The home page: hero (with its large field), the wall strips read from the
	 * feed, and the browse-by-category rows the CTA scrolls to. It is the base
	 * state of the index — a search leaves it.
	 */
	const homeBody = (
		<>
			{/* Idle index: hero (with the large field), wall strips read from the
					    feed, and the browse-by-category rows below them. */}
			<BrowseIdle
				stats={feed?.stats}
				searchSlot={
					<SearchField
						value={q}
						placeholder={heroPlaceholder}
						onChange={(value) => onNavigate({ q: value })}
						onGo={handleSearchGo}
						size="hero"
					/>
				}
				onBrowseProducts={handleBrowseProducts}
				onWhyPlebeian={onWhyPlebeian}
				stripsAbove={wall.slice(0, IDLE_WALL_ABOVE)}
				stripsBelow={wall.slice(IDLE_WALL_ABOVE)}
			/>

			{/* Browse by category — the rows the `Browse products` CTA scrolls to */}
			<div id={CATEGORY_SECTION_ID} className="max-w-[1120px] mx-auto px-4 lg:px-6 pb-12">
				<CategoryRows isLoading={feedQuery.isLoading && !feed} isError={feedQuery.isError && !feed}>
					{(feed?.rows ?? []).map((row) => (
						<CategoryRow
							key={row.category}
							title={row.category}
							count={row.items.length}
							onSeeAll={() => handleCategorySeeAll(row.category)}
						>
							{row.items.slice(0, CATEGORY_ROW_LIMIT).map((product) => (
								<BrowseResultCard
									key={product.id}
									product={product}
									href={browseProductHref(product)}
									sellerHref={sellerHrefFor(product.pubkey)}
									onThreeDots={() => handleMenuToggle(product.id)}
									onCopyLink={() => handleCopyLink(product)}
									menuOpen={menuOpenId === product.id}
								/>
							))}
						</CategoryRow>
					))}
				</CategoryRows>
			</div>
		</>
	)

	// Render — one tree, two states
	//
	// The frame's `AppBar` draws the nav band and its search field, once, above
	// every route. This host draws only the page: `q` still changes on every
	// keystroke, and the hero's own large field is the only branch-scoped field
	// on the surface.
	return (
		<div className="min-h-screen bg-background">
			{/* Page-level art mount: the SVG sprite + the eight material classes */}
			<ProductArtMount />

			{isIdle ? (
				homeBody
			) : (
				<main className="max-w-[1120px] mx-auto px-4 lg:px-6 py-4">
					{/* Relay stats line — centred in the container, between two rules */}
					{relayIndicator}

					{/* Results — one plain grid, whose own element also holds the
					    skeleton placeholders while the read is still arriving, so the
					    tracks never shift when the cards land. */}
					{(showResultsSkeleton || hasResults) && (
						<div ref={resultsGridRef} data-slot="results-grid" className={RESULTS_GRID_CLASS} style={RESULTS_GRID_STYLE}>
							{showResultsSkeleton ? <SkeletonGrid rows={8} bare /> : cards}
						</div>
					)}

					{/* Footnote — the listings the read could not verify. They are NOT
					    cards in the grid (the settled products dropped them), so they
					    are named here instead, muted, behind a disclosure. */}
					{result && unavailable.length > 0 && <UnavailableFootnote listings={unavailable} unverified={unverified} />}

					{/* Footer — the end of the results, stated honestly, once the read
					    has a verdict. A read that stopped early has none, so it states
					    nothing here rather than claiming the end. */}
					{result && !result.incomplete && (
						<ResultsFooter
							answered={relayTotals.answered}
							totalRelays={relayTotals.total}
							products={relayTotals.products}
							pageRows={pageRows}
							totalRows={totalRows}
							wholeSet={pageIsWholeSet}
						/>
					)}

					{/* Error state — dead search (all relays failed) */}
					{searchQuery.isError && respondedCount === 0 && (
						<DeadSearchError
							totalRelays={totalRelays}
							pendingCount={pendingRelays.length}
							message="All relays failed. Check your connection and try again."
							onRetry={() => handleSearchGo()}
						/>
					)}

					{searchQuery.isError && respondedCount > 0 && <EmptyStateBrowse query={q} headline="The search errored." hints={EMPTY_HINTS} />}

					{/* Empty marketplace — every relay answered, none matched. A read
					    that stopped early (`incomplete`) has no verdict, so it never
					    renders this: "nothing matched" would be a claim it cannot make.
					    Nor does it render when listings could not be VERIFIED — those
					    are not "no match", they are an unanswered question. */}
					{!searchQuery.isLoading &&
						result &&
						result.products.length === 0 &&
						unavailable.length === 0 &&
						!result.incomplete &&
						!searchQuery.isError && <EmptyStateBrowse query={q} hints={EMPTY_HINTS} {...emptyCopy} />}
				</main>
			)}

			{/* Inject shimmer keyframes into DOM (art module CSS) */}
			<style dangerouslySetInnerHTML={{ __html: SKELETON_SHIMMER_CSS }} />
		</div>
	)
}
