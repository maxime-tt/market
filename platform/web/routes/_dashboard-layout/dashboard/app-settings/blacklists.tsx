import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/app-settings/blacklists` → `/admin/blacklists` (ADR-0049 item 5). */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/blacklists')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/blacklists', replace: true })
	},
})
