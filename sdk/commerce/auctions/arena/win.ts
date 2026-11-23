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
 * (`1440:<seller>:<d>` → `/auctions/<d>?seller=<seller>`), so the modal's CTA can
 * open the lot where the claim/fulfilment flow lives; the retired 30408 pipeline
 * used to identify the lot by its settlement event id, which the arena has no
 * equivalent for. `bidAmount` is the winner's derived position, or `null` when
 * the read could not state it — stated, never invented as `0`.
 */
export interface AuctionWonPayload {
	readonly bidderPubkey: string
	readonly auctionRootEventId: string
	readonly bidEventId: string
	readonly bidAmount: number | null
	readonly lotD: string
	readonly lotSeller: string
}