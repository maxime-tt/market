import { createFileRoute } from '@tanstack/react-router'
import { CausesDashboardHost } from '@platform/web/invite/InviteHosts'

export const Route = createFileRoute('/_dashboard-layout/dashboard/account/causes')({
	component: CausesDashboardHost,
})
