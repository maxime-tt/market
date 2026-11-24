/**
 * platform/web/layout/NavPanelHost.tsx — the one navigation panel (ADR-0049 §3, §4).
 *
 * Every experience's navigation renders this. The seller and admin layouts
 * mount it inline beside the routed content; the compact `MobileMenu` overlay
 * mounts it as its content; the browse experience mounts it behind the bar's
 * toggle. It is the one implementation, so the three surfaces cannot drift into
 * three lists.
 *
 * Data-bound, as `platform/web/` requires: the section model comes from
 * `ui/nav/model.ts` (`navSectionsFor` + `resolveNavView`), the icons from
 * `ui/nav/nav-icons.tsx`, and the router link, the admin read, the notification
 * badges and the fold state are read here and passed into the presentational
 * `SidebarNav`.
 *
 * Two depths, one panel: on a compact viewport it is the overlay, so selecting
 * an entry closes it; on a wide viewport it is inline and stays put.
 */

import { Link, useLocation } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { LogOut } from 'lucide-react'
import { useMemo, useState } from 'react'
import { AppearanceControl } from '@ui/admin-theme/appearance-control'
import { useAdminAppearance } from '@platform/web/admin-theme/useAdminAppearance'
import { useAmIAdmin } from '@platform/web/app-settings/appSettingsQuery'
import { useCollapsedNavSections } from '@platform/web/app/collapsedNavSections'
import { uiActions } from '@platform/web/app/uiStore'
import { authActions } from '@platform/web/auth/authStore'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useIsNavWide } from '@platform/web/layout/navBreakpoint'
import { navItems } from '@platform/web/layout/navItems'
import { appNotificationsBinding, appUnseenCounts } from '@platform/web/notifications'
import { useRouteTable } from '@platform/web/routes-authoring/routeTableQuery'
import { useAmISeller } from '@platform/web/seller/sellerQuery'
import type { Experience } from '@ui/nav/experience'
import {
	isNavItemActive,
	navSectionsFor,
	resolveNavView,
	type NavBadgeCounts,
	type NavItemWithBadge,
	type NavSectionView,
} from '@ui/nav/model'
import { dashboardNavIcon } from '@ui/nav/nav-icons'
import { SIDEBAR_NAV_LINK_CLASS, SidebarNav } from '@ui/nav/sidebar-nav'
import { ConfirmDialog } from '@ui/shared/confirm-dialog'
import { cn } from '@ui/utils/cn'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface NavPanelHostProps {
	/** Which experience's sections to show. */
	experience: Experience
	/** Extra classes for the panel root. */
	className?: string
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function NavPanelHost({ experience, className }: NavPanelHostProps) {
	const location = useLocation()
	const { data: config } = useConfigQuery()
	const { data: routeTable } = useRouteTable()
	const { amIAdmin, isLoading: isAdminLoading } = useAmIAdmin(config?.appPublicKey)
	const { amISeller, isLoading: isSellerLoading } = useAmISeller(config?.appPublicKey)
	const isCompact = !useIsNavWide()
	const { appearance, resolvedMode, setAppearance } = useAdminAppearance()
	const [signOutOpen, setSignOutOpen] = useState(false)

	/**
	 * The panel is drawn only when the viewer can enter this experience
	 * (ADR-0049 item 1, §3.7). A signed-out visitor on a seller path is not the
	 * seller's workspace yet, and the admin console is not a seller's: each
	 * experience waits on its own role read, and browse is never gated. While
	 * the read is in flight the panel is held back rather than flashed:
	 * rendering it first and hiding it on the answer is the flicker the admin
	 * check already avoids.
	 */
	const panelReady = experience === 'browse' || (experience === 'admin' ? !isAdminLoading && amIAdmin : !isSellerLoading && amISeller)

	const ledgerCounts = useStore(appNotificationsBinding.store, (snapshot) => snapshot.ledger.counts)
	const {
		unseenOrders,
		unseenMessages,
		unseenPurchases,
		unseenAuctionBids,
		unseenAuctionComments: unseenAuctionLiveChatComments,
		unseenAuctionEventComments: unseenAuctionThreadComments,
		unseenProductComments: unseenProductThreadComments,
		unseenAuctionLive: unseenScheduledAuctionsNowLive,
		unseenAuctionSettlementBegins,
		unseenBidUpdates,
	} = appUnseenCounts(ledgerCounts)

	// Badge counters the nav model keys off; the model sums each item's declared keys.
	const badgeCounts: NavBadgeCounts = {
		unseenOrders,
		unseenMessages,
		unseenPurchases,
		unseenAuctionBids,
		unseenAuctionLiveChatComments,
		unseenAuctionThreadComments,
		unseenProductThreadComments,
		unseenScheduledAuctionsNowLive,
		unseenAuctionSettlementBegins,
		unseenBidUpdates,
	}

	// Browse's panel is the destination list from the bar (ADR-0049 §3), not a
	// dashboard model: the same entries, in the same order, so the two surfaces
	// cannot disagree. A pinned entry is a document-load anchor, not a router
	// link, and carries its kind so the renderer can choose.
	//
	// The console's panel is its own model: admin filtering, badge resolution and
	// active state all come from it (ADR-0049 §1, §2).
	const navSections = useMemo(() => {
		if (experience === 'browse') {
			const items: NavItemWithBadge[] = navItems(config?.appSettings?.showNostrLink, routeTable?.bindings).map((entry) => ({
				path: entry.kind === 'route' ? entry.to : entry.href,
				title: entry.label,
				emoji: '',
				kind: entry.kind,
				badgeCount: 0,
				active: entry.kind === 'route' && isNavItemActive(location.pathname, entry.to),
			}))
			return [{ title: 'Browse', items }]
		}
		return resolveNavView(navSectionsFor(experience), location.pathname, badgeCounts, {
			isAdmin: amIAdmin,
			isAdminLoading,
		})
		// badgeCounts is rebuilt every render, so depend on its members instead.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [
		experience,
		location.pathname,
		config?.appSettings?.showNostrLink,
		routeTable,
		amIAdmin,
		isAdminLoading,
		unseenOrders,
		unseenMessages,
		unseenPurchases,
		unseenAuctionBids,
		unseenAuctionLiveChatComments,
		unseenAuctionThreadComments,
		unseenProductThreadComments,
		unseenScheduledAuctionsNowLive,
		unseenAuctionSettlementBegins,
		unseenBidUpdates,
	])

	// Folded sections are remembered per browser (ADR-0041).
	const [collapsedSections, toggleSection] = useCollapsedNavSections()

	// Every hook above this line runs on every render. The gate must stay below
	// them: a role read that resolves from "loading" to "yes" re-renders this
	// component, and a hook that only runs once the panel is ready would change
	// the hook count between those renders (React #310).
	if (!panelReady) return null

	// The sign-out row is the console's (ADR-0049 §3). It rides the section
	// titled OTHER: the seller's model has one (About's section), the admin's
	// does not — so an admin gets a trailing "Other" section of its own, with no
	// items and the row as its `actions`. One heading each, never two.
	const signOutRow = (
		<>
			<button
				type="button"
				data-testid="sidebar-sign-out"
				data-slot="sidebar-nav-row"
				data-variant="destructive"
				className={cn(SIDEBAR_NAV_LINK_CLASS, 'w-full text-left text-destructive hover:text-destructive')}
				onClick={() => setSignOutOpen(true)}
			>
				<span className="flex items-center gap-2.5">
					<LogOut aria-hidden="true" />
					<span>Sign out</span>
				</span>
			</button>
			<ConfirmDialog
				open={signOutOpen}
				onOpenChange={setSignOutOpen}
				title="Sign out?"
				description="You will be signed out on this device."
				confirmLabel="Sign out"
				destructive
				onConfirm={() => {
					authActions.logout()
					setSignOutOpen(false)
				}}
			/>
		</>
	)

	const sections: NavSectionView[] =
		experience === 'browse'
			? navSections
			: navSections.some((section) => section.title === 'OTHER')
				? navSections.map((section) => (section.title === 'OTHER' ? { ...section, actions: signOutRow } : section))
				: [...navSections, { title: 'Other', items: [], actions: signOutRow }]

	// One panel at two depths: on a compact viewport it is the overlay, so a
	// selection closes it; on a wide viewport it is inline and stays.
	const closeOnCompact = () => {
		if (isCompact) uiActions.closeMobileMenu()
	}

	return (
		<SidebarNav
			className={className}
			sections={sections}
			onNavigate={closeOnCompact}
			collapsed={collapsedSections}
			onToggleSection={toggleSection}
			actions={
				// The console's compact panel carries the appearance control and the
				// exit to browse (ADR-0049 §3): below `xl` the bar shows neither, so
				// the panel is their one home. At `xl` and above they stay in the bar.
				experience !== 'browse' && isCompact ? (
					<div data-slot="sidebar-nav-actions-extra" className="flex flex-col items-stretch gap-3">
						<AppearanceControl value={appearance} resolvedMode={resolvedMode} onChange={setAppearance} />
						<Link
							to="/"
							data-testid="go-to-browse"
							aria-label="Go to browse experience"
							onClick={closeOnCompact}
							className="inline-flex items-center gap-2 self-start rounded-md border border-border-default px-3 py-1.5 text-sm transition-colors hover:border-border-strong"
						>
							Go to browse
						</Link>
					</div>
				) : undefined
			}
			renderIcon={(item) => {
				const Icon = dashboardNavIcon(item.path)
				return <Icon aria-hidden="true" />
			}}
			renderLink={({ item, className, active, onNavigate, children }) =>
				item.kind === 'pinned' ? (
					// A document load, not a router navigation: the operator's path
					// has no route object (see `navItems.ts`).
					<a
						key={item.path}
						href={item.path}
						className={className}
						onClick={onNavigate}
						data-slot="sidebar-nav-row"
						data-status={active ? 'active' : 'inactive'}
					>
						{children}
					</a>
				) : (
					<Link
						key={item.path}
						to={item.path}
						className={className}
						onClick={onNavigate}
						data-slot="sidebar-nav-row"
						data-status={active ? 'active' : 'inactive'}
					>
						{children}
					</Link>
				)
			}
		/>
	)
}
