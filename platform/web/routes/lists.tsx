import { ListsScreen } from '@platform/web/lists/ListsScreen'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/lists` — the browse host for the lists screen (ADR-0049 §5). The body lives in `ListsScreen`;
 * the seller `/dashboard/catalog/lists` and admin `/admin/lists` twins render the same screen, and
 * the account menu mounts the same `ListsView` as a panel.
 */
export const Route = createFileRoute('/lists')({
	component: ListsScreen,
})
