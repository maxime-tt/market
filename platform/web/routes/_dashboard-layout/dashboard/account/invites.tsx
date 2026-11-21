import { createFileRoute } from '@tanstack/react-router'
import { InvitesDashboardHost } from '@platform/web/invite/InviteHosts'

export const Route = createFileRoute('/_dashboard-layout/dashboard/account/invites')({
	component: InvitesDashboardHost,
})
