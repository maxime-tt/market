import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/account/your-purchases` → `/purchases`.
 *
 * ADR-0049 item 5: buyer screens left the dashboard. The old path stays live so
 * wild links and notification-ledger entries land on the new one.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/account/your-purchases')({
	beforeLoad: () => {
		throw redirect({ to: '/purchases', replace: true })
	},
})
