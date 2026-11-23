/**
 * `/notifications` — the notifications screen (ADR-0049 §8).
 *
 * A browse destination: the same `NotificationsView` the account menu mounts as a panel, at screen depth. The
 * view reads the existing notification ledger, so this screen surfaces the ten counters that already feed the
 * sidebar badges instead of inventing a count of its own.
 */
import { createFileRoute } from '@tanstack/react-router'
import { NotificationsView } from '@platform/web/notifications/NotificationsView'
import { PageHeader } from '@ui/layout/page-header'

export const Route = createFileRoute('/notifications')({
	component: NotificationsComponent,
})

function NotificationsComponent() {
	return (
		<div>
			<PageHeader className="gap-4">
				<div>
					<h1 className="text-2xl font-bold">Notifications</h1>
					<p className="text-sm text-muted-foreground">Everything that needs your attention, read from your relays.</p>
				</div>
			</PageHeader>
			<div className="p-4 lg:p-8">
				<NotificationsView depth="screen" />
			</div>
		</div>
	)
}
