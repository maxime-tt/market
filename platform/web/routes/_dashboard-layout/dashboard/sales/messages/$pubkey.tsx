import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/sales/messages/$pubkey` → `/messages/$pubkey`.
 *
 * ADR-0049 item 5: the conversation detail moved with the messages screen; the
 * redirect carries the conversation's pubkey to the new path.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/sales/messages/$pubkey')({
	beforeLoad: ({ params }) => {
		throw redirect({ to: '/messages/$pubkey', params: { pubkey: params.pubkey }, replace: true })
	},
})
