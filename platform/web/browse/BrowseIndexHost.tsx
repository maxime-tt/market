/**
 * platform/web/browse/BrowseIndexHost.tsx — The Browse index host.
 *
 * Wires the Browse shell to real reads (relay status, search/results stream,
 * facets). Renders all Phase-2 states:
 * - Idle: full-bleed wall strips above and below the hero
 * - Search results: grid with skeleton shimmer, empty marketplace, relay indicator
 * - Relay error: expanding per-relay detail popover; dead-search error panel
 * - Tag-filtered: the bucket line — tags and sellers, each ADDING its value to
 *   the query; when the index scan was capped, one line disclosing it and the
 *   way past it.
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
 * One tree, never one branch per state: the frame's `AppBar` owns the search
 * field in every state (it is mounted once by the root layout and never
 * unmounts), so typing cannot unmount the focused input when the first character
 * flips the page. The home's own large field is the idle frame's affordance and
 * is page content: it commits the same `q`, and it is the only branch-scoped
 * search on the surface.
 */

import { useState, type ReactNode } from 'react'
import { SearchField } from '@ui/browse/search-field'
import { ProductCard, type CardPresentation } from '@ui/browse/product-card'
import { BrowseIdle } from '@ui/browse/browse-idle'
import { CategoryRow, CategoryRows } from '@ui/browse/category-rows'
import { SkeletonGrid } from '@ui/browse/skeleton-grid'
import { EmptyStateBrowse } from '@ui/browse/empty-state-browse'
import { ProductArtMount, SKELETON_SHIMMER_CSS } from '@ui/browse/art'
import { RelayIndicator, DeadSearchError, TagFilterBadge } from '@ui/browse/relay-error'
import { SearchBucketLine, ScanTruncationNotice, isBucketActive, type Bucket } from '@ui/browse/search-buckets'
import { formatPriceUnit } from '@ui/utils/format'
import { useBrowseSearch, useBrowseFacets } from '@platform/web/browse/browseQuery'
import { browseResultClickPayload, recordBrowseResultClick } from '@platform/web/browse/browseClickBeacon'
import { browseProductHref, materialForPubkey, type BrowseFacet, type BrowseProduct } from '@platform/web/browse/browseProductMap'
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
 * its tracks, never its children, so the layout is the same whatever the
 * viewport does. `minmax(0, 320px)` caps the track at the card width while
 * letting it follow a viewport narrower than one card (the phone case) instead
 * of overflowing; `justify-content: center` puts the leftover width into the
 * side margins. The classes and style are shared by the loading and settled
 * states, so the same element holds the placeholders and the cards.
 */
const RESULTS_GRID_CLASS = 'grid gap-5 mt-5'
const RESULTS_GRID_STYLE = {
	gridTemplateColumns: 'repeat(auto-fit, minmax(0, 320px))',
	justifyContent: 'center',
} as const

/**
 * How many facet pills the fallback row shows. The service caps `suggested` at
 * eight, so the "more" control reveals at most two more — this cap is display,
 * not a claim about the market.
 *
 * The row itself is a fallback: see `BucketFrameFields` below.
 */
const FACET_PILL_LIMIT = 6

/**
 * The `search` frame's bucket fields, read structurally.
 *
 * `BrowseSearchResult` is being widened to carry `buckets` and `truncated` by the
 * client's own change; this host only needs the two optional fields, and reading
 * them this way says exactly what it reads instead of asserting a shape the type
 * does not carry yet. Delete the cast once the type states them.
 *
 * `scanned` is the reach the scan actually got to (the "first N" the buckets
 * describe); `candidateCount` is what the index said the set was. They differ
 * only when the scan was capped, which is the case the disclosure exists for.
 */
interface BucketFrameFields {
	buckets?: readonly Bucket[]
	truncated?: boolean
	scanned?: number
	candidateCount?: number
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
	presentation?: CardPresentation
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
function BrowseResultCard({
	product,
	presentation,
	menuOpen,
	href,
	sellerHref,
	onSelect,
	onThreeDots,
	onCopyLink,
}: BrowseResultCardProps) {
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
			presentation={presentation}
			menuOpen={menuOpen}
			onSelect={onSelect}
			onThreeDots={onThreeDots}
			onCopyLink={onCopyLink}
		/>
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
 * - Query results → RelayIndicator + card grid (with the service's facet pills)
 *
 * Two reads, one source each: the grid reads the search stream (`useBrowseSearch`,
 * enabled by a term); the home reads the bounded index feed
 * (`useBrowseIndexFeed`). Relay data comes from the read seam (ctx.stream
 * caught-up event), never fabricated.
 *
 * THERE IS NO TAG FILTER. A category row's `See all →` and a facet pill both
 * write the value as the **keyword**, so the read is always a term. The service
 * searches `all_tags` alongside the title and the body, so a seller's tag is
 * still reachable as a keyword — and relevance ranking orders what an index
 * filter used to narrow. Two things this removes: the empty-term state (which
 * was never a sentence, and which let the facet probe answer over the whole
 * index — the Health/Pharma pills on a Bitcoin page), and the second field a
 * tag could be suggested from.
 *
 * The bucket line is the service's own derivation over the documents it scanned
 * — tags and sellers alike, each with the count measured over the set itself —
 * and choosing one ADDS its value to the term. There is no tag filter:
 * `suggested` facet pills remain only as a one-release fallback for a frame that
 * carries no buckets, because a facet count is computed over a candidate
 * superset and over-reports what the set actually holds.
 */
export function BrowseIndexHost({ q, onNavigate, onWhyPlebeian }: BrowseIndexHostProps) {
	const [menuOpenId, setMenuOpenId] = useState<string | null>(null)
	const [facetsExpanded, setFacetsExpanded] = useState(false)

	// The facet probe: the term with NO filter, so the pill list cannot rotate as
	// the visitor selects one of its pills. It is now always scoped, because
	// there is no empty-term state for it to run against the whole index.
	const facetsQuery = useBrowseFacets(q, Boolean(q.trim()))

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
	const totalRelays = eoseRelays.length + pendingRelays.length
	const respondedCount = eoseRelays.length
	const relayDetails: Array<{ relay: string; status: 'responded' | 'pending' }> = [
		...eoseRelays.map((r: string) => ({ relay: r, status: 'responded' as const })),
		...pendingRelays.map((r: string) => ({ relay: r, status: 'pending' as const })),
	]

	// Facet pills — the service's own market-scoped counts, from the unfiltered
	// probe. The results read is never the source: once a filter is selected it
	// would answer with that filter's own facet list, rotating the pills out
	// from under the person who just picked one.
	const facets: BrowseFacet[] = facetsQuery.data ?? []
	const visibleFacets = facetsExpanded ? facets : facets.slice(0, FACET_PILL_LIMIT)

	// Buckets — the narrowing options the service derived from the documents its
	// scan read. Unlike a facet pill's count, a bucket's count is measured over
	// the set itself (the facet is computed over a candidate superset and
	// over-reports by up to 22%), so this line is what the grid's own numbers
	// agree with. Read structurally; see `BucketFrameFields`.
	const frame = result as unknown as BucketFrameFields | null
	const frameBuckets: readonly Bucket[] = frame?.buckets ?? []
	const scanTruncated = frame?.truncated === true

	// A seller bucket narrows by its pubkey but must SHOW the name — resolved
	// through the same batched profile read the cards use (`useProfileNames`,
	// which is `getNormalizedProfileDisplayName` over each profile), so the pill
	// and the card for that seller cannot disagree about who they are. The read
	// is unconditional: hooks cannot be called inside a branch.
	const bucketSellerPubkeys = frameBuckets.filter((bucket) => bucket.dimension === 'seller').map((bucket) => bucket.value)
	const bucketSellerNames = useProfileNames(bucketSellerPubkeys)
	const bucketsWithNames: Bucket[] = frameBuckets.map((bucket) =>
		bucket.dimension === 'seller' && !bucket.label ? { ...bucket, label: bucketSellerNames.get(bucket.value) } : bucket,
	)

	/**
	 * A bucket narrows **in place**: its value is added to the term, never
	 * substituted for it, so choosing one keeps the search the person was in.
	 *
	 * An already-active value is a no-op rather than a toggle. Removing a word
	 * from a free-text query is the field's job, and a pill that deletes text is
	 * a second mechanism — the same reason there is no tag filter here at all.
	 */
	const handleNarrow = (value: string) => {
		if (isBucketActive(q, value)) return
		const term = q.trim()
		onNavigate({ q: term ? `${term} ${value}` : value })
	}

	// The disclosure is NOT conditioned on the buckets: a capped scan with no
	// surviving buckets still has to say so, or a person reads silence as
	// completeness.
	const truncationNotice = <ScanTruncationNotice truncated={scanTruncated} scanned={frame?.scanned} total={frame?.candidateCount} />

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

	const hasResults = products.length > 0

	// Relay indicator — always present, with the read's own fetching state.
	// `loading` covers the whole streamed read (react-query's isLoading is true
	// until the query resolves), so the verdict wording cannot appear while
	// products are still arriving; `incomplete` covers a read that stopped
	// without a verdict.
	const relayIndicator = (
		<RelayIndicator
			responded={respondedCount}
			totalProducts={products.length}
			relays={relayDetails}
			loading={searchQuery.isLoading}
			incomplete={Boolean(result?.incomplete)}
		/>
	)

	// The result cards — the grid's children. While the read is still running
	// these are the products delivered so far; the settled result replaces the
	// list wholesale when it lands. Each is an anchor on its own canonical
	// product path; a plain click reports the pick (above) and navigates.
	const cards: ReactNode = products.map((product) => (
		<BrowseResultCard
			key={product.id}
			product={product}
			href={browseProductHref(product)}
			sellerHref={sellerHrefFor(product.pubkey)}
			onSelect={handleResultClick}
			onThreeDots={() => handleMenuToggle(product.id)}
			onCopyLink={() => handleCopyLink(product)}
			menuOpen={menuOpenId === product.id}
		/>
	))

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
									presentation="row"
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
					{/* Relay indicator — under the search area */}
					{relayIndicator}

					{/* The bucket line — tags and sellers, narrowing in place. It
					    replaces the facet pills whenever the service sends buckets;
					    the pills below are the one-release fallback for a frame
					    that carries only `suggested`. */}
					<div data-slot="browse-buckets">
						<SearchBucketLine buckets={bucketsWithNames} query={q} onNarrow={handleNarrow} />
						{truncationNotice}
					</div>

					{/* Facet pills — the fallback row, kept while the service still
					    sends `suggested` alongside the buckets. */}
					{frameBuckets.length === 0 && facets.length > 0 && (
						<div
							data-slot="browse-facets"
							className={
								facetsExpanded
									? 'mt-3 flex flex-nowrap items-center gap-2 overflow-x-auto pb-1'
									: 'mt-3 flex flex-wrap items-center gap-2'
							}
						>
							{visibleFacets.map((facet) => (
								<TagFilterBadge
									key={`${facet.field}:${facet.value}`}
									label={facet.value}
									count={facet.count}
									// A pill is the term now, so "active" is the term matching it
									// and toggling off is an empty term — the same mechanism
									// as the search field, not a second one.
									active={q.trim().toLowerCase() === facet.value.toLowerCase()}
									onToggle={() =>
										onNavigate({ q: q.trim().toLowerCase() === facet.value.toLowerCase() ? '' : facet.value })
									}
								/>
							))}
							{facets.length > FACET_PILL_LIMIT && (
								<button
									type="button"
									data-slot="browse-facets-more"
									data-testid="widget-browse-facets-more"
									aria-expanded={facetsExpanded}
									className="h-7 shrink-0 px-3 rounded-full border border-border-default text-xs text-text-mid cursor-pointer transition-colors hover:text-text-high"
									onClick={() => setFacetsExpanded((prev) => !prev)}
								>
									{facetsExpanded ? 'less' : 'more'}
								</button>
							)}
						</div>
					)}

					{/* Results — one plain grid, whose own element also holds the
					    skeleton placeholders while the read is still arriving, so the
					    tracks never shift when the cards land. */}
					{(showResultsSkeleton || hasResults) && (
						<div data-slot="results-grid" className={RESULTS_GRID_CLASS} style={RESULTS_GRID_STYLE}>
							{showResultsSkeleton ? <SkeletonGrid rows={8} bare /> : cards}
						</div>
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
					    renders this: "nothing matched" would be a claim it cannot make. */}
					{!searchQuery.isLoading && result && result.products.length === 0 && !result.incomplete && !searchQuery.isError && (
						<EmptyStateBrowse query={q} hints={EMPTY_HINTS} {...emptyCopy} />
					)}
				</main>
			)}

			{/* Inject shimmer keyframes into DOM (art module CSS) */}
			<style dangerouslySetInnerHTML={{ __html: SKELETON_SHIMMER_CSS }} />
		</div>
	)
}
