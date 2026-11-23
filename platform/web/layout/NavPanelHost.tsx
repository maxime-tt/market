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
import { useMemo, type ReactNode } from 'react'
import { useAmIAdmin } from '@platform/web/app-settings/appSettingsQuery'
import { useCollapsedNavSections } from '@platform/web/app/collapsedNavSections'
import { uiActions } from '@platform/web/app/uiStore'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useIsNavWide } from '@platform/web/layout/navBreakpoint'
import { appNotificationsBinding, appUnseenCounts } from '@platform/web/notifications'
import type { Experience } from '@ui/nav/experience'
import { DASHBOARD_FOOTER_LINKS, navSectionsFor, resolveNavView, type NavBadgeCounts } from '@ui/nav/model'
import { dashboardNavIcon } from '@ui/nav/nav-icons'
import { SidebarNav } from '@ui/nav/sidebar-nav'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface NavPanelHostProps {
	/** Which experience's sections to show. */
	experience: Experience
	/** Extra classes for the panel root. */
	className?: string
	/** Extra content under the standard footer links. */
	footer?: ReactNode
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function NavPanelHost({ experience, className, footer }: NavPanelHostProps) {
	const location = useLocation()
	const { data: config } = useConfigQuery()
	const { amIAdmin, isLoading: isAdminLoading } = useAmIAdmin(config?.appPublicKey)
	const isCompact = !useIsNavWide()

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

	// Admin filtering, badge resolution and active state all come from the model.
	// A seller who is not an admin keeps the admin rows, locked and explained
	// (`keepUnavailable`); the browse experience shows only what it owns.
	const navSections = useMemo(
		() =>
			resolveNavView(navSectionsFor(experience), location.pathname, badgeCounts, {
				isAdmin: amIAdmin,
				isAdminLoading,
				keepUnavailable: experience !== 'browse' && !amIAdmin,
			}),
		// badgeCounts is rebuilt every render, so depend on its members instead.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[
			experience,
			location.pathname,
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
		],
	)

	// Folded sections are remembered per browser (ADR-0041).
	const [collapsedSections, toggleSection] = useCollapsedNavSections()

	// One panel at two depths: on a compact viewport it is the overlay, so a
	// selection closes it; on a wide viewport it is inline and stays.
	const closeOnCompact = () => {
		if (isCompact) uiActions.closeMobileMenu()
	}

	return (
		<SidebarNav
			className={className}
			sections={navSections}
			onNavigate={closeOnCompact}
			collapsed={collapsedSections}
			onToggleSection={toggleSection}
			footer={
				<>
					{DASHBOARD_FOOTER_LINKS.map((link) => (
						<Link key={link.path} to={link.path} onClick={closeOnCompact} data-testid="sidebar-nav-footer-link">
							{link.title}
						</Link>
					))}
					{footer}
				</>
			}
			renderIcon={(item) => {
				const Icon = dashboardNavIcon(item.path)
				return <Icon aria-hidden="true" />
			}}
			renderLink={({ item, className, active, onNavigate, children }) => (
				<Link key={item.path} to={item.path} className={className} onClick={onNavigate} data-status={active ? 'active' : 'inactive'}>
					{children}
				</Link>
			)}
		/>
	)
}
