import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/app-settings/routes/new` → `/admin/routes/new` (ADR-0049 item 5). */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/routes/new')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/routes/new', replace: true })
	},
})
