/**
 * The lot page's live-stream read: is LiveKit configured, and is this auction
 * live right now?
 *
 * The read is deliberately small and ephemeral. It does not touch the auction's
 * event, its bids or its verdict; it asks this app's own server whether an
 * Egress job is active for the lot's deterministic room. A viewer polls it
 * while the page is open; a seller's own start/stop calls refresh it
 * immediately.
 */

import { useCallback, useEffect, useState } from 'react'
import { fetchLiveConfig, fetchLiveStatus, type LiveKitStatus } from './liveClient'

const EMPTY: LiveKitStatus = { live: false, room: null, egressId: null, startedAt: null, hlsUrl: null }

export interface UseLiveStream {
	enabled: boolean
	status: LiveKitStatus
	refresh: () => Promise<void>
}

export function useLiveStream(auction: string | null, intervalMs = 5000): UseLiveStream {
	const [enabled, setEnabled] = useState(false)
	const [status, setStatus] = useState<LiveKitStatus>(EMPTY)

	const refresh = useCallback(async () => {
		if (auction === null) {
			setStatus(EMPTY)
			return
		}
		setStatus(await fetchLiveStatus(auction))
	}, [auction])

	useEffect(() => {
		let cancelled = false
		void fetchLiveConfig().then((config) => {
			if (!cancelled) setEnabled(config.enabled)
		})
		return () => {
			cancelled = true
		}
	}, [])

	useEffect(() => {
		if (!enabled || auction === null) return
		let cancelled = false
		const tick = async () => {
			const next = await fetchLiveStatus(auction)
			if (!cancelled) setStatus(next)
		}
		void tick()
		const timer = setInterval(() => void tick(), intervalMs)
		return () => {
			cancelled = true
			clearInterval(timer)
		}
	}, [enabled, auction, intervalMs])

	return { enabled, status, refresh }
}
