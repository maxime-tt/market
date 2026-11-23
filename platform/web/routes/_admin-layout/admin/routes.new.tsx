import { createFileRoute } from '@tanstack/react-router'
import { RouteCreatePage } from '@platform/web/routes-authoring/routeAuthoringPage'

/** `/admin/routes/new` — bind a path to a page. */
export const Route = createFileRoute('/_admin-layout/admin/routes/new')({
	component: RouteCreatePage,
})
