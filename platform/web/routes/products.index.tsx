import { createFileRoute, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { categorySlug } from '@sdk/commerce/products/productUrls'
import { BuiltInProductsPage } from '@platform/web/products/BuiltInProductsPage'

const productsSearchSchema = z.object({
	tag: z.string().optional(),
})

/**
 * `/products`: every listing. The old `/products?tag=<name>` category link
 * replaces itself with `/products/<category-slug>` (ADR-0047). A built-in page
 * made of blocks (ADR-0062): one product browser block.
 */
export const Route = createFileRoute('/products/')({
	component: BuiltInProductsPage,
	validateSearch: productsSearchSchema,
	beforeLoad: ({ search }) => {
		if (search.tag) throw redirect({ to: '/products/$category', params: { category: categorySlug(search.tag) }, replace: true })
	},
})
