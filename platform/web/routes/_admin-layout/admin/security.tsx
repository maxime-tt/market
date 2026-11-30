import { SecurityScreen } from '@platform/web/workshop/SecurityScreen'
import { createFileRoute } from '@tanstack/react-router'

/** `/admin/security` — the Security Audit plugin's page; 404s server-side until the plugin is added (ADR-0060). */
export const Route = createFileRoute('/_admin-layout/admin/security')({
	component: SecurityScreen,
})
