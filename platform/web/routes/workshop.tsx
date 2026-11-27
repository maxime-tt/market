import { validateWorkshopSearch, WorkshopScreen } from '@platform/web/workshop/WorkshopScreen'
import { createFileRoute } from '@tanstack/react-router'

/** `/workshop` — the plugin and app marketplace (ADR-0060). */
export const Route = createFileRoute('/workshop')({
	validateSearch: validateWorkshopSearch,
	component: WorkshopScreen,
})
