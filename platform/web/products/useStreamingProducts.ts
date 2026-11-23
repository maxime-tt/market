import { useState, useEffect, useRef, useCallback } from 'react'
import { ndkActions, ndkStore } from '@platform/web/ndk/ndkStore'
import { testLabelStore } from '@platform/web/config/testLabelsStore'
import { filterBlacklistedEvents } from '@sdk/config/blacklist'
import { isProductInStock } from '@platform/web/products/productQuery'
import { collectTestLabelCoordinates, filterTestLabeledEvents } from '@sdk/config/testLabelFilters'
import { fetchTestLabels } from '@platform/web/config/testLabelsBinding'
import type { NDKEvent, NDKFilter } from '@platform/web/readContext'
import { useStore } from '@tanstack/react-store'
import { useQueryClient } from '@tanstack/react-query'
import { ssrStreamSeedKey } from '@platform/web/ssr/ssrPayload'

interface UseStreamingProductsOptions {
	/** Maximum number of products to stream */
	limit?: number
	/** Optional tag to filter products by */
	tag?: string
	/** Whether to include hidden products */
	includeHidden?: boolean
	/** Whether to show out of stock products */
	showOutOfStock?: boolean
	/** Whether to hide pre-order products */
	hidePreorder?: boolean
	/** Country name to filter products by location */
	country?: string
}

interface UseStreamingProductsReturn {
	/** Products received so far, sorted by created_at desc */
	products: NDKEvent[]
	/** Whether we're still actively receiving products */
	isStreaming: boolean
	/** Whether NDK is connected */
	isConnected: boolean
	/** Number of products received */
	count: number
}

/** Buffer window for batching test-label checks during streaming (ms) */
const TEST_LABEL_STREAM_FLUSH_MS = 250

/**
 * Hook that streams products progressively as they arrive from relays.
 * Products appear in small batches as events are received, rather than waiting
 * for all — each batch gets a batched test-label check before rendering
 * (ADR-0009), so labeled items never flash into the feed.
 */
export function useStreamingProducts({
	limit = 500,
	tag,
	includeHidden = false,
	showOutOfStock = false,
	hidePreorder = false,
	country = '',
}: UseStreamingProductsOptions = {}): UseStreamingProductsReturn {
	const queryClient = useQueryClient()
	// ADR-0048: a server-rendered page starts from the list the server rendered,
	// so hydration matches and the list does not empty and refill. The seed only
	// applies to the default filters it was built with, and only once.
	const seedRef = useRef<{ tag: string | undefined; events: NDKEvent[] } | null | undefined>(undefined)
	if (seedRef.current === undefined) {
		const events = queryClient.getQueryData<NDKEvent[]>(ssrStreamSeedKey(tag))
		const defaults = !includeHidden && !showOutOfStock && !hidePreorder && !country
		seedRef.current = events?.length && defaults ? { tag, events: events.slice(0, limit) } : null
		if (seedRef.current) queryClient.removeQueries({ queryKey: ssrStreamSeedKey(tag), exact: true })
	}
	const [products, setProducts] = useState<NDKEvent[]>(() => seedRef.current?.events ?? [])
	const [isStreaming, setIsStreaming] = useState(true)
	const isConnected = useStore(ndkStore, (s) => s.isConnected)
	const showTestListings = useStore(testLabelStore, (s) => s.showTestListings)

	// Track seen event IDs to prevent duplicates
	const seenIds = useRef(new Set<string>())
	const subscriptionRef = useRef<{ stop: () => void } | null>(null)

	// Buffer incoming events so test-label checks can be batched per flush
	// window instead of issuing one relay query per event (ADR-0009).
	const pendingBufferRef = useRef<NDKEvent[]>([])
	const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const flushLockRef = useRef(false)

	// Stable per-event business filters (blacklist, visibility, stock, country)
	const passesBusinessFilters = useCallback(
		(event: NDKEvent): boolean => {
			// Filter out blacklisted products and authors
			if (filterBlacklistedEvents([event]).length === 0) return false

			// Check visibility
			const visibilityTag = event.tags.find((t) => t[0] === 'visibility')
			const visibility = visibilityTag?.[1] || 'on-sale'

			// Filter hidden products (unless includeHidden is true)
			if (!includeHidden && visibility === 'hidden') return false

			// Filter pre-order products (if hidePreorder is true)
			if (hidePreorder && visibility === 'pre-order') return false

			// Filter out-of-stock products (unless showOutOfStock is true)
			if (!showOutOfStock && !isProductInStock(event)) return false

			// Filter by country (match against location tag)
			if (country) {
				const location = event.tags.find((t) => t[0] === 'location')?.[1] || ''
				if (!location.toLowerCase().includes(country.toLowerCase())) return false
			}

			return true
		},
		[includeHidden, showOutOfStock, hidePreorder, country],
	)

	/**
	 * Drain the pending buffer: batch-fetch test labels for the buffered
	 * coordinates, then release the non-labeled events into the product list.
	 * Batching keeps feeds N+1-free; buffering until the flush avoids the
	 * appear-then-disappear flicker of per-event label checks.
	 */
	const flushPendingEvents = useCallback(async () => {
		if (flushLockRef.current) return
		flushLockRef.current = true
		try {
			while (pendingBufferRef.current.length > 0) {
				const buffered = pendingBufferRef.current
				pendingBufferRef.current = []

				const eligible = buffered.filter(passesBusinessFilters)
				if (eligible.length === 0) continue

				// Batch label check for this flush window, then sync store filter.
				// Skipped entirely when the user opted to reveal test listings.
				let nonLabeled = eligible
				if (!showTestListings) {
					const coordinates = collectTestLabelCoordinates(eligible)
					if (coordinates.length > 0) {
						try {
							await fetchTestLabels(coordinates)
						} catch (error) {
							console.warn('Test label fetch failed during streaming:', error)
						}
					}
					nonLabeled = filterTestLabeledEvents(eligible)
				}
				if (nonLabeled.length === 0) continue

				setProducts((prev) => {
					// One entry per listing, newest version: a streamed event can
					// replace the server's seed copy of the same listing (ADR-0048).
					const byKey = new Map<string, NDKEvent>()
					for (const event of [...prev, ...nonLabeled]) {
						const key = event.deduplicationKey()
						const existing = byKey.get(key)
						if (!existing || (event.created_at ?? 0) >= (existing.created_at ?? 0)) byKey.set(key, event)
					}
					const updated = [...byKey.values()]
					updated.sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
					return updated.slice(0, limit)
				})
			}
		} finally {
			flushLockRef.current = false
		}
	}, [limit, passesBusinessFilters, showTestListings])

	// Stable callback to buffer a product for the next flush window
	const addProduct = useCallback(
		(event: NDKEvent) => {
			const key = event.deduplicationKey()
			if (seenIds.current.has(key)) return
			seenIds.current.add(key)

			// Buffer the event; the flush window batches the label check
			pendingBufferRef.current.push(event)
			if (!flushTimerRef.current) {
				flushTimerRef.current = setTimeout(() => {
					flushTimerRef.current = null
					void flushPendingEvents()
				}, TEST_LABEL_STREAM_FLUSH_MS)
			}
		},
		[flushPendingEvents],
	)

	useEffect(() => {
		const ndk = ndkActions.getNDK()
		if (!ndk) {
			// NDK not ready yet - will re-run when connected
			return
		}

		// Reset state when filter changes. A server seed for these filters stays:
		// the stream adds to it and replaces newer versions instead.
		const seed = seedRef.current
		const keepSeed = !!seed && seed.tag === tag && !showOutOfStock && !hidePreorder && !country
		if (!keepSeed) seedRef.current = null
		setProducts(keepSeed ? seed.events : [])
		seenIds.current.clear()
		pendingBufferRef.current = []
		if (flushTimerRef.current) {
			clearTimeout(flushTimerRef.current)
			flushTimerRef.current = null
		}
		setIsStreaming(true)

		const filter: NDKFilter = {
			kinds: [30402],
			limit,
			...(tag && { '#t': [tag] }),
		}

		const subscription = ndk.subscribe(filter, {
			closeOnEose: true,
		})

		subscriptionRef.current = subscription

		subscription.on('event', (event: NDKEvent) => {
			addProduct(event)
		})

		subscription.on('eose', () => {
			// Flush whatever is still buffered before declaring the stream done
			void flushPendingEvents().finally(() => setIsStreaming(false))
		})

		subscription.on('close', () => {
			void flushPendingEvents().finally(() => setIsStreaming(false))
		})

		// Timeout fallback - stop streaming after 10s even if no EOSE
		const timeout = setTimeout(() => {
			void flushPendingEvents().finally(() => setIsStreaming(false))
		}, 10000)

		return () => {
			clearTimeout(timeout)
			if (flushTimerRef.current) {
				clearTimeout(flushTimerRef.current)
				flushTimerRef.current = null
			}
			pendingBufferRef.current = []
			subscription.stop()
			subscriptionRef.current = null
		}
	}, [isConnected, tag, limit, addProduct, showOutOfStock, hidePreorder, country, flushPendingEvents])

	return {
		products,
		isStreaming,
		isConnected,
		count: products.length,
	}
}
