import { createFileRoute } from '@tanstack/react-router'
import { TipSplatHost } from '@platform/web/tip/TipHosts'

/** `/tip/@name`, `/tip/<npub>` (one tipper's receipt) and `/tip/r/<id>` (one spend) (ADR-0061). */
export const Route = createFileRoute('/tip/$')({
	component: TipSplatHost,
})
