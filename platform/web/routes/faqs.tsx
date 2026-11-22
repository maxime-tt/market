import { createFileRoute } from '@tanstack/react-router'
import { FaqPageHost } from '@platform/web/faq/FaqPageHost'

/**
 * `/faqs` — the FAQ page the footer links to. The route only assembles: the
 * host resolves the instance config and the `ui/faq` view renders the copy.
 */
export const Route = createFileRoute('/faqs')({
	component: FaqPageHost,
})
