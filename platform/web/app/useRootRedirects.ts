import { configStore } from '@platform/web/config/appConfigStore'
import { useAmIAdmin } from '@platform/web/app-settings/appSettingsQuery'
import { useAmISeller } from '@platform/web/seller/sellerQuery'
import { experienceForPath, isSellerDoor } from '@ui/nav/experience'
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
export function useRootRedirects() {
	const config = useStore(configStore, (s) => s.config)
	const navigate = useNavigate()
	const location = useLocation()
	const { amIAdmin, isLoading: isLoadingAdmin } = useAmIAdmin(config?.appPublicKey)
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
		if (experience === 'admin' && !amIAdmin) navigate({ to: '/' })
		else if (experience === 'seller' && !amISeller && !door) navigate({ to: '/' })
	}, [experience, door, amIAdmin, amISeller, isLoadingAdmin, isLoadingSeller, navigate])
}
