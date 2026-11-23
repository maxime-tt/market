import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/app-settings/routes` → `/admin/routes` (ADR-0049 item 5). */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/routes')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/routes', replace: true })
	},
})
