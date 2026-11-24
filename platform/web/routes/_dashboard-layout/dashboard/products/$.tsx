import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/products/*` → `/dashboard/catalog/*`.
 *
 * The products section was renamed to CATALOG. One splat keeps the whole
 * retired prefix live, carrying the sub-path across, so wild links and
 * notification-ledger entries land on the new address. `/dashboard/products/bids`
 * is a static sibling route and still wins over this splat.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/products/$')({
	beforeLoad: ({ params, location }) => {
		// The new tree has no `/dashboard/catalog` splat route, so the target is an
		// `href` rather than a route id (a cast would only break the `params`
		// typing). Search and hash ride along, so a deep link such as
		// `/dashboard/products/auctions/<d>?seller=<pk>` survives the move.
		throw redirect({
			href: `/dashboard/catalog/${params._splat}${location.searchStr}${location.hash ? `#${location.hash}` : ''}`,
			replace: true,
		})
	},
})
