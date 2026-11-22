import { createFileRoute, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { categorySlug } from '@sdk/commerce/products/productUrls'
import { ProductsBrowsePage } from '@platform/web/products/ProductsBrowsePage'

const productsSearchSchema = z.object({
	tag: z.string().optional(),
})

/**
 * `/products`: every listing. The old `/products?tag=<name>` category link
 * replaces itself with `/products/<category-slug>` (ADR-0047).
 */
export const Route = createFileRoute('/products/')({
	component: ProductsBrowsePage,
	validateSearch: productsSearchSchema,
	beforeLoad: ({ search }) => {
		if (search.tag) throw redirect({ to: '/products/$category', params: { category: categorySlug(search.tag) }, replace: true })
	},
})
