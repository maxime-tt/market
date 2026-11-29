/**
 * The seller's live-stream control for one auction lot.
 *
 * It is the only place in the app that publishes camera and microphone. The
 * media goes to LiveKit, never to a relay; the auction event is untouched. The
 * server starts Egress so viewers can watch the same room as HLS in the lot's
 * existing "live" gallery slot.
 *
 * The component is host-owned (`platform/web`), so it may read the signer and
 * call the app's own routes. It renders only for the lot's seller.
 */

import { useEffect, useRef, useState } from 'react'
import type { Room } from 'livekit-client'
import { publishToLiveKit, requestLiveToken, startLiveEgress, stopLiveEgress } from './liveClient'
import type { LiveKitStatus } from './liveClient'

export interface LiveStreamHostProps {
	auction: string
	enabled: boolean
	status: LiveKitStatus
	onChanged: () => void | Promise<void>
}

type Phase = 'idle' | 'starting' | 'live' | 'stopping' | 'error'

export function LiveStreamHost({ auction, enabled, status, onChanged }: LiveStreamHostProps) {
	const [phase, setPhase] = useState<Phase>('idle')
	const [error, setError] = useState<string | null>(null)
	const roomRef = useRef<Room | null>(null)
	const previewRef = useRef<HTMLVideoElement>(null)
	const startedHere = useRef(false)

	useEffect(() => {
		if (status.live && phase === 'idle') setPhase('live')
		if (!status.live && phase === 'live') setPhase('idle')
	}, [status.live, phase])

	useEffect(() => {
		return () => {
			const room = roomRef.current
			roomRef.current = null
			if (room) void room.disconnect()
			if (startedHere.current) {
				startedHere.current = false
				void stopLiveEgress(auction).catch(() => {})
			}
		}
	}, [auction])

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
			await startLiveEgress(auction)
			startedHere.current = true
			setPhase('live')
			await onChanged()
		} catch (cause) {
			const room = roomRef.current
			roomRef.current = null
			if (room) void room.disconnect()
			setError(cause instanceof Error ? cause.message : String(cause))
			setPhase('error')
		}
	}

	const stop = async () => {
		setError(null)
		setPhase('stopping')
		try {
			await stopLiveEgress(auction)
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause))
		} finally {
			const room = roomRef.current
			roomRef.current = null
			if (room) void room.disconnect()
			startedHere.current = false
			setPhase('idle')
			await onChanged()
		}
	}

	if (!enabled) return null

	const live = phase === 'live' || status.live
	const busy = phase === 'starting' || phase === 'stopping'

	return (
		<div className="arn-live-host" data-testid="arena-live-host" data-live={live ? 'true' : 'false'}>
			<div className="arn-live-host__head">
				<span className="arn-live-host__dot" aria-hidden="true" />
				<strong>{live ? 'You are live' : 'Live stream your auction'}</strong>
			</div>
			<p className="arn-live-host__copy">
				{live
					? 'Your camera and microphone are published to this lot. Viewers watch the stream in the gallery below.'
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
					<button type="button" className="arn-live-host__start" onClick={() => void start()} disabled={busy}>
						{phase === 'starting' ? 'Starting…' : 'Go live'}
					</button>
				)}
			</div>
		</div>
	)
}
