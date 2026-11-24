import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/account/profile-page` → `/dashboard/catalog/storefront`.
 *
 * The storefront builder moved into the CATALOG section as "Storefront". The
 * old path stays live so wild links and notification-ledger entries land on the
 * new one.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/account/profile-page')({
	beforeLoad: () => {
		throw redirect({ to: '/dashboard/catalog/storefront', replace: true })
	},
})
