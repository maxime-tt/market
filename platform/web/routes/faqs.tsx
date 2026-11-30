import { createFileRoute } from '@tanstack/react-router'
import { BuiltInFaqsPage } from '@platform/web/storefront/BuiltInLayoutPage'

/**
 * `/faqs` — the FAQ page the footer links to. A built-in page made of blocks
 * (ADR-0062): it renders its default layout, one FAQ list block, which mounts
 * the same `FaqPageHost` the route used to mount directly.
 */
export const Route = createFileRoute('/faqs')({
	component: BuiltInFaqsPage,
})
