import { createFileRoute } from '@tanstack/react-router'
import { ConsoleChrome } from '@platform/web/layout/ConsoleChrome'

/**
 * The seller experience's layout (ADR-0049 §2, §3). It mounts the shared
 * console chrome for the `/dashboard/*` prefix; the chrome itself lives in
 * `platform/web/layout/ConsoleChrome.tsx` so the admin console reuses it
 * rather than keeping a second copy.
 */
export const Route = createFileRoute('/_dashboard-layout')({
	component: () => <ConsoleChrome experience="seller" title="Dashboard" />,
})
