import { ListsScreen } from '@platform/web/lists/ListsScreen'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/dashboard/catalog/lists` — the seller host for the shared lists screen (ADR-0049 §5). One
 * view at two depths, one screen at three hosts; this file is only the URL.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/catalog/lists')({
	component: ListsScreen,
})
