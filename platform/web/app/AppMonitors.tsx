import { useAuctionWinMonitor } from '@platform/web/auctions/useAuctionWinMonitor'
import { useBlacklistSync } from '@platform/web/app/useBlacklistSync'
import { useNip05Sync } from '@platform/web/app/useNip05Sync'
import { useNotificationMonitor } from '@platform/web/notifications/monitor'
import { useReadMarkSync } from '@platform/web/notifications/useReadMarkSync'
import { useVanitySync } from '@platform/web/app/useVanitySync'
import { useArenaSettlementCourier } from '@platform/web/wallet/useArenaSettlementCourier'

/**
 * Host wiring: runs the app-wide sync and notification monitors. Renders nothing.
 *
 * None of these hooks depend on router context, so they mount above
 * `RouterProvider` in `frontend.tsx` and keep running across navigations. The
 * overlays they drive live in `AppOverlays`.
 *
 * The notification pipeline needs no lifecycle kick. The legacy store's `initialize()` set nothing but an
 * `isInitialized` flag (it did not load read state — the store read its `lastSeenTimestamps` at module
 * import), and the mechanism's read marks seed synchronously at module load
 * (`platform/web/notifications/readMarks.ts`). So `useNotificationMonitor` gates only on an authenticated
 * user, and `initialize()` was deleted with the store in store-drain C3.
 */
export function AppMonitors() {
	// Store <-> relay/query sync for instance-managed lists.
	useBlacklistSync()
	useVanitySync()
	useNip05Sync()

	// Notification pipeline: watch once an authenticated user is present.
	useNotificationMonitor()
	// Read marks shared with the Plebeian Signer and the user's other browsers (ADR-0073).
	useReadMarkSync()
	useAuctionWinMonitor()
	// The app as its own settlement courier: while it is open and holds the escrow
	// for a bid whose outcome is due, it watches the relay for the kind-1451,
	// executes the committed swap, publishes the kind-1452 carrier and claims.
	useArenaSettlementCourier()

	return null
}
