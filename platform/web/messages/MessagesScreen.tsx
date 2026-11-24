import { Outlet, useMatchRoute } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { authStore } from '@platform/web/auth/authStore'
import { MessagesListView } from './MessagesListView'

/**
 * The messages screen, one implementation at two addresses (ADR-0049 §5).
 *
 * A conversation detail is a child route of the list route in TanStack's file
 * convention (`messages.tsx` + `messages.$pubkey.tsx`), so the list route has to
 * render the child's `Outlet` when the detail is active and the list otherwise.
 * That switch is the only thing the two addresses disagree about, so it takes
 * the detail path as a parameter rather than existing twice.
 */
export function MessagesScreen({
	detailTo,
	detailBase,
}: {
	/** The detail route to match: `/messages/$pubkey` or its console twin. */
	detailTo: '/messages/$pubkey' | '/dashboard/home/messages/$pubkey'
	/** Where the rows link: `/messages` or `/dashboard/home/messages`. */
	detailBase: string
}) {
	const matchRoute = useMatchRoute()
	if (matchRoute({ to: detailTo, fuzzy: true })) return <Outlet />
	return <MessagesListView detailBase={detailBase} />
}

/**
 * Browse `/messages`. The console twin gets its signed-out gate from
 * `ConsoleChrome`, so only this address needs its own.
 */
export function BrowseMessagesScreen() {
	const { user } = useStore(authStore)
	if (!user) {
		return (
			<div className="p-6 text-center">
				<p>Please log in to view your messages.</p>
			</div>
		)
	}
	return <MessagesScreen detailTo="/messages/$pubkey" detailBase="/messages" />
}

/** Seller `/dashboard/home/messages` — the same list and detail switch, console address. */
export function ConsoleMessagesScreen() {
	return <MessagesScreen detailTo="/dashboard/home/messages/$pubkey" detailBase="/dashboard/home/messages" />
}
