/**
 * One status, one button (ADR-0055).
 *
 * The editor used to show a Public/Private switch beside a Publish button,
 * which left the author to work out from two controls whether visitors could
 * see their page and whether their latest edits were among what they saw. This
 * folds both into a single answer and names the button after exactly what it
 * will do.
 *
 * Visibility is never changed by the button. `enabled` (shown to visitors or
 * hidden) is still the author's own switch, now in Page settings; the button
 * publishes whatever that switch says, and its label says which.
 */
export type StorefrontPublishTone = 'draft' | 'live' | 'pending' | 'hidden'

export interface StorefrontPublishState {
	tone: StorefrontPublishTone
	/** The status pill's words. */
	status: string
	/** The primary button's words. */
	action: string
	/** False when there is nothing to publish. */
	canPublish: boolean
}

export interface StorefrontPublishInput {
	/** The draft's visibility: shown to visitors (true) or hidden. */
	enabled: boolean
	/** Whether the last published copy is shown to visitors. */
	live: boolean
	/** Whether any copy has been published at this address. */
	hasPublished: boolean
	/** Unpublished edits (or a visibility change) in the draft. */
	dirty: boolean
	/** "shop" for a seller's storefront, "page" for any other address. */
	noun: 'shop' | 'page'
}

export function storefrontPublishState({ enabled, live, hasPublished, dirty, noun }: StorefrontPublishInput): StorefrontPublishState {
	if (enabled) {
		if (!live) return { tone: 'draft', status: 'Draft — not live yet', action: 'Go live', canPublish: true }
		if (dirty) return { tone: 'pending', status: 'Live · changes not live yet', action: `Update ${noun}`, canPublish: true }
		return { tone: 'live', status: 'Live', action: 'Up to date', canPublish: false }
	}
	// Hidden in the draft.
	if (live) return { tone: 'pending', status: 'Live · hiding on next save', action: `Hide ${noun}`, canPublish: true }
	if (hasPublished && !dirty) return { tone: 'hidden', status: 'Hidden from visitors', action: 'Saved', canPublish: false }
	return { tone: 'hidden', status: 'Hidden from visitors', action: 'Save hidden', canPublish: true }
}

/** The toast after a successful publish. It says what visitors now see, not which relays answered. */
export function storefrontPublishedMessage({
	enabled,
	wasLive,
	noun,
	isHomePage,
}: {
	enabled: boolean
	wasLive: boolean
	noun: 'shop' | 'page'
	isHomePage?: boolean
}): { kind: 'success' | 'warning'; text: string } {
	const Noun = noun === 'shop' ? 'Your shop' : 'Your page'
	if (enabled) return { kind: 'success', text: wasLive ? `${Noun} is updated` : `${Noun} is live` }
	// The home page is the one place hiding silently changes what visitors see
	// (the standard home keeps showing), so say so.
	if (isHomePage)
		return {
			kind: 'warning',
			text: 'Saved but hidden, so the homepage keeps showing the standard page. Turn on "Show to visitors" in Page settings to use it.',
		}
	return { kind: 'success', text: wasLive ? `${Noun} is hidden from visitors` : 'Saved. Hidden from visitors' }
}
