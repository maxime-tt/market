import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/preferences` → `/dashboard/other/preferences`. */
export const Route = createFileRoute('/_dashboard-layout/dashboard/preferences')({
	beforeLoad: () => {
		throw redirect({ to: '/dashboard/other/preferences', replace: true })
	},
})
