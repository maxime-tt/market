import { ListsScreen } from '@platform/web/lists/ListsScreen'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/admin/lists` — the admin host for the shared lists screen (ADR-0049 §5). Lists are personal
 * data, so the admin surface is the same manager an admin sees as a user; the route adds the
 * console's chrome, nothing else.
 */
export const Route = createFileRoute('/_admin-layout/admin/lists')({
	component: ListsScreen,
})
