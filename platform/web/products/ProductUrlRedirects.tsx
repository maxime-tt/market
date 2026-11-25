/**
 * Clean product URLs (ADR-0047): resolving a URL to its listing, and the
 * redirect for old product links.
 */
import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, useNavigate, useRouterState } from '@tanstack/react-router'
import { ProductLoadErrorState, ProductLoadingState, ProductNotFoundState } from '@ui/products/product-page-views'
import { productKeys } from '@sdk/core/query/queryKeyFactory'
import {
	isCanonicalPath,
	parseLegacyProductRef,
	parseProductSlug,
	productPath,
	type LegacyProductRef,
} from '@sdk/commerce/products/productUrls'
import { ProductsBrowsePage } from '@platform/web/products/ProductsBrowsePage'
import {
	liveLegacyDeps,
	liveProductResolveDeps,
	productResolveKeys,
	type ProductEvent,
	resolveLegacyProduct,
	resolveProductByCode,
} from '@platform/web/products/productUrlResolve'

/** Definitive: the index knew the address and every relay answered without it (or the slug is invalid). */
export class ProductNotResolvedError extends Error {
	constructor() {
		super('Product not found')
	}
}

/**
 * Non-definitive: neither the index nor the scans could establish an answer
 * (the index did not know the code and the relays were slow). Retrying may
 * help, so this is the one case that keeps the retry budget.
 */
class ProductResolveIncompleteError extends Error {
	constructor() {
		super('Product lookup did not finish')
	}
}

/**
 * The service said `unknown` and the scans also failed: the relays holding the
 * listing did not answer. Never rendered as "not found" (ADR-0054 D5).
 */
export class ProductUnreachableError extends Error {
	constructor() {
		super('Product unreachable')
	}
}

/** Relays can be slow to connect; a few spaced retries before "not found". */
const RESOLVE_RETRIES = 3
const resolveRetryDelay = (attempt: number) => 1500 * (attempt + 1)

/**
 * Seed the single-product cache so the product page reuses the resolved
 * event instead of fetching it again by id.
 */
function useSeedProductDetail(event: ProductEvent | null | undefined) {
	const queryClient = useQueryClient()
	useEffect(() => {
		if (event?.id && !queryClient.getQueryData(productKeys.details(event.id))) {
			queryClient.setQueryData(productKeys.details(event.id), event)
		}
	}, [event, queryClient])
}

/**
 * Replace the address bar with the listing's canonical path when it differs.
 * `ownPath` is the URL this page was opened at: the replace only happens while
 * the address bar still shows it, so leaving the page (a breadcrumb, the back
 * button) is never pulled back to the product.
 */
function useCanonicalReplace(event: ProductEvent | null | undefined, ownPath: string) {
	const navigate = useNavigate()
	const pathname = useRouterState({ select: (state) => state.location.pathname })
	const canonical = event ? productPath(event) : null
	const onOwnPath = samePath(pathname, ownPath)
	useEffect(() => {
		if (canonical && onOwnPath && !isCanonicalPath(pathname, canonical)) {
			void navigate({ href: canonical, replace: true })
		}
	}, [canonical, onOwnPath, pathname, navigate])
	return canonical
}

function samePath(pathname: string, ownPath: string): boolean {
	const normalise = (path: string) => {
		let decoded = path
		try {
			decoded = decodeURIComponent(path)
		} catch {
			// Keep the raw path.
		}
		return decoded.replace(/\/+$/, '').toLowerCase()
	}
	return normalise(pathname) === normalise(ownPath)
}

/** Resolve `/products/<category>/<title>-<code>` to its listing. */
export function useProductFromUrl(category: string, slug: string) {
	const queryClient = useQueryClient()
	const parsed = parseProductSlug(slug)
	const query = useQuery({
		queryKey: productResolveKeys.code(parsed?.code ?? ''),
		enabled: !!parsed,
		queryFn: async () => {
			if (!parsed) throw new ProductNotResolvedError()
			const outcome = await resolveProductByCode(
				{ code: parsed.code, categorySlug: category.toLowerCase(), titleSlug: parsed.titleSlug },
				liveProductResolveDeps(queryClient),
			)
			if (outcome.event) return outcome.event
			// The index proved absence: this is definitive, so it must not burn retries.
			if (outcome.serviceStatus === 'absent') throw new ProductNotResolvedError()
			// The index knew the address but its relays did not answer, and neither did ours.
			if (outcome.serviceStatus === 'unknown') throw new ProductUnreachableError()
			// Not indexed and the scans came up empty: not proof of absence, so retry.
			throw new ProductResolveIncompleteError()
		},
		staleTime: 300000,
		retry: (failureCount, error) =>
			!(error instanceof ProductNotResolvedError || error instanceof ProductUnreachableError) && failureCount < RESOLVE_RETRIES,
		retryDelay: resolveRetryDelay,
	})
	useSeedProductDetail(query.data)
	const canonical = useCanonicalReplace(query.data, `/products/${category}/${slug}`)
	return { ...query, invalidSlug: !parsed, canonical }
}

/** `/products/<64-hex id>` and `/products/<naddr>`: load the listing, then move to its canonical URL. */
export function LegacyProductRedirect({ segment, productRef }: { segment: string; productRef: LegacyProductRef }) {
	const queryClient = useQueryClient()
	const query = useQuery({
		queryKey: productResolveKeys.legacy(segment),
		queryFn: async () => {
			const event = await resolveLegacyProduct<ProductEvent>(productRef, liveLegacyDeps())
			if (!event) throw new ProductNotResolvedError()
			return event
		},
		staleTime: 300000,
		// The old route kept retrying while relays warmed up; keep that.
		retry: (failureCount) => failureCount < 20,
		retryDelay: (attempt) => Math.min(500 + attempt * 750, 5000),
	})
	useSeedProductDetail(query.data)
	useCanonicalReplace(query.data, `/products/${segment}`)

	if (query.data || query.isLoading || query.isFetching) return <ProductLoadingState />
	if (query.error instanceof ProductNotResolvedError) return <ProductNotFoundState />
	return (
		<ProductLoadErrorState
			message={query.error instanceof Error ? query.error.message : 'Please try again.'}
			onRetry={() => queryClient.invalidateQueries({ queryKey: productResolveKeys.legacy(segment) })}
		/>
	)
}

const categoryRoute = getRouteApi('/products/$category/')

/** `/products/<segment>`: an old product link, or else a category page. */
export function ProductsCategoryHost() {
	const { category } = categoryRoute.useParams()
	const legacy = parseLegacyProductRef(category)
	if (legacy) return <LegacyProductRedirect segment={category} productRef={legacy} />
	return <ProductsBrowsePage categorySlug={category.toLowerCase()} />
}
