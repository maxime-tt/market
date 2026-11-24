/**
 * platform/web/ssr/useHydrated.ts — false on the server and during hydration,
 * true afterwards (ADR-0048).
 *
 * A server-rendered page is hydrated against its HTML, and React keeps the
 * server's attributes where the first client render differs (it does not patch
 * them). A value the server cannot know, such as whether an event is bound to
 * the browser's NDK, must therefore wait until after hydration. With
 * `useSyncExternalStore`, hydration reads the server snapshot (false) and React
 * re-renders with the client snapshot (true) straight after; a page the browser
 * renders itself reads true from the first render.
 */
import { useSyncExternalStore } from 'react'

const subscribe = () => () => {}

export function useHydrated(): boolean {
	return useSyncExternalStore(
		subscribe,
		() => true,
		() => false,
	)
}
