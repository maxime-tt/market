import { createFileRoute } from '@tanstack/react-router'
import { WorkshopPage } from '@platform/web/workshop/WorkshopPage'

interface WorkshopSearch {
	item?: string
	view?: 'mine'
}

/**
 * `/workshop` — the plugin and app marketplace (ADR-0060). `?item=<id>` opens
 * one listing, `?view=mine` the visitor's installs.
 */
export const Route = createFileRoute('/workshop')({
	validateSearch: (search: Record<string, unknown>): WorkshopSearch => ({
		item: typeof search.item === 'string' ? search.item : undefined,
		view: search.view === 'mine' ? 'mine' : undefined,
	}),
	component: WorkshopRoute,
})

function WorkshopRoute() {
	const search = Route.useSearch()
	const navigate = Route.useNavigate()
	return <WorkshopPage item={search.item} view={search.view} onNavigate={(next) => void navigate({ search: next })} />
}
