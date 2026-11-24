import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/sales/*` → `/dashboard/home/*`.
 *
 * The sales section was renamed to HOME. One splat keeps the whole retired
 * prefix live, carrying the sub-path across, so wild links and
 * notification-ledger entries land on the new address.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/sales/$')({
	beforeLoad: ({ params, location }) => {
		// The new tree has no `/dashboard/home` splat route, so the target is an
		// `href` rather than a route id (a cast would only break the `params`
		// typing). Search and hash ride along, so a deep link such as
		// `/dashboard/sales/sales?tab=open` survives the move.
		throw redirect({
			href: `/dashboard/home/${params._splat}${location.searchStr}${location.hash ? `#${location.hash}` : ''}`,
			replace: true,
		})
	},
})
