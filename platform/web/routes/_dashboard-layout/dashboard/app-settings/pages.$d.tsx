import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/app-settings/pages/$d` → `/admin/pages/$d` (ADR-0049 item 5).
 * The redirect carries the page's name to the new path.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/pages/$d')({
	beforeLoad: ({ params }) => {
		throw redirect({ to: '/admin/pages/$d', params: { d: params.d }, replace: true })
	},
})
