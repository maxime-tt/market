import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/about` → `/dashboard/other/about`. */
export const Route = createFileRoute('/_dashboard-layout/dashboard/about')({
	beforeLoad: () => {
		throw redirect({ to: '/dashboard/other/about', replace: true })
	},
})
