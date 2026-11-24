import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/messages` → `/dashboard/home/messages`.
 *
 * The seller console's messages moved into the HOME section. The old address
 * stays live so wild links and notification-ledger entries land on the new one.
 * The thread route below (`messages/$pubkey`) is this route's child, so its
 * `beforeLoad` runs only after this one returns: redirect the exact list path
 * here and let the child own the thread path, which carries its param.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/messages')({
	beforeLoad: ({ location }) => {
		if (location.pathname.replace(/\/+$/, '') !== '/dashboard/messages') return
		throw redirect({ to: '/dashboard/home/messages', replace: true })
	},
})
