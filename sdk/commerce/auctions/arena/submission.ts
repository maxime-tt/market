/**
 * `submission.ts` — the arena 1440-series **submission state shapes**: what a
 * surface may say about a bid or a create it has just published, as the publish
 * path reports it. These unions are the data the relay publish path produces
 * (`sdk/commerce/auctions/arena/arenaBidPublish.ts`,
 * `sdk/commerce/auctions/arena/arenaAuctionCreate.ts`) and the data the ui
 * steppers render, so they are declared once here for both sides instead of
 * each re-declaring them. The pure derivations that step a state and the
 * user-visible copy that renders it stay in the ui components
 * (`ui/auction/arena/bid-panel.tsx`, `ui/auction/arena/create-stepper.tsx`),
 * because those are what a screen shows, not what the logic produces.
 *
 * These are **plain data** (`ui/AGENTS.md`): a discriminated union of states,
 * each step resting on its own fact. The transition that produces the next
 * state lives next to the publish path, not here.
 *
 * **Pure: no network, no React, no relay.**
 */

// =========================================================================
// A bid's submission
// =========================================================================

/**
 * What the surface may say about a bid the bidder just submitted.
 *
 * Not two states (`AGENTS.md:41-46`): "the escrow is being locked", "the escrow
 * is locked and the event is being offered", "some relays acknowledged", "no
 * relay acknowledged", "a relay acknowledged but nothing has come back on the
 * read", "the chain admitted it", "the chain has not decided yet", and "the
 * chain has demonstrably stopped committing" are different facts, and collapsing
 * them into "success/failure" would hide the one case a bidder most needs to
 * know about.
 *
 * **The stepper's facts.** The three steps of the submission stepper
 * (`bidSubmissionStepper`, `ui/auction/arena/bid-panel.tsx`) each rest on their
 * own fact and nothing else:
 *
 * - **lock** — the app's own funding step completed ({@link phase: 'locking'}
 *   while it runs, past it once the escrow is locked);
 * - **relay publish** — at least one relay ACKed the signed event
 *   (`presumed` and everything after it carry `acceptedBy`);
 * - **validator confirmation** — an `arena.bidadmit.v1` fact names this bid id
 *   ({@link phase: 'admitted'}). No ACK, no timeout and no `highAmount` reaches
 *   it.
 *
 * **Waiting is not failing.** `unconfirmed` is the state for "the app has not
 * yet read the chain's word", and it says so; only a zero-ACK publish and a
 * signing failure are failures, and the chain's *demonstrated* stall is its own
 * state, with the window that demonstrates it.
 */
export type ArenaBidSubmissionState =
	/** Nothing submitted since this page loaded. */
	| { phase: 'idle' }
	/** The app's own funding step is running: the escrow lock is being written at the mint. */
	| { phase: 'locking'; amount: number }
	/** The escrow is locked and the signed event is being offered to relays; nothing is ACKed yet. */
	| { phase: 'publishing'; amount: number }
	/** ≥1 relay ACKed the event, but the read has not yet delivered it back. **Presumed, not seen.** */
	| { phase: 'presumed'; amount: number; eventId: string; acceptedBy: string[]; totalRelays: number }
	/** The read delivered the bid back: the relays hold it. Still not an outcome (`bid-rules.ts`). */
	| { phase: 'seen'; amount: number; eventId: string; acceptedBy: string[]; totalRelays: number }
	/**
	 * The chain **admitted** this bid: an `arena.bidadmit.v1` fact (kind 1449)
	 * names this bid id, anchored at the bid's own committed height. This is the
	 * only state in which the panel may say the bid is in, and it carries the
	 * chain's own `position`/`highBid` for the bid.
	 */
	| {
			phase: 'admitted'
			amount: number
			eventId: string
			acceptedBy: string[]
			totalRelays: number
			/** The chain's admission fact for this bid, as the panel states it. */
			admission: { position: number; highBid: string; height: number; blockHash: string }
	  }
	/**
	 * The bid is on the relay but **not** in committed state while the chain is
	 * advancing, and **no `arena.bidadmit.v1` fact read names this bid**: the chain
	 * has not admitted it. **Not** a network problem. The escrow is locked until
	 * `locktime`, and the bidder can reclaim the funds through the lock's refund
	 * path. The panel never invents a reason.
	 */
	| { phase: 'not-accepted'; amount: number; eventId: string; locktime: number | null; reclaimable: boolean }
	/**
	 * The bid is on the relay, the chain has committed nothing that shows whether
	 * it admitted it, and the app has **not** seen the chain advance. This is a
	 * *waiting* state, never a failure: no admission fact exists yet, so nothing
	 * is claimed about the bid and the surface keeps reading.
	 *
	 * `acceptedBy`/`totalRelays` are the relay ACKs it has carried since
	 * `presumed` (the app never drops a fact it holds), and `watchingSince`
	 * (unix seconds) is when the app began waiting — the window the stall claim
	 * is measured over (`arenaBidPublish.ts` `ARENA_CHAIN_STALLED_AFTER_SEC`).
	 */
	| { phase: 'unconfirmed'; amount: number; eventId: string; acceptedBy: string[]; totalRelays: number; watchingSince: number }
	/**
	 * The chain **recorded** a refusal of this bid (a kind-1450 naming its event
	 * id). `reason` is the chain's own words, verbatim. Only a bid refused at
	 * delivery is recorded; one refused at admission leaves no record, and the
	 * panel never supplies a reason the chain did not state.
	 */
	| { phase: 'refused'; amount: number; eventId: string; reason: string; locktime: number | null; reclaimable: boolean }
	/**
	 * The bid is on the relay but not in committed state and the app has read the
	 * chain's committed state stand still for long enough to demonstrate that the
	 * chain is not advancing: that is an infrastructure problem, not the bid.
	 * `stalledForSec` is the window the app itself watched — the only thing that
	 * makes the claim true — and the panel states it in words.
	 */
	| { phase: 'infrastructure'; amount: number; eventId: string; stalledForSec: number }
	/**
	 * Signed and offered, but **no** relay ACKed. Published nowhere — fail closed.
	 * `escrowLocked` is `true` when the escrow lock had already completed before
	 * the publish failed — the one fact the stepper's lock step rests on.
	 */
	| { phase: 'unpublished'; amount: number; eventId: string | null; reason: string; escrowLocked?: boolean }
	/**
	 * Signing failed, or the wallet refused; nothing was published and nothing was
	 * signed. `escrowLocked` as on `unpublished`.
	 */
	| { phase: 'failed'; amount: number; reason: string; escrowLocked?: boolean }

// =========================================================================
// A create's acceptance
// =========================================================================

/** What the create's publish path reported, and every later state carries through. */
export interface ArenaCreatePublishedFacts {
	/** The signed create's event id. */
	eventId: string
	/** `1440:<seller>:<d>` — the coordinate the chain accepts. */
	coordinate: string
	/** The relays that ACKed the signed event. Storage, not acceptance. */
	acceptedBy: string[]
	/** How many relays were offered the event. */
	totalRelays: number
}

/**
 * One create submission, from the relay ACKs to the chain's word.
 *
 * `published` is **still reading** (≥1 relay has the event and the chain has
 * said nothing yet); `accepted` and `refused` are the chain's own facts. There
 * is no earlier phase on purpose: the app's own publish work is the form's
 * pending button, and a publish that reached no relay has nothing to step
 * through — the form reports that failure where the seller can fix it and retry.
 */
export type ArenaCreateAcceptanceState =
	/**
	 * ≥1 relay ACKed the signed event and **the read has not yet delivered the
	 * chain's word** — neither a create-admission nor a refusal. This is a waiting
	 * state: the step says "still reading", and it never reads as accepted.
	 */
	| ({ phase: 'published' } & ArenaCreatePublishedFacts)
	/** The chain's `arena.createadmit.v1` fact names this lot's coordinate. */
	| ({ phase: 'accepted'; acceptedHeight: number } & ArenaCreatePublishedFacts)
	/** The chain published a kind-1450 refusal of this create. `reason` is verbatim. */
	| ({ phase: 'refused'; reason: string } & ArenaCreatePublishedFacts)
