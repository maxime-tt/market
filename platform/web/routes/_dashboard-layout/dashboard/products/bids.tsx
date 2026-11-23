import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/products/bids` → `/bids`.
 *
 * ADR-0049 item 5: bids placed is a browse concern. The old path stays live so
 * wild links and notification-ledger entries land on the new one.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/products/bids')({
	beforeLoad: () => {
		throw redirect({ to: '/bids', replace: true })
	},
})
