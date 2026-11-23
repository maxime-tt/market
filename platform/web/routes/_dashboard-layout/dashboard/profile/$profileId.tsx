import { DashboardProfileRoute } from '@platform/web/storefront/DashboardProfileRoute'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/dashboard/profile/$profileId` — the seller console twin of browse
 * `/profile/$profileId` (ADR-0049 §5). Same person-facing screen, console
 * chrome kept.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/profile/$profileId')({
	component: DashboardProfileRoute,
})
