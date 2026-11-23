import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/account/preferences` → `/preferences`.
 *
 * ADR-0049 item 5: preferences moved to the browse experience and merged with
 * network. The old path redirects so wild links keep working.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/account/preferences')({
	beforeLoad: () => {
		throw redirect({ to: '/preferences', replace: true })
	},
})
