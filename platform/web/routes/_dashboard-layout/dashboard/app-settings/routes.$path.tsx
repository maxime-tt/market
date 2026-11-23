import { createFileRoute, redirect } from '@tanstack/react-router'

/**
 * `/dashboard/app-settings/routes/$path` → `/admin/routes/$path` (ADR-0049 item 5).
 * The redirect carries the bound path to the new one.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/app-settings/routes/$path')({
	beforeLoad: ({ params }) => {
		throw redirect({ to: '/admin/routes/$path', params: { path: params.path }, replace: true })
	},
})
