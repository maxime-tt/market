import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/app-settings/featured-items` → `/admin/featured-items` (ADR-0049 item 5). */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/featured-items')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/featured-items', replace: true })
	},
})
