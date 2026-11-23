import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/dashboard/app-settings/app-miscelleneous` → `/admin/app-miscelleneous` (ADR-0049 item 5). */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/app-miscelleneous')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/app-miscelleneous', replace: true })
	},
})
