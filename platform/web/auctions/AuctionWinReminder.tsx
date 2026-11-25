/**
 * `AuctionWinReminder.tsx` — the floating reminder that survives a dismissed win.
 *
 * Dismissing the celebration modal records a `reminder` in
 * `auctionWinPromptState.ts` and drops the notification, so the modal never
 * returns. This button is the persistent next step: it sits above the router
 * (`AppOverlays`), shows while the signed-in winner still has a reminder, and
 * opens the same shipping form the modal does. Every ~12s it gives a short shake
 * (and, where the device supports it, a short vibration) to draw the eye — not
 * enough to be noise, enough not to be forgotten.
 */
import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { useStore } from '@tanstack/react-store'
import { Trophy } from 'lucide-react'
import { appNotifications, auctionWonPayloadOf } from '@platform/web/notifications'
import { authStore } from '@platform/web/auth/authStore'
import { arenaAuctionCoordinate, type AuctionWonPayload } from '@sdk/commerce/auctions/arena'
import { auctionWinRemindersFor, markAuctionWinClaimed, useAuctionWinPromptState } from '@platform/web/auctions/auctionWinPromptState'

const NUDGE_INTERVAL_MS = 12_000
const NUDGE_DURATION_MS = 500

const AuctionClaimDialog = lazy(() =>
	import('@platform/web/auctions/AuctionClaimDialog').then((module) => ({ default: module.AuctionClaimDialog })),
)

/** Drop exactly this win from the shared queue — never the queue head, which may be unrelated. */
function removeWinNotification(win: AuctionWonPayload): void {
	appNotifications.queue.remove((notification) => {
		const queued = auctionWonPayloadOf(notification)
		return queued?.auctionRootEventId === win.auctionRootEventId && queued.bidderPubkey === win.bidderPubkey
	})
}

function prefersReducedMotion(): boolean {
	return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
		? window.matchMedia('(prefers-reduced-motion: reduce)').matches
		: false
}

export function AuctionWinReminder() {
	const state = useAuctionWinPromptState()
	const { isAuthenticated, user } = useStore(authStore)
	const pubkey = isAuthenticated ? (user?.pubkey ?? '') : ''
	const reminder = auctionWinRemindersFor(state, pubkey)[0] ?? null
	const win = reminder?.win ?? null
	const [claimOpen, setClaimOpen] = useState(false)
	// localStorage-only state: leave the server render empty so hydration cannot mismatch on a stored reminder.
	const [mounted, setMounted] = useState(false)
	const buttonRef = useRef<HTMLButtonElement | null>(null)

	useEffect(() => {
		setMounted(true)
	}, [])

	// Re-arm the nudge for each distinct reminder; a claimed/replaced win ends it.
	const reminderKey = win ? `${win.auctionRootEventId}:${win.verdictEventId}` : null

	useEffect(() => {
		if (!reminderKey || typeof window === 'undefined') return
		const interval = window.setInterval(() => {
			if (prefersReducedMotion()) return
			const button = buttonRef.current
			if (button && typeof button.animate === 'function') {
				void button.animate(
					[
						{ transform: 'translateX(0)' },
						{ transform: 'translateX(-3px)' },
						{ transform: 'translateX(3px)' },
						{ transform: 'translateX(-2px)' },
						{ transform: 'translateX(0)' },
					],
					{ duration: NUDGE_DURATION_MS, easing: 'ease-in-out' },
				)
			}
			if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
				navigator.vibrate(60)
			}
		}, NUDGE_INTERVAL_MS)
		return () => window.clearInterval(interval)
	}, [reminderKey])

	if (!mounted || !win) return null

	const canClaim = win.bidAmount !== null && win.bidAmount > 0 && win.verdictEventId !== ''

	const finishClaim = () => {
		markAuctionWinClaimed(win)
		removeWinNotification(win)
		setClaimOpen(false)
	}

	return (
		<>
			<div className="fixed right-4 bottom-4 z-50 max-w-xs">
				<button
					ref={buttonRef}
					type="button"
					onClick={() => setClaimOpen(true)}
					disabled={!canClaim}
					className="group flex w-full items-center gap-3 rounded-lg border-2 border-amber-400 bg-background px-4 py-3 text-left shadow-2xl transition-colors hover:bg-amber-50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-70"
				>
					<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700">
						<Trophy className="h-5 w-5" />
					</span>
					<span className="min-w-0">
						<span className="block text-xs text-muted-foreground">You won an auction</span>
						<span className="block text-sm font-bold">Fill out shipping form</span>
						{!canClaim && <span className="block text-xs text-muted-foreground">Waiting for the winning amount…</span>}
					</span>
				</button>
				<span role="status" className="sr-only">
					You won an auction. Fill out the shipping form.
				</span>
			</div>

			{claimOpen && canClaim && (
				<Suspense fallback={null}>
					<AuctionClaimDialog
						open
						onOpenChange={(open) => {
							if (!open) setClaimOpen(false)
						}}
						auctionEventId={win.auctionRootEventId}
						auctionCoordinates={arenaAuctionCoordinate(win.lotSeller, win.lotD)}
						verdictEventId={win.verdictEventId}
						sellerPubkey={win.lotSeller}
						finalAmount={win.bidAmount ?? 0}
						onSubmitted={finishClaim}
					/>
				</Suspense>
			)}
		</>
	)
}
