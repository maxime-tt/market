import { createFileRoute } from '@tanstack/react-router'
import { ProductsCategoryHost } from '@platform/web/products/ProductUrlRedirects'

/**
 * `/products/<one segment>` (ADR-0047): a category page, or an old product
 * link (`/products/<64-hex event id>` or `/products/<naddr>`) that loads the
 * listing and replaces itself with the listing's canonical URL.
 */
export const Route = createFileRoute('/products/$category/')({
	component: ProductsCategoryHost,
})
