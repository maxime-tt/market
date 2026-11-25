/**
 * The lists screen body (ADR-0049 §5/§8).
 *
 * The same `ListsView` the account menu mounts as a panel, at screen depth. A no-prop component so
 * the browse `/lists` route and the seller `/dashboard/catalog/lists` and admin `/admin/lists`
 * twins all render it unchanged — one screen, three hosts.
 */
import { ListsView } from '@platform/web/lists/ListsView'
import { PageHeader } from '@ui/layout/page-header'

export function ListsScreen() {
	return (
		<div>
			<PageHeader className="gap-4">
				<div>
					<h1 className="text-2xl font-bold">Lists</h1>
					<p className="text-sm text-muted-foreground">
						Keep the products and auctions you want to find again — public, or private to you.
					</p>
				</div>
			</PageHeader>
			<div className="p-4 lg:p-8">
				<ListsView depth="screen" />
			</div>
		</div>
	)
}
