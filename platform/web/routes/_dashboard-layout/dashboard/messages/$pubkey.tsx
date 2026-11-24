import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/messages/$pubkey` → `/dashboard/home/messages/$pubkey`.
 * The redirect carries the counterparty's pubkey to the new path.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/messages/$pubkey')({
	beforeLoad: ({ params }) => {
		throw redirect({ to: '/dashboard/home/messages/$pubkey', params: { pubkey: params.pubkey }, replace: true })
	},
})
