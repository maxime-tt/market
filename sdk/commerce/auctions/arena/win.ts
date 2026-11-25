/**
 * `win.ts` — the auction-win notification payload shape.
 *
 * A won auction, projected from the **arena** read (`arenaWinRead.ts`). It is a
 * pure shape with no behaviour, so it lives in sdk beside `ArenaWinFact`: the
 * host's notification vocabulary (`platform/web/notifications/types.ts`) imports
 * it to keep it a member of the app's payload union, and the platform notifier,
 * the win check and the won-auction modal all speak it.
 *
 * `auctionRootEventId` is the lot's root 1440 event id — the identity the queue
 * de-duplicates a lot on. `lotD` + `lotSeller` are the lot page's own address
 * (`1440:<seller>:<d>`); the claim form needs the winning **verdict**'s event id
 * (`verdictEventId`) beside them, because the claim order cites the verdict that
 * named the winner. `bidAmount` is the winner's derived position, or `null` when
 * the read could not state it — stated, never invented as `0`.
 */
export interface AuctionWonPayload {
	readonly bidderPubkey: string
	readonly auctionRootEventId: string
	readonly bidEventId: string
	/** The latest winning verdict's event id — the claim form's `verdictEventId`. */
	readonly verdictEventId: string
	readonly bidAmount: number | null
	readonly lotD: string
	readonly lotSeller: string
}
