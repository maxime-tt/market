import { createFileRoute } from '@tanstack/react-router'
import { ConsoleChrome } from '@platform/web/layout/ConsoleChrome'

/**
 * The admin experience's layout (ADR-0049 §2, §3). It mounts the shared console
 * chrome for the `/admin/*` prefix, with the admin experience's nav panel. The
 * admin surface left the dashboard prefix in ADR-0049 item 5.
 */
export const Route = createFileRoute('/_admin-layout')({
	component: () => <ConsoleChrome experience="admin" title="Admin" />,
})
