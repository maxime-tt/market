/**
 * platform/web/layout/ConsoleChrome.tsx — the console shell for the seller and
 * admin experiences (ADR-0049 §3).
 *
 * The seller dashboard (`_dashboard-layout`) and the admin console
 * (`_admin-layout`) mount the same chrome, configured by experience. One
 * implementation, so the two cannot drift into two consoles: the
 * `admin-console` token scope, the appearance control (ADR-0022), the title
 * bar, the shared nav panel (`NavPanelHost`) and the content panel with its
 * back control, tabs and page title all live here.
 *
 * The layout routes stay composition only: each passes its `experience` and the
 * label its title bar shows. The message-detail special case that used to live
 * in the dashboard layout left with Messages (ADR-0049 item 5) — messages is a
 * browse screen now and this chrome never hosts it.
 */

import { Button } from '@ui/wrappers/button'
import { BackButton } from '@ui/nav/back-button'
import { NavTabs } from '@ui/nav/sidebar-nav'
import {
	DASHBOARD_NAV,
	isEditorWorkspaceRoute,
	isFullBleedRoute,
	isWidePanelRoute,
	resolveBackTarget,
	resolveNavTabs,
	showsPageTitle,
	type NavBackTarget,
} from '@ui/nav/model'
import { isSellerDoor, type Experience } from '@ui/nav/experience'
import { useIsNavWide } from '@platform/web/layout/navBreakpoint'
import { NavPanelHost } from '@platform/web/layout/NavPanelHost'
import { cn } from '@ui/utils/cn'
import { useAutoAnimate } from '@formkit/auto-animate/react'
import { useStore } from '@tanstack/react-store'
import { uiStore, uiActions } from '@platform/web/app/uiStore'
import { authStore } from '@platform/web/auth/authStore'
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import React from 'react'
import { useAdminAppearance } from '@platform/web/admin-theme/useAdminAppearance'
import { useAdminPortalTheme } from '@platform/web/admin-theme/useAdminPortalTheme'
import { StorefrontSignInPrompt } from '@ui/storefront/StorefrontSignInPrompt'

export interface ConsoleChromeProps {
	/** Which experience's nav panel this console mounts. */
	experience: Experience
	/** The label the console title bar shows (e.g. `Dashboard`, `Admin`). */
	title: string
}

// Component to show when user is not authenticated
function LoginPrompt({ pathname }: { pathname: string }) {
	const handleLoginClick = () => {
		uiActions.openDialog('login')
	}

	// The page builders say what they make, so a visitor arriving from a
	// "build your page" link knows why they are being asked to sign in.
	if (isEditorWorkspaceRoute(pathname)) return <StorefrontSignInPrompt onSignIn={handleLoginClick} />

	// ADR-0049 §3.7: a signed-out visitor stays on the seller path and sees the
	// gate instead of being bounced to the onboarding door. The card says why the
	// workspace needs a key and offers the two ways out: sign in, or browse.
	return (
		<div className="flex h-full min-h-[60vh] items-center justify-center p-6" data-testid="seller-gate">
			<div className="flex w-full max-w-md flex-col items-center gap-4 rounded-lg border border-border bg-background/70 p-6 text-center">
				<div className="flex flex-col gap-2">
					<p className="text-xs font-semibold uppercase tracking-widest text-primary">Seller workspace</p>
					<h2 className="font-heading text-2xl font-semibold text-foreground">Sign in to sell</h2>
					<p className="text-sm text-muted-foreground">The seller workspace needs a Nostr key. You can browse the market without one.</p>
				</div>
				<div className="flex flex-col items-center gap-2">
					<Button size="lg" onClick={handleLoginClick} data-testid="seller-sign-in">
						Sign in to sell
					</Button>
					<Link to="/" data-testid="seller-gate-browse" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
						Go to browse
					</Link>
				</div>
			</div>
		</div>
	)
}

export function ConsoleChrome({ experience, title }: ConsoleChromeProps) {
	const navigate = useNavigate()
	const location = useLocation()
	// One navigation breakpoint (ADR-0049 §7): below it the navigation is compact
	// and the panel is the bar's overlay; at and above it the panel is inline.
	const isCompact = !useIsNavWide()
	const [parent] = useAutoAnimate()
	const { dashboardTitle, dashboardHeaderAction } = useStore(uiStore)
	const { isAuthenticated } = useStore(authStore)

	// The tabs above a merged page, from the same model's data.
	const navTabs = resolveNavTabs(DASHBOARD_NAV, location.pathname)

	// Keep your place: after a route change, scroll the menu so the current
	// page's item is in view (only when it isn't already).
	const menuRef = React.useRef<HTMLElement | null>(null)
	React.useEffect(() => {
		const active = menuRef.current?.querySelector<HTMLElement>('[data-status="active"]')
		active?.scrollIntoView({ block: 'nearest' })
	}, [location.pathname])

	// Back control comes from the model's rules, not a per-path table.
	const backTarget = resolveBackTarget(location.pathname)
	const needsBackButton = !!backTarget && !isCompact
	const fullBleed = isFullBleedRoute(DASHBOARD_NAV, location.pathname)
	// The page builders fold the console menu away on desktop so the editor
	// columns and the live preview get the whole width. The menu stays one
	// click away and folds again whenever the route changes.
	const workspace = !isCompact && isEditorWorkspaceRoute(location.pathname)
	/**
	 * The onboarding door (ADR-0049 item 1) is where a person becomes a seller, so
	 * the seller workspace is not theirs yet: every panel row points at a path the
	 * gate will bounce out of, and the panel is a wall of links that cannot work.
	 * The door is a focused page, so it draws no panel. This keys off the path, not
	 * the role — the chrome does not depend on a capability.
	 */
	const onSellerDoor = isSellerDoor(location.pathname)
	// The fold flag lives in the shared UI state, because the one bar owns the
	// control (ADR-0049 §3). The console only reads it, and folds the panel back
	// on every route change so an editor always starts wide.
	const { workspaceMenuOpen } = useStore(uiStore)
	React.useEffect(() => {
		uiActions.setWorkspaceMenuOpen(false)
	}, [location.pathname])
	const showDesktopMenu = !workspace || workspaceMenuOpen
	// The console theme (ADR-0022): this admin's own style, colour and mode. The
	// appearance control itself now lives in the one bar (ADR-0049 §3), so the
	// chrome only reads the theme here and keeps the scope on its own root.
	const { appearance, resolvedMode } = useAdminAppearance()
	// Pop-ups opened from the console wear it too (the header's keep the public theme).
	useAdminPortalTheme(appearance, resolvedMode)

	const followBackTarget = (target: NavBackTarget) => {
		// A `history` target means "go back in browser history": order details are
		// reachable from both sales and purchases, so there is no single parent.
		if (target.kind === 'history') {
			window.history.back()
			return
		}
		navigate({ to: target.path })
	}

	const handleBackToParent = () => {
		if (backTarget) followBackTarget(backTarget)
	}

	const showTitle = showsPageTitle(DASHBOARD_NAV, location.pathname, needsBackButton)

	// Offsets follow the app bar's measured height (`--app-bar-h`, set by the
	// AppBar host); the old fixed 61px / 117px are only fallbacks.
	return (
		<div
			className="lg:flex lg:flex-col lg:h-[calc(100vh-var(--app-bar-h,61px))] admin-console"
			data-admin-style={appearance.style}
			data-admin-color={appearance.color}
			data-admin-mode={resolvedMode}
			data-testid="admin-console"
		>
			{/* Main container - responsive layout */}
			<div
				className={cn(
					'lg:flex lg:flex-1 lg:gap-6 lg:px-6 lg:pt-6 lg:pb-4 lg:max-w-none lg:min-h-0 lg:overflow-hidden',
					workspace && 'lg:px-3 lg:pt-3 lg:pb-3',
				)}
			>
				<div ref={parent} className={cn('lg:flex lg:gap-6 lg:w-full', workspace && 'lg:gap-3')}>
					{/*
					 * The experience panel, inline on a wide viewport exactly as
					 * before (workspace fold included). Below `xl` the same panel is
					 * the bar's overlay (`MobileMenu`), so nothing is drawn here.
					 */}
					{!isCompact && showDesktopMenu && !onSellerDoor && (
						<aside
							ref={menuRef}
							id="dashboard-menu"
							className="admin-panel admin-sidebar lg:flex-shrink-0 lg:bg-white lg:border lg:border-black lg:rounded lg:w-80 lg:max-h-full lg:overflow-y-auto"
						>
							<NavPanelHost experience={experience} />
						</aside>
					)}

					{/*
					 * Main content — always shown. On a compact viewport the panel is
					 * the bar's overlay, not a page of its own (ADR-0049 §4).
					 */}
					<div
						className={`admin-panel w-full lg:flex-1 lg:max-w-[67rem] lg:border lg:border-black lg:rounded lg:bg-white flex flex-col lg:max-h-full lg:overflow-hidden ${
							workspace || isWidePanelRoute(location.pathname) ? 'lg:max-w-none' : ''
						}`}
					>
						{/* Desktop back button and title - fixed to top of container */}
						{needsBackButton && (
							<div className="top-0 z-10 relative sticky flex flex-shrink-0 items-center bg-white mb-0 p-4 lg:p-8 pb-4 border-gray-200 border-b">
								<BackButton
									variant="inline"
									label={backTarget.kind === 'route' ? `Back to ${backTarget.label}` : 'Back'}
									ariaLabel={backTarget.kind === 'route' ? `Back to ${backTarget.label}` : 'Go back'}
									onClick={handleBackToParent}
								/>

								{!isCompact && (
									<h1 className="left-1/2 absolute flex items-center gap-2 font-bold text-[1.6rem] -translate-x-1/2">{dashboardTitle}</h1>
								)}

								{/* Header action button (e.g., Discard Edits) */}
								{dashboardHeaderAction && (
									<button
										onClick={dashboardHeaderAction.onClick}
										className="top-1/2 right-4 lg:right-8 absolute bg-pink-500 hover:bg-pink-600 px-3 py-1 rounded font-medium text-white text-sm transition-colors -translate-y-1/2"
									>
										{dashboardHeaderAction.label}
									</button>
								)}
							</div>
						)}

						<div className="flex-1 min-h-0 lg:overflow-y-auto">
							<div className="h-full">
								{isAuthenticated && navTabs && (
									<NavTabs
										tabs={navTabs}
										className="bg-white lg:bg-transparent pt-2"
										renderLink={({ path, className, active, children }) => (
											<Link
												key={path}
												to={path}
												role="tab"
												aria-selected={active}
												className={className}
												data-testid={`nav-tab-${path.split('/').pop()}`}
											>
												{children}
											</Link>
										)}
									/>
								)}
								<div className={cn('bg-white lg:bg-transparent p-4 lg:p-8 h-full', fullBleed && 'p-0 lg:p-0')}>
									{/* Only show title here if there's no back button */}
									{!isCompact && showTitle && <h1 className="mb-4 font-bold text-[1.6rem]">{dashboardTitle}</h1>}
									{!isAuthenticated ? (
										<LoginPrompt pathname={location.pathname} />
									) : (
										<>
											<Outlet />
										</>
									)}
								</div>
							</div>
							{/* Always render Outlet invisibly to ensure dashboard titles get set */}
							{!isAuthenticated && (
								<div className="hidden">
									<Outlet />
								</div>
							)}
						</div>
					</div>
				</div>
			</div>
		</div>
	)
}
