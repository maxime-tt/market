import { createFileRoute, redirect } from '@tanstack/react-router'

/** `/admin/routes/new` → `/admin/pages`: every address is managed on Pages now (ADR-0061). */
export const Route = createFileRoute('/_admin-layout/admin/routes/new')({
	beforeLoad: () => {
		throw redirect({ to: '/admin/pages', replace: true })
	},
})
