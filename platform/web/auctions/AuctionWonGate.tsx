/**
 * The always-mounted "you won" gate (ADR-0037).
 *
 * Same decision as `AuctionWonModal`: show the dialog only when the signed-in
 * user has an active auction-won notification. The dialog itself (the lot read,
 * and through it the bid panel and Cashu wallet) is a separate chunk, fetched
 * the first time there is a win to show.
 */
import { lazy, Suspense } from 'react'
import { useStore } from '@tanstack/react-store'
import { auctionWonPayloadOf, useAppNotifications } from '@platform/web/notifications'
import { authStore } from '@platform/web/auth/authStore'

const AuctionWonDialog = lazy(() => import('@platform/web/auctions/AuctionWonModal').then((m) => ({ default: m.AuctionWonDialog })))

export function AuctionWonGate() {
	const { active } = useAppNotifications()
	const win = active.map(auctionWonPayloadOf).find((payload) => payload !== null) ?? null
	const { isAuthenticated, user } = useStore(authStore)

	if (!win || !isAuthenticated || !user?.pubkey || win.bidderPubkey !== user.pubkey) return null
	return (
		<Suspense fallback={null}>
			<AuctionWonDialog win={win} />
		</Suspense>
	)
}
