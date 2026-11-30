import { createFileRoute } from '@tanstack/react-router'
import { TipAdminHost } from '@platform/web/tip/TipHosts'

/** `/admin/tip-jar` — the tip wallet, spends, credits and message approvals (ADR-0061). */
export const Route = createFileRoute('/_admin-layout/admin/tip-jar')({
	component: TipAdminHost,
})
