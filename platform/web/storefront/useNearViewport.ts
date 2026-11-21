import { useEffect, useRef, useState } from 'react'

/**
 * True once the sentinel comes within `margin` of the viewport, and stays true.
 *
 * Below-the-fold home sections use it to hold their relay reads until the
 * visitor scrolls towards them (ADR-0038), so they don't share a phone's
 * bandwidth with what's on screen. No IntersectionObserver (old browsers, the
 * server) means "visible now", so nothing is ever left unread.
 */
export function useNearViewport<T extends Element = HTMLDivElement>(margin = '800px') {
	const ref = useRef<T | null>(null)
	const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
	useEffect(() => {
		if (near) return
		const node = ref.current
		if (!node || typeof IntersectionObserver === 'undefined') {
			setNear(true)
			return
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setNear(true)
					observer.disconnect()
				}
			},
			{ rootMargin: margin },
		)
		observer.observe(node)
		return () => observer.disconnect()
	}, [near, margin])
	return [ref, near] as const
}
