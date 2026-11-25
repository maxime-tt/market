import { createContext, useContext, type ReactNode } from 'react'

/**
 * Ambient facts every storefront block needs but none of them should ask for.
 *
 * `pubkey` is the page's author. Data blocks resolve their own Nostr queries
 * against it rather than taking a pubkey prop, so a page can never be authored
 * to display somebody *else's* listings as if they were the author's — the
 * document has no field capable of expressing that.
 *
 * `isEditing` is true inside the page-builder canvas. Blocks use it to stand in
 * for data they cannot have yet (an unbound product) and to keep the canvas
 * inert: clicking a link in the editor should select the block, not navigate
 * away. In the props-only view tree the builder canvas (platform host) is the
 * caller that supplies a provider with `isEditing: true`.
 */
export interface StorefrontContextValue {
	pubkey: string
	isEditing: boolean
	/** Editor only: where "Add your first product" in an empty product grid goes. */
	addProductHref?: string
	/**
	 * In-app navigation for a safe internal href, supplied by the platform host.
	 * Absent on the server and in the canvas: a block then renders a plain anchor
	 * (or an inert span while editing) and the browser decides what to do.
	 */
	navigate?: (href: string) => void
}

const StorefrontContext = createContext<StorefrontContextValue | null>(null)

export function StorefrontProvider({ value, children }: { value: StorefrontContextValue; children: ReactNode }) {
	return <StorefrontContext.Provider value={value}>{children}</StorefrontContext.Provider>
}

/**
 * Blocks render in both the published page and the builder canvas, and the
 * canvas can mount a component outside the provider while dragging. The
 * neutral default keeps that case from throwing mid-drag.
 */
export function useStorefrontContext(): StorefrontContextValue {
	return useContext(StorefrontContext) ?? { pubkey: '', isEditing: false }
}
