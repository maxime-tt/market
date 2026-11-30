import { BuiltInListsPage } from '@platform/web/lists/BuiltInListsPage'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/lists` — the browse host for the lists screen (ADR-0049 §5). A built-in
 * page rendered from its default layout (ADR-0062): one Lists block, which is
 * `ListsScreen`. The seller `/dashboard/catalog/lists` and admin `/admin/lists`
 * twins render the same screen directly.
 */
export const Route = createFileRoute('/lists')({
	component: BuiltInListsPage,
})
