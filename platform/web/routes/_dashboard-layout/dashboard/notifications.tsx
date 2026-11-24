import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/notifications` → `/dashboard/home/notifications`. */
export const Route = createFileRoute('/_dashboard-layout/dashboard/notifications')({
	beforeLoad: () => {
		throw redirect({ to: '/dashboard/home/notifications', replace: true })
	},
})
