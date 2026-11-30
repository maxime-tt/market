/**
 * The seller's live-stream control for one auction lot (ADR-0063).
 *
 * It is the only place in the app that publishes camera and microphone. The
 * media goes to LiveKit, never to a relay; the auction event is untouched. The
 * server starts Egress so viewers can watch the same room as HLS.
 *
 * The control also owns the **presence** series: the seller's kind-30311
 * activity that tells the network this lot is being streamed. While live it
 * republishes on the heartbeat cadence, so a viewer can tell "live" from "the
 * seller disappeared" without ever receiving a "stop" the seller never sent.
 *
 * The component is host-owned (`platform/web`), so it may read the signer and
 * call the app's own routes. It renders only for the lot's seller.
 */

import { useEffect, useRef, useState } from 'react'
import type { Room } from 'livekit-client'
import { LIVE_PRESENCE_HEARTBEAT_SECONDS, type LivePresenceView } from '@sdk/core/nostr/live-presence'
import type { LiveActivityStatus } from '@sdk/core/nostr/nip53'
import { publishLivePresence } from './livePresence'
import { publishToLiveKit, requestLiveToken, startLiveEgress, stopLiveEgress } from './liveClient'
import type { LiveKitStatus } from './liveClient'

/** The auction facts a presence event needs. The host reads them from the lot. */
export interface LivePresenceContext {
	auctionCoord: string
	sellerPubkey: string
	title: string | null
	summary: string | null
	image: string | null
	startsAt: number
	endsAt: number
	relays: string[]
	windowStatus: LiveActivityStatus
}

export interface LiveStreamHostProps {
	auction: string
	presence: LivePresenceContext
	/** The seller's own presence view, so the control can show "announced". */
	view: LivePresenceView
	enabled: boolean
	status: LiveKitStatus
	onChanged: () => void | Promise<void>
}

type Phase = 'idle' | 'starting' | 'live' | 'stopping' | 'error'

/** The VOD playlist Egress leaves beside the live one. */
function recordingUrlOf(hlsUrl: string | null): string | null {
	if (hlsUrl === null) return null
	return hlsUrl.replace(/live\.m3u8$/, 'index.m3u8')
}

/**
 * The app's start route answers with a same-origin path. A presence event is
 * read by other clients on other origins, so the `streaming` tag must carry an
 * absolute URL — a relative one resolves against the *reader's* origin and
 * points at nothing.
 */
function absoluteUrl(path: string): string {
	if (/^https?:\/\//i.test(path)) return path
	if (typeof window === 'undefined') return path
	return new URL(path, window.location.origin).toString()
}

export function LiveStreamHost({ auction, presence, view, enabled, status, onChanged }: LiveStreamHostProps) {
	const [phase, setPhase] = useState<Phase>('idle')
	const [error, setError] = useState<string | null>(null)
	const roomRef = useRef<Room | null>(null)
	const previewRef = useRef<HTMLVideoElement>(null)
	const startedHere = useRef(false)
	const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null)
	const streamingUrlRef = useRef<string | null>(null)
	/**
	 * Whether the app's status read has *ever* confirmed this lot live.
	 *
	 * The status is polled, so it lags the seller's own click by up to a refresh
	 * interval. Without this, the sync effect below would see `status.live ===
	 * false` the instant the seller went live and reset the phase back to idle —
	 * the control would flicker from "You are live" to "Go live" and a second
	 * click would publish the camera twice. Only a status that was once live may
	 * take the phase *away* from live.
	 */
	const sawLive = useRef(false)

	const clearHeartbeat = () => {
		if (heartbeatRef.current !== null) {
			clearInterval(heartbeatRef.current)
			heartbeatRef.current = null
		}
	}

	const publish = async (streamingUrl: string | null, recordingUrl: string | null = null) => {
		await publishLivePresence({
			auctionCoord: presence.auctionCoord,
			sellerPubkey: presence.sellerPubkey,
			title: presence.title ?? '',
			summary: presence.summary ?? '',
			image: presence.image ?? undefined,
			status: presence.windowStatus,
			startsAt: presence.startsAt,
			maxEndAt: presence.endsAt,
			relays: presence.relays,
			streamingUrl,
			recordingUrl,
		})
	}

	useEffect(() => {
		if (status.live) {
			sawLive.current = true
			if (phase !== 'live') setPhase('live')
			return
		}
		// Only a status that was once live may end the local phase: a lagging
		// first read must not undo the seller's own click.
		if (phase === 'live' && sawLive.current) setPhase('idle')
	}, [status.live, phase])

	useEffect(() => {
		return () => {
			clearHeartbeat()
			const room = roomRef.current
			roomRef.current = null
			if (room) void room.disconnect()
			if (startedHere.current) {
				startedHere.current = false
				void stopLiveEgress(auction).catch(() => {})
				// Best effort: a closed tab publishes "not streaming" so the next
				// viewer sees the drop at once instead of waiting out the window.
				void publish(null, null).catch(() => {})
			}
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [auction])

	/** Publish "I plan to stream this lot" without starting the camera. */
	const announce = async () => {
		setError(null)
		try {
			await publish(null, null)
			await onChanged()
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause))
		}
	}

	const start = async () => {
		setError(null)
		setPhase('starting')
		try {
			const token = await requestLiveToken(auction)
			const room = await publishToLiveKit(token)
			roomRef.current = room
			const { Track } = await import('livekit-client')
			const publication = room.localParticipant.getTrackPublication(Track.Source.Camera)
			const preview = previewRef.current
			if (preview) publication?.track?.attach(preview)
			const started = await startLiveEgress(auction)
			const streamingUrl = absoluteUrl(started.hlsUrl)
			streamingUrlRef.current = streamingUrl
			startedHere.current = true
			await publish(streamingUrl)
			clearHeartbeat()
			heartbeatRef.current = setInterval(() => {
				const url = streamingUrlRef.current
				if (url === null) return
				void publish(url).catch(() => {})
			}, LIVE_PRESENCE_HEARTBEAT_SECONDS * 1000)
			setPhase('live')
			await onChanged()
		} catch (cause) {
			const room = roomRef.current
			roomRef.current = null
			if (room) void room.disconnect()
			clearHeartbeat()
			setError(cause instanceof Error ? cause.message : String(cause))
			setPhase('error')
		}
	}

	const stop = async () => {
		setError(null)
		setPhase('stopping')
		clearHeartbeat()
		const recording = recordingUrlOf(streamingUrlRef.current)
		streamingUrlRef.current = null
		try {
			await stopLiveEgress(auction)
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause))
		} finally {
			const room = roomRef.current
			roomRef.current = null
			if (room) void room.disconnect()
			startedHere.current = false
			// The seller ended it deliberately; the next status read must not be
			// able to read the old "live" back into the control.
			sawLive.current = false
			// Publish "not streaming" with the kept recording when there is one,
			// so a viewer sees "Stream ended" rather than "never streamed".
			try {
				await publish(null, recording)
			} catch (cause) {
				setError(cause instanceof Error ? cause.message : String(cause))
			}
			setPhase('idle')
			await onChanged()
		}
	}

	if (!enabled) return null

	const live = phase === 'live' || status.live
	const busy = phase === 'starting' || phase === 'stopping'
	const announced = view === 'announced'

	return (
		<div className="arn-live-host" data-testid="arena-live-host" data-live={live ? 'true' : 'false'} data-view={view}>
			<div className="arn-live-host__head">
				<span className="arn-live-host__dot" aria-hidden="true" />
				<strong>{live ? 'You are live' : announced ? 'Stream announced' : 'Live stream your auction'}</strong>
			</div>
			<p className="arn-live-host__copy">
				{live
					? 'Your camera and microphone are published to this lot. Viewers watch the stream in the gallery below. The presence heartbeat keeps it live.'
					: announced
						? 'You have announced a live stream. Viewers see the announcement until you start; the auction event does not change.'
						: 'Start your camera and microphone. Viewers watch the stream in the gallery below; the auction event does not change.'}
			</p>
			<video ref={previewRef} className="arn-live-host__preview" muted playsInline autoPlay aria-label="Your live preview" />
			{error !== null && (
				<p className="arn-live-host__error" role="alert">
					{error}
				</p>
			)}
			<div className="arn-live-host__actions">
				{live ? (
					<button type="button" className="arn-live-host__stop" onClick={() => void stop()} disabled={busy}>
						{phase === 'stopping' ? 'Stopping…' : 'Stop streaming'}
					</button>
				) : (
					<>
						<button type="button" className="arn-live-host__start" onClick={() => void start()} disabled={busy}>
							{phase === 'starting' ? 'Starting…' : 'Go live'}
						</button>
						{!announced && (
							<button type="button" className="arn-live-host__announce" onClick={() => void announce()} disabled={busy}>
								Announce stream
							</button>
						)}
					</>
				)}
			</div>
		</div>
	)
}
