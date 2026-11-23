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
	resolveBackTarget,
	resolveNavTabs,
	showsPageTitle,
	type NavBackTarget,
} from '@ui/nav/model'
import type { Experience } from '@ui/nav/experience'
import { useIsNavWide } from '@platform/web/layout/navBreakpoint'
import { NavPanelHost } from '@platform/web/layout/NavPanelHost'
import { cn } from '@ui/utils/cn'
import { useAutoAnimate } from '@formkit/auto-animate/react'
import { useStore } from '@tanstack/react-store'
import { uiStore, uiActions } from '@platform/web/app/uiStore'
import { authStore } from '@platform/web/auth/authStore'
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import React, { useState } from 'react'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { AppearanceControl } from '@ui/admin-theme/appearance-control'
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

	return (
		<div className="flex justify-center items-center h-full">
			<div className="flex flex-col items-center space-y-4">
				<p className="text-muted-foreground text-lg">Please log in to view</p>
				<Button variant="default" onClick={handleLoginClick}>
					Login
				</Button>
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

	// Simple emoji detection - match common emoji patterns at start
	const emojiRegex =
		/^([\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF]|[\uD83C][\uDF00-\uDFFF]|[\uD83D][\uDC00-\uDE4F]|[\uD83D][\uDE80-\uDEFF])\s*/
	const dashboardTitleWithoutEmoji = dashboardTitle.replace(emojiRegex, '')
	const dashboardEmoji = dashboardTitle.match(
		/^([\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF]|[\uD83C][\uDF00-\uDFFF]|[\uD83D][\uDC00-\uDE4F]|[\uD83D][\uDE80-\uDEFF])/,
	)?.[1]

	// Back control comes from the model's rules, not a per-path table.
	const backTarget = resolveBackTarget(location.pathname)
	const needsBackButton = !!backTarget && !isCompact
	const fullBleed = isFullBleedRoute(DASHBOARD_NAV, location.pathname)
	// The page builders fold the console menu away on desktop so the editor
	// columns and the live preview get the whole width. The menu stays one
	// click away and folds again whenever the route changes.
	const workspace = !isCompact && isEditorWorkspaceRoute(location.pathname)
	const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false)
	React.useEffect(() => {
		setWorkspaceMenuOpen(false)
	}, [location.pathname])
	const showDesktopMenu = !workspace || workspaceMenuOpen
	// The console theme (ADR-0022): this admin's own style, colour and mode.
	const { appearance, resolvedMode, setAppearance } = useAdminAppearance()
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
			{/* Header - compact. The panel is the bar's overlay below `xl`, so the
			    content always shows and this names the page. */}
			<div className="admin-titlebar-mobile lg:hidden top-[var(--app-bar-h,117px)] z-10 sticky">
				<h1 className="arena-dash-title relative flex justify-center items-center gap-2 p-4 font-heading text-center">
					{/* Title */}
					<span className="flex justify-center items-center gap-2 px-8 sm:px-12 md:px-16 w-full min-w-0 text-3xl truncate">
						<>
							{dashboardEmoji && <span className="text-2xl">{dashboardEmoji}</span>}
							<span className="flex-1 min-w-0 text-center truncate">{dashboardTitleWithoutEmoji}</span>
						</>
					</span>

					<AppearanceControl
						value={appearance}
						resolvedMode={resolvedMode}
						onChange={setAppearance}
						compact
						className="top-1/2 right-2 sm:right-3 md:right-4 z-20 absolute -translate-y-1/2"
					/>
				</h1>
			</div>

			<div className="hidden lg:block">
				<h1 className="arena-dash-title relative flex justify-center lg:justify-start items-center gap-2 px-6 py-3 font-heading text-center">
					{/* The builders hide their own page title, so the bar names the page
					    instead of reading the console label over a website editor. */}
					{workspace && dashboardTitleWithoutEmoji ? (
						<span className="flex items-baseline gap-2" data-testid="dashboard-workspace-title">
							<span className="opacity-60">{title}</span>
							<span aria-hidden className="opacity-40">
								/
							</span>
							<span>{dashboardTitleWithoutEmoji}</span>
						</span>
					) : (
						title
					)}
					<AppearanceControl value={appearance} resolvedMode={resolvedMode} onChange={setAppearance} className="ml-auto" />
					{workspace && (
						<button
							type="button"
							onClick={() => setWorkspaceMenuOpen((open) => !open)}
							aria-expanded={workspaceMenuOpen}
							aria-controls="dashboard-menu"
							className="inline-flex items-center gap-2 px-3 py-1.5 border border-white/25 hover:border-white/60 rounded-md text-sm transition-colors arena-dash-toggle"
							data-testid="dashboard-menu-toggle"
						>
							{workspaceMenuOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
							<span>{workspaceMenuOpen ? 'Hide menu' : 'Show menu'}</span>
						</button>
					)}
				</h1>
			</div>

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
					{!isCompact && showDesktopMenu && (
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
							workspace ? 'lg:max-w-none' : ''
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
