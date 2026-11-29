import { createFileRoute } from '@tanstack/react-router'
import { PageEditorPage } from '@platform/web/routes-authoring/pageAuthoringPage'

/**
 * `/admin/pages/$d` — the page editor at one address.
 *
 * `d` is the page's name and its `d` tag: there is no other identifier, and no
 * lookup happens here. The editor reads, drafts and publishes at exactly this
 * address, so a hand-typed URL is the same thing as a row click.
 */
export const Route = createFileRoute('/_admin-layout/admin/pages/$d')({
	component: PageEditorRoute,
	// `?from=<hex key>` opens a teammate's page as the starting point; the
	// editor still publishes at the signed-in admin's own address (ADR-0061 §9).
	validateSearch: (search: Record<string, unknown>): { from?: string } =>
		typeof search.from === 'string' && /^[0-9a-f]{64}$/.test(search.from) ? { from: search.from } : {},
})

function PageEditorRoute() {
	const { d } = Route.useParams()
	const { from } = Route.useSearch()
	return <PageEditorPage d={d} from={from} />
}
