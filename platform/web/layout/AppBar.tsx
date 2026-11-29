/**
 * platform/web/layout/AppBar.tsx — the frame's one top bar.
 *
 * Mounted once, by the root layout (`platform/web/routes/__root.tsx`), on every
 * route except `/setup`. It replaces the legacy `Header` mount and the two
 * Browse-local `BrowseNav` mounts: there is no opt-out and no per-route variant,
 * because a route either draws the app's chrome or it does not, and the app's
 * chrome is now one bar.
 *
 * This is the host half of the `ui/`-first split (`ui/AGENTS.md`): the
 * presentation lives in `ui/appbar/app-bar-view.tsx` and takes slots; everything
 * data-bound is read here and passed down.
 *
 * - **Identity** is the instance's, not a literal: `useInstanceName()` for the
 *   title (`platform/web/config/instanceName.ts`), `config.picture` for the logo.
 *   Both are read here rather than threaded from the frame, which has no config
 *   and would become a second place for the brand to drift.
 * - **Nav** is the one list in `platform/web/layout/navItems.ts`, called with the
 *   live routing table so the bar and the small-screen menu cannot disagree:
 *   the built-in destinations plus the operator's pinned pages (`Binding.nav`,
 *   ordered by `nav.order`). The list module owns the composition and the shape
 *   gate; this host only renders the entries. A pinned entry is a
 *   document-load anchor, not a router link — the router has no route object
 *   for a path the operator invented.
 * - **Search** is the same `SearchField` the idle hero uses, at `size="nav"`. It
 *   navigates to `/?q=`, the route that validates the term and hands it to the
 *   Browse host, so the bar has one search and every route has it. While typing
 *   it shows a compact results preview (`SearchPreview`), anchored under the
 *   field. It withdraws entirely when a page field is mounted — see
 *   `ui/browse/search-presence.tsx`.
 * - **Experience** configures the bar rather than re-skinning it (ADR-0049 §3):
 *   the route decides which experience the path belongs to and the role gates
 *   the door (`ui/nav/experience.ts`), and `navConfigFor` says whether this
 *   experience carries the product search. Only browse does: the seller and
 *   admin experiences show the brand, the appearance control and the explicit
 *   "Go to browse" exit, because a product search and Products / Auctions /
 *   Community do not apply in a workspace.
 * - **Account** is the one auth-aware menu (`platform/web/layout/AccountMenu.tsx`):
 *   a sign-in action when signed out; profile, wallet, dashboard, cart, the
 *   currency submenu and sign-out when signed in. It belongs to browse only; a
 *   console keeps identity and sign-out in its panel and offers "Go to browse"
 *   in the bar instead.
 * - **Small screens** reach the same navigation through `MobileMenu`, the
 *   compact depth of the one shared panel (`platform/web/layout/NavPanelHost.tsx`),
 *   opened by the bar's own trigger. The trigger rides in the account cluster
 *   because that is the bar's right-hand group, and its action is
 *   `toggleMobileMenu` — the one "the nav panel is open" flag, which drives the
 *   overlay below `xl` and the inline panel at and above it (ADR-0049 §4). The
 *   bar's trigger is the browse experience's existing one, and it stays at every
 *   width so it can toggle the wide inline panel too.
 *
 * Nothing here branches on the path for styling: the bar is written against the
 * widget role tokens, and `.arena-chrome` rebinds those to the arena's dark
 * values, so both chromes are one code path.
 */

import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { Menu, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FC } from 'react'
import { uiActions, uiStore } from '@platform/web/app/uiStore'
import { useInstanceName } from '@platform/web/config/instanceName'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { AccountMenu } from '@platform/web/layout/AccountMenu'
import { MOBILE_MENU_ID, MobileMenu } from '@platform/web/layout/MobileMenu'
import { useIsNavWide } from '@platform/web/layout/navBreakpoint'
import { navItems } from '@platform/web/layout/navItems'
import { SearchPreview } from '@platform/web/layout/SearchPreview'
import { useRouteTable } from '@platform/web/routes-authoring/routeTableQuery'
import { usesArenaChrome } from '@platform/web/layout/appChrome'
import { ssrAppBarKey, type SsrAppBarFit } from '@platform/web/ssr/ssrPayload'
import { useQueryClient } from '@tanstack/react-query'
import { AppBarView } from '@ui/appbar/app-bar-view'
import { usePageSearchFieldCount } from '@ui/browse/search-presence'
import { navConfigFor } from '@ui/nav/config'
import { experienceForPath } from '@ui/nav/experience'
import { isEditorWorkspaceRoute } from '@ui/nav/model'
import { useAdminAppearance } from '@platform/web/admin-theme/useAdminAppearance'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { cn } from '@ui/utils/cn'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface AppBarProps {
	/** Extra classes for the bar root. The frame mounts it with none. */
	className?: string
}

// ---------------------------------------------------------------------------
// Presentation vocabulary
// ---------------------------------------------------------------------------

/** The nav link skin, shared by the built-in destinations and the operator's pins. */
const NAV_LINK_CLASS = 'text-sm font-medium text-text-mid transition-colors hover:text-text-high cursor-pointer'

/** The bar's per-destination handle. One convention, whichever kind of entry it is. */
const navTestId = (label: string) => `widget-app-bar-nav-${label.toLowerCase()}`

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const AppBar: FC<AppBarProps> = ({ className }) => {
	const instanceName = useInstanceName()
	const { data: config } = useConfigQuery()
	const { data: routeTable } = useRouteTable()
	const { mobileMenuOpen } = useStore(uiStore)
	const navigate = useNavigate()
	const location = useLocation()

	/**
	 * Which experience this path renders in (ADR-0049 §2: **the route decides the
	 * experience, the role gates the door**).
	 *
	 * The decision here is the PATH's alone, and that split is the point. Asking
	 * the gated resolution (`resolveExperience`) would make the chrome depend on a
	 * capability: a console path viewed without its role — the onboarding door, a
	 * seller whose flag has not been read yet, a non-seller mid-redirect — would
	 * render the browse bar, so the dashboard would show Products / Auctions /
	 * Community and a product search with no console identity and no appearance
	 * control. The gate is a separate concern and lives in `useRootRedirects`:
	 * a path you may not enter gets you redirected, it does not re-skin the bar
	 * on the way out.
	 *
	 * `navConfigFor` then says whether this experience's bar carries the product
	 * search — browse only; the seller and admin experiences get the brand and
	 * the account cluster, no nav list and no search.
	 */
	const experience = experienceForPath(location.pathname)
	const navConfig = navConfigFor(experience)
	/**
	 * The console experiences (ADR-0049 §3). There is one bar and it carries the
	 * console's identity and controls, so the console does not draw a second
	 * navigation surface under it: the label and page title that used to be the
	 * console's own title bar are rendered here, beside the brand.
	 */
	const isConsole = experience !== 'browse'
	const { dashboardTitle } = useStore(uiStore)
	const consoleTitle = experience === 'admin' ? 'Admin' : 'Dashboard'
	/** Where the console's own crumb points: that experience's home. */
	const consoleHomePath = experience === 'admin' ? '/admin' : '/dashboard'
	const isConsoleHome = location.pathname === consoleHomePath
	const workspace = isConsole && isEditorWorkspaceRoute(location.pathname)
	const { workspaceMenuOpen } = useStore(uiStore)
	/** The page title without its leading emoji, which the console carried as data. */
	const dashboardTitleWithoutEmoji = dashboardTitle.replace(
		/^([\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF]|[\uD83C][\uDF00-\uDFFF]|[\uD83D][\uDC00-\uDE4F]|[\uD83D][\uDE80-\uDEFF])\s*/,
		'',
	)
	// The console theme (ADR-0022): the bar wears it on console paths. The
	// control that sets it lives in App Settings (ADR-0059).
	const { appearance, resolvedMode } = useAdminAppearance()
	/**
	 * Whether the viewport is wide enough for the inline console panel. Below
	 * `xl` the console's panel is the bar's overlay, so its appearance control
	 * and its exit to browse move into that panel; at and above `xl` they stay
	 * here in the bar. One place at a time, never both (ADR-0049 §3).
	 */
	const isNavWide = useIsNavWide()

	/**
	 * How many page-level search fields are mounted. The bar's own field is only
	 * drawn at zero: a page that shows a search of its own (the CMS `Search`
	 * block, the browse idle hero) already has one, and two on a screen is one
	 * too many. See `ui/browse/search-presence.tsx` for the seam.
	 */
	const pageSearchFieldCount = usePageSearchFieldCount()

	/**
	 * The term the URL already holds. The bar's field and the page's `?q=` are
	 * one search: arriving from a category card, a facet pill or a back/forward
	 * step, the field must show the term the results below it were read with,
	 * or the two disagree about what is being browsed.
	 */
	const urlQuery = useMemo(
		() => (location.pathname === '/' ? (new URLSearchParams(location.searchStr).get('q') ?? '') : ''),
		[location.pathname, location.searchStr],
	)

	const [query, setQuery] = useState(urlQuery)

	// A search written by anything else — the host's own navigation, the
	// history — resyncs the field. Typing does not touch the URL until Enter, so
	// this effect never fights the caret.
	useEffect(() => {
		setQuery(urlQuery)
	}, [urlQuery])

	const submitSearch = () => navigate({ to: '/', search: { q: query } })

	const brand = (
		<>
			<Link
				to={isConsole ? '/dashboard' : '/'}
				data-testid="home-link"
				data-slot="wordmark-link"
				aria-label={isConsole ? `${instanceName} — Dashboard` : `${instanceName} — Browse`}
				className="inline-flex min-w-0 max-w-full items-center gap-2 truncate font-display text-[20px] leading-tight tracking-[-0.01em] font-bold text-fill-ink hover:text-fill-ink-hover transition-colors cursor-pointer"
			>
				{/* The instance's own logo, sized to sit inside the bar's `min-h-16`
				    height. The text stays and remains the visible title. */}
				{config?.picture && (
					<img src={config.picture} alt={config.displayName || config.name} className="h-8 w-8 shrink-0 object-contain" />
				)}
				{/* The name ellipsises rather than shearing when an operator's instance
				    name outgrows the brand lane. */}
				<span className="truncate">{instanceName}</span>
			</Link>
			{/*
			 * The console's identity, beside the brand (ADR-0049 §3). One bar
			 * carries it, so the console draws no title bar of its own — and it
			 * rides the brand lane rather than the nav lane, because a `<nav>`
			 * holding a page title would be a navigation landmark with nothing
			 * to navigate. The builders hide their page title, so the label
			 * names the page instead of reading over a website editor.
			 */}
			{isConsole && (
				<span className="flex min-w-0 items-baseline gap-2" data-testid="console-bar-title">
					{/*
					 * The console label is the breadcrumb's first crumb, so it is
					 * clickable: from a builder page it takes you back to the
					 * dashboard home. On the home itself it is plain text, because a
					 * link to where you already are is noise.
					 */}
					{isConsoleHome ? (
						<span className="shrink-0 text-sm font-medium text-text-mid">{consoleTitle}</span>
					) : (
						<Link
							to={`${consoleHomePath}`}
							className="shrink-0 cursor-pointer text-sm font-medium text-text-mid transition-colors hover:text-text-high"
							data-testid="console-bar-crumb"
						>
							{consoleTitle}
						</Link>
					)}
					{workspace && dashboardTitleWithoutEmoji ? (
						<>
							<span aria-hidden className="text-text-mid opacity-40">
								/
							</span>
							<span className="truncate font-heading text-base font-bold text-text-high" data-testid="dashboard-workspace-title">
								{dashboardTitleWithoutEmoji}
							</span>
						</>
					) : null}
				</span>
			)}
		</>
	)

	const entries = navItems(config?.appSettings?.showNostrLink, routeTable?.bindings, config?.appSettings?.menuBuiltIns)

	/**
	 * ADR-0048: on a page the server rendered, its nav-fit estimate, so the
	 * first paint already has the list or the menu button the measurement
	 * will choose. Used only for what it was made for: the Arena wordmark,
	 * the same name, logo and labels. Anything else measures as before.
	 */
	const queryClient = useQueryClient()
	const [serverFit] = useState(() => queryClient.getQueryData<SsrAppBarFit>(ssrAppBarKey))
	const navFitMinWidth =
		serverFit &&
		usesArenaChrome(location.pathname) &&
		serverFit.brand === instanceName &&
		serverFit.hasLogo === Boolean(config?.picture) &&
		serverFit.labels.join('\n') === entries.map((entry) => entry.label).join('\n')
			? serverFit.minWidth
			: undefined

	/*
	 * The main nav list stays on every screen (ADR-0059): a seller or admin who
	 * opens their dashboard keeps Products / Auctions / Community, so the
	 * console never reads as a dead end. Only the product search is browse-only.
	 */
	const navLinks = navConfig.mainNav
		? entries.map((entry) =>
				entry.kind === 'route' ? (
					<Link
						key={entry.to}
						to={entry.to}
						data-testid={navTestId(entry.label)}
						className={NAV_LINK_CLASS}
						activeProps={{ className: 'text-text-high', 'aria-current': 'page' }}
					>
						{entry.label}
					</Link>
				) : (
					/*
					 * A document load, not a router navigation: the operator's path has no
					 * route object, and the page bound to it is rendered from the
					 * server's `#__AR_ROUTE__` payload, which only exists on the document
					 * the server answered for that path.
					 */
					<a key={entry.href} href={entry.href} data-testid={navTestId(entry.label)} className={NAV_LINK_CLASS}>
						{entry.label}
					</a>
				),
			)
		: undefined
	/*
	 * On a console bar the list sits right after the console label, so a thin
	 * divider keeps "Dashboard" (where you are) apart from Products / Auctions /
	 * Community (where you can go).
	 */
	const nav =
		navLinks && isConsole
			? [<span key="console-nav-divider" aria-hidden className="h-5 w-px bg-border-default" data-slot="console-nav-divider" />, ...navLinks]
			: navLinks

	return (
		<>
			<AppBarView
				className={cn(
					className,
					/*
					 * The console experiences put their theme scope on the bar itself
					 * (ADR-0049 §3). The bar is outside `.admin-console` — it is the
					 * frame's, and the console renders below it — so without this the
					 * bar keeps the public tokens: the public font, the public
					 * background, and an appearance control whose every rule is written
					 * `.admin-console .admin-chip`. `.admin-portal` is the class the
					 * theme already uses for a console surface that is not the console
					 * subtree: the same tokens and no layout.
					 */
					isConsole && 'admin-portal',
				)}
				rootData={
					isConsole
						? {
								'data-admin-style': appearance.style,
								'data-admin-color': appearance.color,
								'data-admin-mode': resolvedMode,
							}
						: undefined
				}
				brand={brand}
				navItems={nav}
				navFitMinWidth={navFitMinWidth}
				searchSlot={
					/*
					 * Only when no page field is mounted. The bar's own field opts out
					 * of the presence registry (`announce={false}` inside `SearchPreview`),
					 * so it can never hide itself the moment it draws. And only in the
					 * browse experience: a product search has no meaning in a workspace.
					 */
					navConfig.search && pageSearchFieldCount === 0 ? <SearchPreview query={query} onChange={setQuery} onGo={submitSearch} /> : null
				}
				accountSlot={
					<div className="flex items-center gap-2">
						{/*
						 * The console's controls ride in the one bar (ADR-0049 §3),
						 * so the console draws no title bar of its own. The fold
						 * control exists only where the console has an inline panel
						 * to fold: the page builders. The appearance control moved to
						 * App Settings → Admin Theme Settings (ADR-0059).
						 */}
						{/*
						 * The explicit exit from the workspace (ADR-0049 §3). The console
						 * bar carries no account menu: identity and sign-out live in the
						 * panel, and this pill is the one way back to the browse
						 * experience. It is deliberately its own bordered control so it
						 * cannot be mistaken for a console action.
						 */}
						{isConsole && isNavWide && (
							<Link
								to="/"
								data-testid="go-to-browse"
								aria-label="Go to browse experience"
								className="inline-flex items-center gap-2 rounded-md border border-border-default px-3 py-1.5 text-sm transition-colors hover:border-border-strong"
							>
								Go to browse
							</Link>
						)}
						{workspace && (
							<button
								type="button"
								onClick={() => uiActions.toggleWorkspaceMenu()}
								aria-expanded={workspaceMenuOpen}
								aria-controls="dashboard-menu"
								className="inline-flex items-center gap-2 rounded-md border border-border-default px-3 py-1.5 text-sm transition-colors hover:border-border-strong"
								data-testid="dashboard-menu-toggle"
							>
								{workspaceMenuOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
								<span>{workspaceMenuOpen ? 'Hide menu' : 'Show menu'}</span>
							</button>
						)}
						{/*
						 * The one "the nav panel is open" flag (ADR-0049 §4). Below `xl` the
						 * overlay carries the panel; from `xl` the same flag drives the inline
						 * panel. The trigger is compact-only: `xl:hidden`, and shown again
						 * above `xl` only when the measured nav list does not fit
						 * (`data-nav-fits=false`) — for every experience, browse included.
						 */}
						<button
							type="button"
							data-testid="mobile-menu-button"
							data-slot="app-bar-menu-button"
							aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
							aria-expanded={mobileMenuOpen}
							aria-controls={MOBILE_MENU_ID}
							onClick={() => uiActions.toggleMobileMenu()}
							className={cn(
								'inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border-default bg-surface-raised text-text-high transition-colors hover:bg-fill-ink hover:text-on-fill-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
								'xl:hidden xl:group-data-[nav-fits=false]/appbar:inline-flex',
							)}
						>
							{mobileMenuOpen ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
						</button>
						{/* The one auth-aware menu, on every screen (ADR-0059). */}
						<AccountMenu />
					</div>
				}
			/>
			<MobileMenu experience={experience} />
		</>
	)
}
