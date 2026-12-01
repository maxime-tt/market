/**
 * The notifications screen body (ADR-0049 §8).
 *
 * A browse destination: the same `NotificationsView` the account menu mounts as a panel, at screen depth — the
 * actionable feed (ADR-0054) with every item and its filters. Its header total is the existing ledger's, the
 * same number the sidebar badges sum, never a count of its own.
 *
 * Shared by browse `/notifications` and the seller `/dashboard/home/notifications` twin.
 */
import { NotificationsView } from '@platform/web/notifications/NotificationsView'
import { PageHeader } from '@ui/layout/page-header'

export function NotificationsScreen() {
	return (
		<div className="flex flex-1 flex-col">
			<PageHeader className="gap-4">
				<div>
					<h1 className="text-2xl font-bold">Notifications</h1>
					<p className="text-sm text-muted-foreground">
						Orders, shipping, messages, bids and auctions that need your attention, read from your relays.
					</p>
				</div>
			</PageHeader>
			{/* Stretched to the page's remaining height so the feed's empty state centres in it. */}
			<div className="flex flex-1 flex-col p-4 lg:p-8">
				{/* Capped so each alert's buttons stay near its text on wide screens; left-aligned with the page title. */}
				<NotificationsView depth="screen" className="w-full max-w-5xl flex-1" />
			</div>
		</div>
	)
}
