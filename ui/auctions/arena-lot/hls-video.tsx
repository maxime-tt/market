/**
 * An HLS `<video>` for the auction's "live" gallery slot.
 *
 * Safari plays HLS natively. Every other browser needs Media Source
 * Extensions, so this component loads `hls.js` only when the source is a live
 * playlist and the browser cannot play it itself. The import is dynamic: a lot
 * with no live stream never downloads the player.
 *
 * Props-only (`ui/AGENTS.md`): it owns no read, no signer and no network path
 * other than the media URL it is given.
 */
import { useEffect, useRef } from 'react'

export interface HlsVideoProps {
	src: string
	className?: string
	ariaLabel?: string
	/** Start muted. Live streams autoplay muted, as browsers require. */
	muted?: boolean
	controls?: boolean
}

export function HlsVideo({ src, className, ariaLabel, muted = true, controls = true }: HlsVideoProps) {
	const ref = useRef<HTMLVideoElement>(null)

	useEffect(() => {
		const video = ref.current
		if (video === null) return
		let destroyed = false
		let hls: { destroy: () => void } | null = null

		const native = video.canPlayType('application/vnd.apple.mpegurl') !== ''
		const playNative = (): void => {
			video.src = src
			void video.play().catch(() => {})
		}

		// Prefer hls.js wherever Media Source Extensions exist. Some Chromium
		// builds answer "maybe" to canPlayType('application/vnd.apple.mpegurl')
		// but cannot actually decode an HLS playlist, which leaves a dead
		// spinner. Safari cannot run hls.js and does play HLS natively, so the
		// native branch stays as the fallback.
		void import('hls.js')
			.then(({ default: Hls }) => {
				if (destroyed) return
				if (!Hls.isSupported()) {
					if (native) playNative()
					return
				}
				const instance = new Hls({ lowLatencyMode: true, liveSyncDurationCount: 3 })
				hls = instance
				instance.loadSource(src)
				instance.attachMedia(video)
				instance.on(Hls.Events.MANIFEST_PARSED, () => {
					void video.play().catch(() => {})
				})
			})
			.catch(() => {
				if (native) playNative()
			})

		return () => {
			destroyed = true
			hls?.destroy()
			video.removeAttribute('src')
			video.load()
		}
	}, [src])

	return <video ref={ref} className={className} controls={controls} muted={muted} playsInline aria-label={ariaLabel} />
}
