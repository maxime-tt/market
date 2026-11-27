import { PluginsScreen } from '@platform/web/workshop/PluginsScreen'
import { createFileRoute } from '@tanstack/react-router'

/** `/admin/plugins` — the Workshop plugins added to this shop (ADR-0060). */
export const Route = createFileRoute('/_admin-layout/admin/plugins')({
	component: PluginsScreen,
})
