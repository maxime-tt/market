import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/app-settings/team` → `/admin/team` (ADR-0049 item 5). */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/team')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/team', replace: true })
	},
})
