/**
 * `arenaFreshTop.ts` — merge a fresh read of the chain's bid admissions into a
 * lot model just before a bid locks its escrow (ADR-0076).
 *
 * The pre-send check (`checkArenaBid`) applies the chain's raise rule against
 * the model's `topBidTotal`. A page whose live read has fallen behind holds an
 * old top, and a bid that only ties the chain's real top is then locked and
 * published, and the chain refuses it at `CheckTx` without a word. One fresh
 * read of the lot's kind-1449 admissions fixes the floor: every admitted bid
 * strictly exceeds the top before it, so the admission with the greatest
 * height names the chain's current top position.
 *
 * The merge only ever **raises** the floor. Admissions the page already held
 * are kept; new ones are added; `topBidTotal` becomes the greater of the
 * page's top and the latest admission's position. A fresh read can never make
 * a bid easier to place than the page's own read.
 *
 * Pure: no network, no React.
 */

import type { ParsedArenaBidAdmit } from './arenaBidAdmitRead'
import type { ArenaAuctionDetailModel, ArenaBidAdmissionModel } from './view'

/** The latest live admission: the chain's current top leg. `null` when none is read. */
export function latestArenaAdmission(
	admissions: readonly Pick<ArenaBidAdmissionModel, 'bidId' | 'bidder' | 'position' | 'height'>[],
	refundsByBid: Readonly<Record<string, number>> = {},
): Pick<ArenaBidAdmissionModel, 'bidId' | 'bidder' | 'position' | 'height'> | null {
	let top: Pick<ArenaBidAdmissionModel, 'bidId' | 'bidder' | 'position' | 'height'> | null = null
	for (const admission of admissions) {
		if (refundsByBid[admission.bidId] !== undefined) continue
		if (top === null || admission.height > top.height || (admission.height === top.height && admission.position > top.position)) {
			top = admission
		}
	}
	return top
}

export interface ArenaFreshAdmissionsMerge<M> {
	/** The model the bid is checked and published against. */
	model: M
	/** True when the fresh read raised the top above the page's own. */
	topMoved: boolean
	/** The chain's top position after the merge, or `null` when none is known. */
	topBidTotal: number | null
}

type MergeableModel = Pick<ArenaAuctionDetailModel, 'coordinate' | 'admissions' | 'refundsByBid' | 'topBidTotal' | 'bidCount'>

/**
 * Merge freshly read bid admissions for this lot into the model. Admissions
 * for any other lot are ignored. The returned model is a new object; the input
 * is not mutated.
 */
export function withFreshArenaAdmissions<M extends MergeableModel>(
	model: M,
	fresh: readonly ParsedArenaBidAdmit[],
): ArenaFreshAdmissionsMerge<M> {
	const admissions: Record<string, ArenaBidAdmissionModel> = { ...model.admissions }
	let added = 0
	for (const admit of fresh) {
		if (admit.auctionId !== model.coordinate) continue
		const prior = admissions[admit.bidId]
		// The earliest anchored height is the height the bid was admitted at.
		if (prior !== undefined && prior.height <= admit.height) continue
		admissions[admit.bidId] = {
			bidId: admit.bidId,
			bidder: admit.bidder,
			amount: admit.amount,
			position: admit.position,
			highBid: admit.highBid,
			height: admit.height,
			blockHash: admit.blockHash,
			eventId: admit.eventId,
			validatorPubkey: admit.signerPubkey,
		}
		added += 1
	}
	const latest = latestArenaAdmission(Object.values(admissions), model.refundsByBid)
	const pageTop = model.topBidTotal
	const freshTop = latest === null ? null : latest.position
	const topBidTotal = pageTop === null ? freshTop : freshTop === null ? pageTop : Math.max(pageTop, freshTop)
	const topMoved = freshTop !== null && (pageTop === null || freshTop > pageTop)
	if (added === 0 && !topMoved) return { model, topMoved: false, topBidTotal }
	return {
		model: {
			...model,
			admissions,
			topBidTotal,
			// A read top with no counted bid would make the floor `unknown`
			// (`arenaBidFloor`): the admission is itself proof of a bid.
			bidCount: topMoved ? Math.max(model.bidCount, 1) : model.bidCount,
		},
		topMoved,
		topBidTotal,
	}
}
