import { createFileRoute } from '@tanstack/react-router'
import { TipPageHost } from '@platform/web/tip/TipHosts'

/** `/tip` — the public Tip Jar page; says "closed" until the plugin is added (ADR-0061). */
export const Route = createFileRoute('/tip/')({
	component: TipPageHost,
})
