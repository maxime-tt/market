import { configStore } from '@platform/web/config/appConfigStore'
import { authStore } from '@platform/web/auth/authStore'
import { useAmIAdmin } from '@platform/web/app-settings/appSettingsQuery'
import { useAmISeller } from '@platform/web/seller/sellerQuery'
import { experienceForPath, isSellerDoor, SELLER_DOOR_PATH } from '@ui/nav/experience'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { useEffect } from 'react'

/**
 * Host wiring: the setup redirect and the experience gate that used to run as
 * effects inside `__root.tsx`.
 *
 * Deliberately NOT `beforeLoad`:
 * - The setup redirect must react to `configStore` while the user stays on
 *   `/setup` (setup completion flips `needsSetup`, and `setup.tsx` navigates
 *   itself); a `beforeLoad` only fires on navigation and would miss it.
 * - The gate depends on async queries (`useAmIAdmin`, `useAmISeller`) and the
 *   active user; gating in `beforeLoad` would change when the redirect fires and
 *   block the route render until the queries resolve. This is a client-side
 *   workflow control, not server enforcement.
 *
 * ADR-0049 decision 2: the route decides the experience (`experienceForPath`),
 * the role gates the door (ADR-0049 item 1's seller predicate and the admin
 * read). A gated path without its role falls back to the browse default; the
 * onboarding door is exempt so a would-be seller can reach it.
 */
export type AdminGateInput = {
	/** The app's pubkey from config; until it's known the admin list can't be read. */
	appPubkeyKnown: boolean
	/** The admin list has been read at least once (not just "not loading"). */
	settingsLoaded: boolean
	isAuthenticated: boolean
	/** A saved login is being restored (e.g. after a page refresh). */
	isAuthenticating: boolean
	isAdminOrOwner: boolean
}

/**
 * Whether an `/admin/*` visit should be sent home. Only a signed-in person who
 * is definitely not an admin or the owner leaves. While the config, the admin
 * list or a saved login is still loading — the normal state right after a
 * refresh — we wait; a signed-out visitor stays and the page shows its own
 * access message, so a refresh never bounces an admin to the home page.
 */
export function adminGateDecision(input: AdminGateInput): 'stay' | 'wait' | 'home' {
	if (!input.appPubkeyKnown || !input.settingsLoaded || input.isAuthenticating) return 'wait'
	if (!input.isAuthenticated) return 'stay'
	return input.isAdminOrOwner ? 'stay' : 'home'
}

export function useRootRedirects() {
	const config = useStore(configStore, (s) => s.config)
	const { isAuthenticated, isAuthenticating } = useStore(authStore)
	const navigate = useNavigate()
	const location = useLocation()
	const { amIAdmin, amIOwner, isLoading: isLoadingAdmin, adminSettings } = useAmIAdmin(config?.appPublicKey)
	const { amISeller, isLoading: isLoadingSeller } = useAmISeller(config?.appPublicKey)

	// The router's location, not `window.location`: the same value in the
	// browser, and it also exists when the server renders the app (ADR-0048).
	const { pathname } = location
	const isSetupPage = location.pathname === '/setup'
	const experience = experienceForPath(pathname)
	const door = isSellerDoor(pathname)

	useEffect(() => {
		if (config?.needsSetup && !isSetupPage) {
			navigate({ to: '/setup' })
		} else if (!config?.needsSetup && isSetupPage) {
			navigate({ to: '/' })
		}
	}, [config, navigate, isSetupPage])

	useEffect(() => {
		if (isLoadingAdmin || isLoadingSeller) return
		if (experience === 'admin') {
			const leave = adminGateDecision({
				appPubkeyKnown: !!config?.appPublicKey,
				settingsLoaded: adminSettings !== undefined,
				isAuthenticated,
				isAuthenticating,
				isAdminOrOwner: amIAdmin || amIOwner,
			})
			if (leave === 'home') navigate({ to: '/' })
		} else if (experience === 'seller' && !door && !isAuthenticated) {
			// ADR-0049 §3.7: a signed-out visitor stays put and the console renders
			// its sign-in gate. Bouncing to the onboarding door would ask someone
			// with no key to become a seller before they can even read the page.
		} else if (experience === 'seller' && !amISeller && !door) {
			// A signed-in seller path without the flag goes to the door, not home
			// (ADR-0049 item 1). Home is a dead end: the person asked to be
			// somewhere in the workspace, and the only thing that makes that
			// reachable is onboarding. The door is a route, so the panel stays
			// hidden until the flag exists.
			navigate({ to: SELLER_DOOR_PATH })
		}
	}, [
		experience,
		door,
		isAuthenticated,
		isAuthenticating,
		amIAdmin,
		amIOwner,
		adminSettings,
		config?.appPublicKey,
		amISeller,
		isLoadingAdmin,
		isLoadingSeller,
		navigate,
	])
}
