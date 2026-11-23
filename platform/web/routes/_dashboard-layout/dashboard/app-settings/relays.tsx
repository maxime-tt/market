import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/app-settings/relays` → `/admin/relays` (ADR-0049 item 5). */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/relays')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/relays', replace: true })
	},
})
