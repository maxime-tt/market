import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/sales/messages` → `/messages`.
 *
 * ADR-0049 item 5: messages is a shared buyer/seller screen in the browse
 * experience. The old path redirects so wild links keep working.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/sales/messages')({
	beforeLoad: () => {
		throw redirect({ to: '/messages', replace: true })
	},
})
