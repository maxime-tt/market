import { EntityActionsMenu } from '@platform/web/permissions/EntityActionsMenu'
import { AddToListButton } from '@platform/web/lists/AddToListButton'
import { ImageCarousel } from '@ui/shared/image-carousel'
import { ImageViewerModal } from '@ui/shared/image-viewer-modal'
import { ItemGrid } from '@ui/shared/item-grid'
import { PriceDisplayHost as PriceDisplay } from '@platform/web/products/PriceDisplayHost'
import { ProductCardHost as ProductCard } from '@platform/web/products/ProductCardHost'
import { Comments } from '@platform/web/messaging/Comments'
import { ShippingSelector } from '@platform/web/shipping/ShippingSelector'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@ui/primitives/tabs'
import {
	AdultContentGate,
	ProductLoadErrorState,
	ProductLoadingState,
	ProductNotFoundState,
	ProductUnreachableState,
	ProductBuyPills,
	ProductFacts,
	ProductPurchasePanel,
} from '@ui/products/product-page-views'
import { UserCardHost } from '@platform/web/profiles/userCardHosts'
import { ZapButtonHost as ZapButton } from '@platform/web/payments/ZapButtonHost'
import { useBreakpoint } from '@platform/web/app/useBreakpoint'
import { useEntityPermissions } from '@platform/web/permissions/useEntityPermissions'
import {
	DEFAULT_DOCUMENT_TITLE,
	buildOgProductMeta,
	buildOwnedMetaEmissions,
	removeOwnedOgMetaTags,
	truncateForMeta,
} from '@sdk/commerce/products/ogTags'
import { authStore } from '@platform/web/auth/authStore'
import { cartActions, useCart, type RichShippingInfo } from '@platform/web/cart/cartStore'
import { ndkActions } from '@platform/web/ndk/ndkStore'
import { getActiveSignerCapability } from '@platform/web/auth/authStore'
import { uiActions, uiStore } from '@platform/web/app/uiStore'
import { addToBlacklistProducts, removeFromBlacklistProducts } from '@platform/web/config/blacklistPublish'
import { addToFeaturedProducts, removeFromFeaturedProducts } from '@platform/web/featured/featuredPublish'
import { useBlacklistSettings } from '@platform/web/config/blacklistBinding'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useInstanceName } from '@platform/web/config/instanceName'
import { buildProductJsonLd, SEO_JSON_LD_SELECTOR, serializeJsonLd } from '@sdk/commerce/products/seoHtml'
import { useFeaturedProducts } from '@platform/web/featured/featuredQueries'
import { useAmIAdmin } from '@platform/web/app-settings/appSettingsQuery'
import { useTestLabelForCoordinate } from '@platform/web/config/testLabelsBinding'
import { TestLabelDialog } from '@platform/web/curation/TestLabelDialog'
import { TestListingNoticeHost as TestListingNotice } from '@platform/web/config/testListingNoticeHost'
import {
	getProductCoordinates,
	getProductId,
	getProductCategories,
	getProductCreatedAt,
	getProductDescription,
	getProductDimensions,
	getProductImages,
	getProductPrice,
	getProductPubkey,
	getProductSpecs,
	getProductStock,
	getProductSummary,
	getProductShippingOptions,
	getProductTitle,
	getProductType,
	getProductVisibility,
	getProductWeight,
	isNSFWProduct,
	productQueryOptions,
	productsByPubkeyQueryOptions,
	getProductLocation,
} from '@platform/web/products/productQuery'
import { createShippingReference, getShippingInfo, useShippingOptionsByPubkey } from '@platform/web/shipping/shippingQuery'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { PRODUCT_CATEGORIES } from '@sdk/config/constants'
import { categorySlug, legacyProductPath, productPath } from '@sdk/commerce/products/productUrls'
import {
	ProductNotResolvedError,
	ProductUnreachableError,
	useProductFromUrl,
} from '@platform/web/products/ProductUrlRedirects'
import { useStore } from '@tanstack/react-store'
import { ArrowLeft, Truck } from 'lucide-react'
import {
	useEffect,
	useMemo,
	useRef,
	useState,
	type JSXElementConstructor,
	type ReactElement,
	type ReactNode,
	type ReactPortal,
} from 'react'
import { toast } from 'sonner'
import { SocialInteractionsHost as SocialInteractions } from '@platform/web/messaging/SocialInteractionsHost'
// Facade fallback (batch F1): this route feeds NDKEvent-typed feature getters (productQuery), so the
// event type comes from the platform read facade (zero type change); structural retirement moves with them.
import type { NDKEvent } from '@platform/web/readContext'
import { scrollToElementWithOffset } from '@platform/web/utils/scroll'
import { normalizePublishedProductShippingTags, resolvePublishedProductShippingOptions } from '@sdk/commerce/products'

// Hook to inject Open Graph and Twitter Card meta tags for social sharing
interface MetaTagsConfig {
	title: string
	description: string
	image?: string
	url: string
	price?: number
	currency?: string
	/** The instance's own name (see platform/web/config/instanceName.ts). */
	siteName: string
	/** When false, skip all meta/title injection (e.g. NSFW-gated products). */
	enabled?: boolean
}

function useDocumentMeta(config: MetaTagsConfig) {
	useEffect(() => {
		const { title, description, image, url, price, currency, siteName, enabled = true } = config
		if (!enabled) return
		const createdElements: HTMLElement[] = []

		// Helper to apply a meta tag. Server-side og injection (see
		// platform/web/app/entry.tsx + sdk/commerce/products/ogTags.ts) already renders og:/twitter:
		// tags into the initial HTML for product pages, so reuse those
		// elements instead of appending duplicates. The product route owns
		// every such element while mounted and removes them all on cleanup
		// (selector-based, complete removal — see removeOwnedOgMetaTags).
		const addMeta = (attributes: Record<string, string>) => {
			const selector = attributes.property !== undefined ? `meta[property="${attributes.property}"]` : `meta[name="${attributes.name}"]`
			let meta = document.head.querySelector<HTMLMetaElement>(selector)
			if (!meta) {
				meta = document.createElement('meta')
				createdElements.push(meta)
			}
			Object.entries(attributes).forEach(([key, value]) => {
				meta!.setAttribute(key, value)
			})
			if (!meta!.parentNode) document.head.appendChild(meta)
		}

		// Set document title
		document.title = `${title} | ${siteName}`

		// Open Graph tags
		addMeta({ property: 'og:type', content: 'product' })
		addMeta({ property: 'og:title', content: title })
		addMeta({ property: 'og:description', content: description })
		addMeta({ property: 'og:url', content: url })
		addMeta({ property: 'og:site_name', content: siteName })
		if (image) {
			addMeta({ property: 'og:image', content: image })
		}
		if (price !== undefined && currency) {
			addMeta({ property: 'product:price:amount', content: String(price) })
			addMeta({ property: 'product:price:currency', content: currency })
		}

		// Twitter Card tags
		addMeta({ name: 'twitter:card', content: image ? 'summary_large_image' : 'summary' })
		addMeta({ name: 'twitter:title', content: title })
		addMeta({
			name: 'twitter:description',
			content: price !== undefined && currency ? `${description} - ${price} ${currency}` : description,
		})
		if (image) {
			addMeta({ name: 'twitter:image', content: image })
		}

		// Standard meta description
		addMeta({ name: 'description', content: description })

		// ADR-0047: the canonical link names the clean URL, whichever URL was opened.
		let canonicalLink = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
		if (!canonicalLink) {
			canonicalLink = document.createElement('link')
			canonicalLink.rel = 'canonical'
			document.head.appendChild(canonicalLink)
		}
		canonicalLink.href = url

		// Cleanup on unmount or when config changes. Ownership semantics: the
		// product route OWNS every selector in OG_OWNED_META_SELECTORS while
		// mounted; on unmount it removes them all, sets the static app title,
		// and never restores any remembered content. This prevents a previous
		// product's SSR metadata (e.g. A's og:image on B, or A's tags after a
		// product→non-product nav) from leaking onto the next route.
		return () => {
			document.title = DEFAULT_DOCUMENT_TITLE
			createdElements.forEach((el) => {
				if (el.parentNode) {
					el.parentNode.removeChild(el)
				}
			})
			// Selector-based and complete: removes reused SSR elements too, so
			// duplicates can never survive (A→B→A guard).
			removeOwnedOgMetaTags(document.head)
			document.head.querySelector('link[rel="canonical"]')?.remove()
		}
	}, [config.title, config.description, config.image, config.url, config.price, config.currency, config.siteName, config.enabled])
}

/**
 * ADR-0048: the product's JSON-LD, built the same way the server builds it.
 * Keeps the server's script while the listing loads, rewrites it from the
 * loaded event (so crawlers that run JavaScript still find it), and removes
 * it when the route unmounts so it never describes another page.
 */
function useProductJsonLd(
	product: { pubkey: string; content: string; tags: string[][] } | null | undefined,
	url: string,
	enabled: boolean,
) {
	useEffect(() => () => document.head.querySelectorAll(SEO_JSON_LD_SELECTOR).forEach((el) => el.remove()), [])
	useEffect(() => {
		if (!product) return
		const meta = enabled ? buildOgProductMeta({ pubkey: product.pubkey, content: product.content, tags: product.tags }) : null
		document.head.querySelectorAll(SEO_JSON_LD_SELECTOR).forEach((el) => el.remove())
		if (!meta) return
		const script = document.createElement('script')
		script.type = 'application/ld+json'
		script.dataset.seo = 'product'
		script.textContent = serializeJsonLd(buildProductJsonLd(meta, url, window.location.origin))
		document.head.appendChild(script)
	}, [product, url, enabled])
}

/**
 * `/products/<main-category-slug>/<title-slug>-<code>` (ADR-0047). The code
 * identifies the listing's address; a stale category or title slug is
 * replaced with the canonical one once the listing is found.
 */
export const Route = createFileRoute('/products/$category/$slug')({
	component: RouteComponent,
})

function RouteComponent() {
	const { category, slug } = Route.useParams()
	const resolved = useProductFromUrl(category, slug)

	// Scroll to top when the product changes
	useEffect(() => {
		window.scrollTo({ top: 0, behavior: 'smooth' })
	}, [slug])

	if (resolved.data) return <ProductPage productId={resolved.data.id} />
	if (resolved.invalidSlug) return <ProductNotFoundState />
	if (resolved.isLoading || resolved.isFetching) return <ProductLoadingState />
	if (resolved.error instanceof ProductUnreachableError)
		return <ProductUnreachableState onRetry={() => void resolved.refetch()} />
	if (resolved.error instanceof ProductNotResolvedError) return <ProductNotFoundState />
	return (
		<ProductLoadErrorState
			message={resolved.error instanceof Error ? resolved.error.message : 'Please try again.'}
			onRetry={() => void resolved.refetch()}
		/>
	)
}

enum TabProductPage {
	description = 'Description',
	spec = 'Spec',
	shipping = 'Shipping',
	comments = 'Comments',
	reviews = 'Reviews',
}

/** Get whether a tab should be enabled (can navigate to) or not.
 * Currently only disable reviews as we work on the functionality.
 */
const getIsTabDisabled = (tab: TabProductPage) => tab === TabProductPage.reviews

type ProductPageShippingState =
	| { status: 'no-published-refs' }
	| { status: 'loading' }
	| { status: 'unavailable' }
	| { status: 'resolved-empty' }
	| { status: 'resolved'; options: RichShippingInfo[] }

const renderProductShippingSelector = (shippingState: ProductPageShippingState, eventProduct: NDKEvent, className: string) => {
	switch (shippingState.status) {
		case 'no-published-refs':
			return <div className="text-sm text-muted-foreground">No shipping options are published for this product.</div>
		case 'loading':
			return <div className="text-sm text-muted-foreground">Loading shipping options...</div>
		case 'unavailable':
			return <div className="text-sm text-error">Shipping options unavailable</div>
		case 'resolved-empty':
			return <div className="text-sm text-muted-foreground">No published shipping options could be resolved for this product.</div>
		case 'resolved':
			return (
				<ShippingSelector
					options={shippingState.options}
					onSelect={(option: RichShippingInfo) => {
						void cartActions.setShippingMethod(eventProduct.id, option)
					}}
					className={className}
				/>
			)
	}
}

const getTabContent = (tab: TabProductPage, eventProduct: NDKEvent, shippingState: ProductPageShippingState) => {
	const wrapContent = (content: ReactNode) => (
		<div className="bg-surface-raised p-6 border border-border-default rounded-2xl text-text-high">{content}</div>
	)

	const summary = getProductSummary(eventProduct)
	const description = getProductDescription(eventProduct)
	const weightTag = getProductWeight(eventProduct)
	const location = getProductLocation(eventProduct)
	const specs = getProductSpecs(eventProduct)
	const dimensionsTag = getProductDimensions(eventProduct)

	switch (tab) {
		case TabProductPage.description:
			return wrapContent(
				<>
					{summary && <p className="mb-4 pb-4 border-border-default border-b text-text-mid italic">{summary}</p>}
					<p className="text-text-high break-words whitespace-pre-wrap">{description}</p>
				</>,
			)
		case TabProductPage.spec:
			const className = 'grid gap-4 grid-cols-1 lg:grid-cols-2'
			return wrapContent(
				<div className={className}>
					{weightTag && (
						<div className="flex flex-col">
							<span className="font-medium text-text-mid text-base">Weight</span>
							<span className="text-text-high text-base">
								{weightTag[1]} {weightTag[2]}
							</span>
						</div>
					)}
					{dimensionsTag && (
						<div className="flex flex-col">
							<span className="font-medium text-text-mid text-base">Dimensions (L×W×H)</span>
							<span className="text-text-high text-base break-all">
								{dimensionsTag[1]
									.split('x')
									.map((num) => parseFloat(num).toFixed(1))
									.join('×')}{' '}
								{dimensionsTag[2]}
							</span>
						</div>
					)}
					{specs.map((spec, index) => (
						<div key={index} className="flex flex-col">
							<span className="font-medium text-text-mid text-base capitalize">{spec[1]}</span>
							<span className="text-text-high text-base break-all">{spec[2]}</span>
						</div>
					))}
					{specs.length === 0 && !weightTag && !dimensionsTag && <p className="col-span-2 text-text-high">No specifications available</p>}
				</div>,
			)
		case TabProductPage.shipping:
			return wrapContent(
				<div className="flex flex-col gap-6">
					<div className="flex items-center gap-3">
						<Truck className="w-6 h-6 text-text-mid" />
						<h3 className="font-medium text-lg">Shipping Options</h3>
					</div>

					<div className="flex flex-wrap md:flex-nowrap gap-6">
						<div className="w-full md:w-1/2 min-w-0">
							<p className="mb-4 text-text-mid text-sm">Select a shipping method to see estimated costs and delivery times.</p>

							<div className="w-full">{renderProductShippingSelector(shippingState, eventProduct, 'w-full')}</div>

							<div className="mt-4">
								<p className="text-text-mid text-sm">Shipping costs will be added to the final price in the cart.</p>
							</div>
						</div>

						<div className="bg-surface-sunken p-4 border border-border-default rounded-xl w-full md:w-1/2 min-w-0">
							<h4 className="mb-2 font-medium">Shipping Information</h4>

							{weightTag && (
								<div className="flex flex-col mb-2">
									<span className="font-medium text-text-mid text-base">Weight:</span>
									<span className="text-text-high text-base">
										{weightTag[1]} {weightTag[2]}
									</span>
								</div>
							)}

							{dimensionsTag && (
								<div className="flex flex-col mb-2">
									<span className="font-medium text-text-mid text-base">Dimensions:</span>
									<span className="text-text-high text-base">
										<span className="break-all">{dimensionsTag[1]}</span> {dimensionsTag[2]}
									</span>
								</div>
							)}

							{location && (
								<div className="flex flex-col mb-2">
									<span className="font-medium text-text-mid text-base">Ships from:</span>
									<span className="text-text-high text-base">{location}</span>
								</div>
							)}

							<div className="mt-3 text-text-mid text-sm">Delivery times are estimates and may vary based on your location.</div>
						</div>
					</div>
				</div>,
			)
		case TabProductPage.comments:
			return wrapContent(<Comments targetEvent={eventProduct} />)
		case TabProductPage.reviews:
			return <p>Product Reviews are not implemented yet.</p>
	}
}

/** The product page for a resolved listing; `productId` is its event id. */
function ProductPage({ productId }: { productId: string }) {
	const { cart } = useCart()
	const { mobileMenuOpen, showNSFWContent, navigation } = useStore(uiStore)
	const navigate = useNavigate()
	const queryClient = useQueryClient()
	const [currentTab, setCurrentTab] = useState<TabProductPage>(TabProductPage.description)

	const productQuery = useQuery({
		...productQueryOptions(productId),
		// Relays can be slow to connect/propagate; keep retrying for a while instead of erroring the whole route.
		retry: (failureCount) => failureCount < 120,
		retryDelay: (attemptIndex) => Math.min(500 + attemptIndex * 750, 5000),
	})

	const product = productQuery.data ?? null

	// Derive all product fields from the loaded product event (avoids conditional hook calls / racey dependent queries)
	const title = getProductTitle(product) || 'Untitled Product'
	const description = getProductDescription(product)
	const images = getProductImages(product) || []
	const priceTag = getProductPrice(product)
	const typeTag = getProductType(product)
	const stockTag = getProductStock(product)
	const visibilityTag = getProductVisibility(product)
	const pubkey = getProductPubkey(product) || ''
	const sellerShippingOptionsQuery = useShippingOptionsByPubkey(pubkey)

	const sellerShippingOptions = useMemo<RichShippingInfo[]>(() => {
		if (!sellerShippingOptionsQuery.data || !pubkey) return []

		return sellerShippingOptionsQuery.data
			.map((event) => {
				const info = getShippingInfo(event)
				if (!info || !info.id || typeof info.id !== 'string' || info.id.trim().length === 0) return null

				return {
					id: createShippingReference(pubkey, info.id),
					name: info.title,
					cost: parseFloat(info.price.amount),
					currency: info.price.currency,
					countries: info.countries,
					service: info.service,
					carrier: info.carrier,
				}
			})
			.filter((option): option is RichShippingInfo => option !== null)
	}, [sellerShippingOptionsQuery.data, pubkey])

	const productShippingSelections = useMemo(() => normalizePublishedProductShippingTags(getProductShippingOptions(product)), [product])

	const productShippingOptions = useMemo(
		() =>
			resolvePublishedProductShippingOptions({
				publishedSelections: productShippingSelections,
				availableOptions: sellerShippingOptions,
			}),
		[productShippingSelections, sellerShippingOptions],
	)
	const hasResolvedSellerShippingState = sellerShippingOptionsQuery.isSuccess || sellerShippingOptionsQuery.data !== undefined

	const productShippingState = useMemo<ProductPageShippingState>(() => {
		if (productShippingSelections.length === 0) return { status: 'no-published-refs' }
		if (!hasResolvedSellerShippingState && sellerShippingOptionsQuery.isError) return { status: 'unavailable' }
		if (!hasResolvedSellerShippingState) return { status: 'loading' }
		if (productShippingOptions.length === 0) return { status: 'resolved-empty' }

		return {
			status: 'resolved',
			options: productShippingOptions,
		}
	}, [hasResolvedSellerShippingState, productShippingOptions, productShippingSelections.length, sellerShippingOptionsQuery.isError])

	const handleBackClick = () => {
		if (navigation.originalResultsPath) {
			// Navigate to the original results page
			navigate({ to: navigation.originalResultsPath })
			// Clear all product navigation state
			uiActions.clearProductNavigation()
		} else {
			// Fallback to products page if no source path
			navigate({ to: '/products' })
		}
	}

	const sellerProductOptions = productsByPubkeyQueryOptions(pubkey)
	const sellerProductsQuery = useQuery({
		...sellerProductOptions,
		enabled: sellerProductOptions.enabled,
	})
	const sellerProducts = sellerProductsQuery.data ?? []

	const breakpoint = useBreakpoint()
	const isMobileOrTablet = breakpoint === 'sm' || breakpoint === 'md'
	const [quantity, setQuantity] = useState(1)
	const [imageViewerOpen, setImageViewerOpen] = useState(false)
	const [selectedImageIndex, setSelectedImageIndex] = useState(0)
	const commentsSectionRef = useRef<HTMLDivElement>(null)
	const commentInputRef = useRef<HTMLTextAreaElement>(null)

	// Get app config
	const { data: config } = useConfigQuery()
	const instanceName = useInstanceName()
	const appPubkey = config?.appPublicKey || ''

	// Get entity permissions
	const permissions = useEntityPermissions(pubkey)

	// Get blacklist and featured status
	const { data: blacklistSettings } = useBlacklistSettings(appPubkey)
	const { data: featuredData } = useFeaturedProducts(appPubkey)

	// Determine if this product is blacklisted or featured
	const productCoords = product ? getProductCoordinates(product) : ''
	const isBlacklisted = blacklistSettings?.blacklistedProducts.includes(productCoords) || false
	const isFeatured = featuredData?.featuredProducts.includes(productCoords) || false

	// ADR-0009 test-label moderation from the public product page, so an
	// authorized labeler can curate a listing they do not own. The authorized
	// set is editors UNION admins (ADR-0009), exposed here as
	// `permissions.canManageTestLabel`. `currentUserPubkey` is only used to
	// build the appeal contact reference in the label content.
	const productDTag = product ? getProductId(product) : ''
	const { currentUserPubkey } = useAmIAdmin(appPubkey)
	const { isLabeled: hasActiveTestLabel } = useTestLabelForCoordinate(productCoords || undefined)
	const [testLabelDialogMode, setTestLabelDialogMode] = useState<'mark' | 'unmark' | null>(null)

	// Derived data from tags
	const price = priceTag ? parseFloat(priceTag[1]) : 0
	const parsedStock = stockTag ? Number.parseInt(stockTag[1], 10) : undefined
	const stock = parsedStock !== undefined && Number.isFinite(parsedStock) ? parsedStock : undefined
	const visibility = visibilityTag?.[1] || 'on-sale'
	// Missing stock data is not zero: only an explicit non-positive count is out
	// of stock, and the panel renders "Stock not stated" for the absence.
	const isOutOfStock = visibility !== 'pre-order' && stock !== undefined && stock <= 0
	const productType = typeTag
		? {
				product: typeTag[1],
				delivery: typeTag[2],
			}
		: undefined

	// Format product images for the ImageCarousel component
	const formattedImages = images.map((image) => ({
		url: image[1],
		dimensions: image[2],
		order: image[3] ? parseInt(image[3]) : undefined,
	}))

	// Get first image URL for background
	const backgroundImageUrl = formattedImages[0]?.url || ''

	// Check if this is an NSFW product and user hasn't enabled viewing.
	// Must be computed before useDocumentMeta (which runs before the gate
	// early-return for React hook-order stability) so a gated
	// NSFW product never leaks its title, description, or first image into
	// <head> (og:*, twitter:*, document.title, hero background CSS) before the
	// content gate renders.
	const productIsNSFW = isNSFWProduct(product)
	const nsfwGated = productIsNSFW && !showNSFWContent

	// Build product URL and meta description for social sharing
	const canonicalPath = product ? productPath(product) : legacyProductPath(productId)
	const productUrl = typeof window !== 'undefined' ? `${window.location.origin}${canonicalPath}` : canonicalPath
	const metaDescription = description.length > 160 ? truncateForMeta(description, 157) : description

	// Inject Open Graph and Twitter Card meta tags (no-op while the NSFW gate is active)
	useDocumentMeta({
		enabled: !nsfwGated,
		title,
		description: metaDescription,
		image: backgroundImageUrl || undefined,
		url: productUrl,
		price,
		currency: priceTag?.[2] || 'SATS',
		siteName: instanceName,
	})

	useProductJsonLd(product, productUrl, !nsfwGated)

	// Keep this route resilient during relay warmup: don't error-boundary the whole page for transient misses.
	if (!product && (productQuery.isLoading || productQuery.isFetching)) {
		return <ProductLoadingState />
	}

	if (!product && productQuery.isError) {
		return (
			<ProductLoadErrorState
				message={productQuery.error instanceof Error ? productQuery.error.message : 'Please try again.'}
				onRetry={() => {
					queryClient.invalidateQueries({ queryKey: productQueryOptions(productId).queryKey })
				}}
			/>
		)
	}

	if (!product) {
		return <ProductNotFoundState />
	}

	// Adult content gate: product is NSFW and the user hasn't enabled viewing.
	// (productIsNSFW/nsfwGated are computed before the head-injecting hooks above)
	if (nsfwGated) {
		return <AdultContentGate onEnable={() => uiActions.openNSFWConfirmation()} />
	}

	// Handle adding product to cart
	const handleAddToCartClick = async () => {
		// Check if we have a valid product and it's not hidden
		if (!product || visibility === 'hidden') return

		// Open the cart drawer as soon as the item is in the cart; the seller
		// totals fill in afterwards, so a slow exchange-rate read no longer
		// holds the drawer back (ADR-0045).
		let drawerOpened = false
		const openCartDrawer = () => {
			if (drawerOpened) return
			drawerOpened = true
			uiActions.openDrawer('cart')
		}

		await cartActions.addProduct(
			{
				id: productId,
				amount: quantity,
				shippingMethodId: null,
				shippingMethodName: null,
				shippingCost: 0,
				shippingCostCurrency: priceTag?.[2] || '',
				sellerPubkey: pubkey,
			},
			{ onAdded: openCartDrawer },
		)

		// Same as before when the add returns early (e.g. an invalid seller key).
		openCartDrawer()
	}

	// Handle edit product
	const handleEdit = () => {
		navigate({ to: '/dashboard/catalog/products/$productId', params: { productId } })
	}

	// Handle blacklist toggle
	const handleBlacklistToggle = async () => {
		const ndk = ndkActions.getNDK()
		const signer = getActiveSignerCapability()

		if (!ndk || !signer) {
			toast.error('Please connect your wallet to perform this action')
			return
		}

		try {
			if (isBlacklisted) {
				await removeFromBlacklistProducts(productCoords, signer, ndk, appPubkey)
				toast.success('Product removed from blacklist')
			} else {
				await addToBlacklistProducts(productCoords, signer, ndk, appPubkey)
				toast.success('Product added to blacklist')
			}
			// Invalidate queries to refresh the UI
			queryClient.invalidateQueries({ queryKey: ['config', 'blacklist', appPubkey] })
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Failed to update blacklist')
		}
	}

	// Handle featured toggle
	const handleFeaturedToggle = async () => {
		const ndk = ndkActions.getNDK()
		const signer = getActiveSignerCapability()

		if (!ndk || !signer) {
			toast.error('Please connect your wallet to perform this action')
			return
		}

		try {
			if (isFeatured) {
				await removeFromFeaturedProducts(productCoords, signer, ndk, appPubkey)
				toast.success('Product removed from featured items')
			} else {
				await addToFeaturedProducts(productCoords, signer, ndk, appPubkey)
				toast.success('Product added to featured items')
			}
			// Invalidate queries to refresh the UI
			queryClient.invalidateQueries({ queryKey: ['config', 'featuredProducts', appPubkey] })
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Failed to update featured items')
		}
	}

	// Handle image click to open modal
	const handleImageClick = (index: number) => {
		setSelectedImageIndex(index)
		setImageViewerOpen(true)
	}

	const handleNavigateToComments = () => {
		// 1. Open tab view to comments tab

		if (!isMobileOrTablet) {
			// Desktop: switch to comments tab
			setCurrentTab(TabProductPage.comments)
		}

		setTimeout(() => {
			// 2. Scroll to comments section after short delay (to load comments tab)
			const commentsSection = document.getElementById('comments-section')
			if (commentsSection) {
				scrollToElementWithOffset(commentsSection, isMobileOrTablet ? 220 : 300)
			}

			// 3. Focus comments input handler
			const textarea = document.getElementById('comment-input') as HTMLTextAreaElement
			if (textarea) {
				textarea.focus({ preventScroll: true })
			}
		}, 100)
	}

	const productCategories = getProductCategories(product)
		.map((tag) => tag[1])
		.filter((name): name is string => !!name)
	// ADR-0044: gallery on the left, buy card on the right, underlined tabs below.
	const category = productCategories.find((name) => (PRODUCT_CATEGORIES as readonly string[]).includes(name)) ?? productCategories[0]
	const deliveryFact =
		productType?.delivery === 'digital' ? 'Digital delivery' : productType?.delivery ? 'Ships from the seller' : undefined
	const otherSellerProducts = sellerProducts.filter((p) => p.id !== productId)

	return (
		<div className="pp-page">
			<nav className="pp-crumbs" aria-label="Breadcrumb">
				{!mobileMenuOpen && (
					// ADR-0048: a real link to /products; a plain click goes back to the results it came from.
					<Link
						to="/products"
						activeOptions={{ exact: true }}
						onClick={(event) => {
							if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
							event.preventDefault()
							handleBackClick()
						}}
						className="inline-flex items-center gap-1"
					>
						<ArrowLeft className="w-4 h-3" />
						<span>Products</span>
					</Link>
				)}
				{category && (
					<>
						<span aria-hidden="true">/</span>
						<Link to="/products/$category" params={{ category: categorySlug(category) }} activeOptions={{ exact: true }}>
							{category}
						</Link>
					</>
				)}
				<span aria-hidden="true">/</span>
				{/* ADR-0048: the current page is a link too, to its clean URL, so the trail a crawler reads is complete. */}
				<a
					href={canonicalPath}
					className="pp-crumbs__here"
					aria-current="page"
					onClick={(event) => {
						if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
						event.preventDefault()
					}}
				>
					{title}
				</a>
			</nav>

			<div className="pp-product" data-testid="product-hero">
				<div className="pp-gallery">
					<ImageCarousel images={formattedImages} title={title} onImageClick={handleImageClick} />
				</div>

				<div className="pp-buy">
					<ProductBuyPills visibility={visibility} stock={stock} productType={productType} category={category} />

					<div className="pp-title-row">
						<h1 className="pp-title">{title}</h1>
						<div className="flex items-center gap-2 pt-2">
							{/* Entity Actions Menu for admins/editors/owners */}
							<EntityActionsMenu
								permissions={permissions}
								entityType="product"
								entityId={productId}
								entityCoords={productCoords}
								isBlacklisted={isBlacklisted}
								isFeatured={isFeatured}
								onEdit={permissions.canEdit ? handleEdit : undefined}
								onBlacklist={permissions.canBlacklist && !isBlacklisted ? handleBlacklistToggle : undefined}
								onUnblacklist={permissions.canBlacklist && isBlacklisted ? handleBlacklistToggle : undefined}
								onSetFeatured={permissions.canSetFeatured && !isFeatured ? handleFeaturedToggle : undefined}
								onUnsetFeatured={permissions.canSetFeatured && isFeatured ? handleFeaturedToggle : undefined}
								canManageTestLabel={permissions.canManageTestLabel && !!productDTag}
								testLabelActive={hasActiveTestLabel}
								onMarkTestLabel={permissions.canManageTestLabel && !hasActiveTestLabel ? () => setTestLabelDialogMode('mark') : undefined}
								onUnmarkTestLabel={
									permissions.canManageTestLabel && hasActiveTestLabel ? () => setTestLabelDialogMode('unmark') : undefined
								}
							/>

							{/* Ungated bookmark action (S6): outside `EntityActionsMenu`, which is
							    permission-gated; any signed-in user may keep this product in a list. */}
							<AddToListButton coordinate={productCoords} />

							{/* ADR-0009: shared test-label dialog, driven from the actions menu
							    so an admin can curate a listing they do not own. */}
							{testLabelDialogMode && productDTag && (
								<TestLabelDialog
									kind={30402}
									pubkey={pubkey}
									dTag={productDTag}
									itemLabel="Product"
									open={true}
									onOpenChange={(next) => {
										if (!next) setTestLabelDialogMode(null)
									}}
									mode={testLabelDialogMode}
									contactPubkey={currentUserPubkey}
								/>
							)}
						</div>
					</div>

					<PriceDisplay
						priceValue={price}
						originalCurrency={priceTag?.[2] || 'SATS'}
						variant="hero"
						showSatsPrice={true}
						showOriginalPrice={true}
						showRootCurrency={true}
					/>

					<ProductPurchasePanel
						layout="buy-box"
						visibility={visibility}
						stock={stock}
						productType={productType}
						quantity={quantity}
						onQuantityChange={setQuantity}
						isOutOfStock={isOutOfStock}
						canAddToCart={permissions.canAddToCart}
						canEdit={permissions.canEdit}
						onAddToCart={handleAddToCartClick}
						onEdit={handleEdit}
						notice={<TestListingNotice coordinate={productCoords} itemLabel="Product" />}
					/>

					<SocialInteractions event={product} onCommentButtonPressed={handleNavigateToComments} reserveListsRow />

					<hr className="pp-divider" />

					<div className="flex flex-col gap-2">
						<span className="pp-label">Sold by:</span>
						<UserCardHost pubkey={pubkey} size="md" />
					</div>

					<hr className="pp-divider" />

					<ProductFacts delivery={deliveryFact} />
				</div>
			</div>

			{/*
			 * ADR-0048: one tree at every width, laid out by CSS (`.pp-tabs` in
			 * products-pages.css): below 1024px every section is stacked under its
			 * heading; from 1024px the tab bar shows and only the chosen section.
			 * The server cannot know the width, so its HTML must be right for both.
			 */}
			<div className="pp-tabs mt-12">
				<Tabs defaultValue={TabProductPage.description} value={currentTab} className="w-full">
					<TabsList>
						{Object.values(TabProductPage).map((tab) => (
							<TabsTrigger key={tab} value={tab} onClick={() => setCurrentTab(tab)} disabled={getIsTabDisabled(tab)}>
								{tab}
							</TabsTrigger>
						))}
					</TabsList>

					<div className="pp-tab-panels">
						{Object.values(TabProductPage).map(
							(tab) =>
								!getIsTabDisabled(tab) && (
									<TabsContent key={tab} value={tab} forceMount className="pp-tab-panel">
										<div className="pp-mobile-tab">{tab}</div>
										{getTabContent(tab, product, productShippingState)}
									</TabsContent>
								),
						)}
					</div>
				</Tabs>
			</div>

			{/* More from this seller */}
			{otherSellerProducts.length > 0 && (
				<section className="mt-16 flex flex-col gap-6">
					<div className="pp-section">
						<div>
							<p className="pp-kicker">Same shop</p>
							<h2 className="pp-section__title">
								More from <em>this seller</em>
							</h2>
						</div>
					</div>
					<ItemGrid className="gap-4 sm:gap-8">
						{otherSellerProducts.map((p) => (
							<ProductCard key={p.id} product={p} />
						))}
					</ItemGrid>
				</section>
			)}

			{/* Image Viewer Modal */}
			<ImageViewerModal
				isOpen={imageViewerOpen}
				onClose={() => setImageViewerOpen(false)}
				images={formattedImages.map((img) => ({ url: img.url, title: '' }))}
				currentIndex={selectedImageIndex}
				onIndexChange={setSelectedImageIndex}
			/>
		</div>
	)
}
