/**
 * The lot's live-stream surface, driven by the seller's presence view
 * (ADR-0063). Presentational only: it takes the derived view and the URLs the
 * host resolved, and renders the state the protocol says is true.
 *
 * Freeze-on-drop: once a picture has played, the player stays mounted when the
 * stream goes away, so the last frame stays on screen behind a banner. The
 * alternative — unmounting — replaces a dropped stream with a black rectangle,
 * which reads as "the page broke" rather than "the seller went away".
 *
 * Keeping that promise needs a **sticky source**. The server reports `hlsUrl`
 * only while Egress is running, so the moment the stream ends the URL becomes
 * null; binding the player to it unmounted the video exactly when the last
 * frame was wanted. The last URL a picture actually played from is remembered
 * for the live/offline states. A recording is a different source and is not
 * sticky — it either exists or it does not.
 *
 * This component must never claim more than it knows. `live` is a claim by the
 * seller; `connecting` and `dropped` are the app's answer about the media. A
 * stale heartbeat is shown as "offline", never as "ended": the auction is still
 * running. And a drop is only described as "the picture never arrived" when no
 * picture ever did — once one has played, the banner says the frame is frozen,
 * because that is what the viewer is looking at.
 */

import { useEffect, useState } from 'react'
import type { LivePresenceView } from '@sdk/core/nostr/live-presence'
import { HlsVideo } from './hls-video'

export interface LiveStreamSlotProps {
	view: LivePresenceView
	/** The app's HLS URL for this lot, when the server has one. */
	hlsUrl: string | null
	/** A kept recording's URL, when the seller ended a stream that was kept. */
	recordingUrl?: string | null
	title: string | null
	/** Presence says live, but the app has no picture yet. */
	connecting?: boolean
	/** Presence says live and the app's picture never arrived past the grace window. */
	dropped?: boolean
}

const COPY: Record<Exclude<LivePresenceView, 'none'>, { label: string; detail: string }> = {
	announced: {
		label: 'Live stream announced',
		detail: 'The seller has announced a live stream for this lot. The picture appears when they start.',
	},
	live: {
		label: 'Live',
		detail: 'The seller is streaming this auction.',
	},
	offline: {
		label: 'The seller is offline',
		detail: 'The stream dropped. The last frame is frozen; the auction is still running.',
	},
	ended: {
		label: 'Stream ended',
		detail: 'The seller ended the live stream. The auction is still running.',
	},
	recording: {
		label: 'Stream ended',
		detail: 'The seller ended the live stream. The recording is available.',
	},
}

export function LiveStreamSlot({ view, hlsUrl, recordingUrl, title, connecting = false, dropped = false }: LiveStreamSlotProps) {
	// Sticky: a picture that has played stays mounted while the stream is merely
	// offline, so the last frame can be frozen rather than replaced by black.
	const [armed, setArmed] = useState(false)
	/**
	 * The last live URL a picture was mounted from. The server stops reporting
	 * `hlsUrl` as soon as Egress ends, so without this the player unmounts on
	 * the drop — the tear-down freeze-on-drop exists to prevent.
	 */
	const [lastLiveSrc, setLastLiveSrc] = useState<string | null>(null)

	useEffect(() => {
		if (hlsUrl !== null) setLastLiveSrc(hlsUrl)
	}, [hlsUrl])

	useEffect(() => {
		if (view === 'live' && hlsUrl !== null) setArmed(true)
		if (view === 'none' || view === 'ended' || view === 'recording') setArmed(false)
	}, [view, hlsUrl])

	if (view === 'none') return null

	const copy = COPY[view]
	// A recording carries its own URL; only the live path is sticky.
	const liveSrc = hlsUrl ?? (armed ? lastLiveSrc : null)
	const playerSrc = view === 'recording' ? (recordingUrl ?? null) : liveSrc
	const showPlayer = playerSrc !== null && (view === 'live' || view === 'offline' || view === 'recording') && (view !== 'live' || armed)
	// A drop after a picture has played is a freeze; a drop with no picture is
	// an absence, and there is nothing to freeze.
	const frozen = view === 'offline' || (dropped && armed)
	const showBanner = view !== 'live' || connecting || dropped
	const dropCopy = armed
		? { label: 'The seller’s stream dropped', detail: 'The last frame is frozen; the auction is still running.' }
		: { label: 'The seller’s stream dropped', detail: 'The picture never arrived. The auction is still running.' }
	const banner = dropped ? dropCopy : copy

	return (
		<div className="arn-live-slot" data-testid="arena-live-slot" data-view={view} data-frozen={frozen ? 'true' : 'false'}>
			{showPlayer && (
				<div className="arn-live-slot__stage">
					<HlsVideo
						src={playerSrc}
						className="arn-live-slot__video"
						muted
						ariaLabel={`${title ?? 'Lot'}, live stream`}
					/>
					{frozen && (
						<span className="arn-live-slot__freeze" aria-hidden="true">
							Frozen
						</span>
					)}
				</div>
			)}
			{showBanner && (
				<div className="arn-live-slot__banner" role="status">
					<span className="arn-live-slot__dot" aria-hidden="true" />
					<span>
						<strong>{banner.label}</strong>
						<small>{banner.detail}</small>
					</span>
				</div>
			)}
		</div>
	)
}
