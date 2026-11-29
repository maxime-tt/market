import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/app-settings/routes/$path` → `/admin/pages` (ADR-0049 item 5; Routes retired by ADR-0061).
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/routes/$path')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/pages', replace: true })
	},
})
