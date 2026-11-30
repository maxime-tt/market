import { BuiltInWorkshopPage } from '@platform/web/workshop/BuiltInWorkshopPage'
import { validateWorkshopSearch } from '@platform/web/workshop/WorkshopScreen'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/workshop` — the plugin and app marketplace (ADR-0060). A built-in page
 * rendered from its default layout (ADR-0062): one Workshop catalogue block,
 * which is `WorkshopScreen`.
 */
export const Route = createFileRoute('/workshop')({
	validateSearch: validateWorkshopSearch,
	component: BuiltInWorkshopPage,
})
