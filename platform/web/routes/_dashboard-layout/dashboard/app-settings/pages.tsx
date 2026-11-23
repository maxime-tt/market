import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/app-settings/pages` → `/admin/pages` (ADR-0049 item 5). */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/pages')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/pages', replace: true })
	},
})
