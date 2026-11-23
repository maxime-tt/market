import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/account/network` → `/preferences`.
 *
 * ADR-0049 item 5: network merged into the one preferences screen; the old
 * path redirects there rather than to a screen of its own.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/account/network')({
	beforeLoad: () => {
		throw redirect({ to: '/preferences', replace: true })
	},
})
