import type { ReactNode } from 'react'
import { ChevronDown, Lock } from 'lucide-react'
import { cn } from '../utils/cn'
import { isNavSectionOpen, type NavItemWithBadge, type NavSectionView } from './model'

/**
 * Link styling for a sidebar entry, including the `data-status` variants the
 * stylesheet keys off. Exported so the host's router link and this renderer
 * cannot drift apart.
 */
export const SIDEBAR_NAV_LINK_CLASS = cn(
	'block relative bg-surface-raised data-[status=active]:bg-surface-raised lg:bg-transparent',
	'p-[calc(var(--gap)*1rem)] lg:px-[calc(var(--gap)*1.5rem)] lg:py-[calc(var(--gap)*0.5rem)] border border-text-high data-[status=active]:border-border-default lg:border-0',
	'rounded lg:rounded-none font-bold data-[status=active]:text-on-fill-accent hover:text-fill-accent transition-colors',
)

/** Arguments handed to the host's link renderer. */
export interface NavLinkRenderArgs {
	item: NavItemWithBadge
	/** Resolved link classes; apply these to the host's router link. */
	className: string
	/**
	 * Whether the item is active. The host must mirror this into a
	 * `data-status` attribute of `'active'` or `'inactive'`, which
	 * {@link SIDEBAR_NAV_LINK_CLASS} styles.
	 */
	active: boolean
	/** Call when the link is activated, so a mobile sidebar can close itself. */
	onNavigate: () => void
	children: ReactNode
}

export interface SidebarNavProps {
	sections: readonly NavSectionView[]
	/**
	 * Renders one navigable entry. The host supplies its router link here;
	 * `ui/` never imports the router.
	 */
	renderLink: (args: NavLinkRenderArgs) => ReactNode
	onNavigate?: () => void
	className?: string
	/**
	 * Renders a leading icon for an entry. When given, it replaces the entry's
	 * emoji (the admin console's line icons, ADR-0022).
	 */
	renderIcon?: (item: NavItemWithBadge) => ReactNode
	/**
	 * Section titles the viewer folded away. A folded section that holds the
	 * current page still renders open (ADR-0041). Omit to make headings plain
	 * text that cannot fold.
	 */
	collapsed?: ReadonlySet<string>
	/** Called when a heading is pressed; the host stores the folded set. */
	onToggleSection?: (title: string) => void
	/** Small links under the sections (e.g. About). */
	footer?: ReactNode
}

/** Highest badge value rendered verbatim before switching to `99+`. */
const BADGE_MAX = 99

function NavItemContent({ item, icon }: { item: NavItemWithBadge; icon?: ReactNode }) {
	return (
		<span className="flex justify-between items-center">
			{icon ? (
				<span className="flex items-center gap-2.5" data-slot="sidebar-nav-label">
					{icon}
					<span>{item.title}</span>
				</span>
			) : (
				<span>{`${item.emoji} ${item.title}`}</span>
			)}
			{item.badgeCount > 0 && (
				<span className="inline-flex justify-center items-center bg-fill-accent ml-2 px-2 rounded-full min-w-[1.25rem] h-[18px] leading-none font-bold text-on-fill-accent text-xs">
					{item.badgeCount > BADGE_MAX ? `${BADGE_MAX}+` : item.badgeCount}
				</span>
			)}
		</span>
	)
}

/**
 * The dashboard sidebar: sections, their entries, badge counts and active
 * state. Router-free — the host injects link rendering so client-side routing
 * and prefetching stay in the host.
 */
export function SidebarNav({
	sections,
	renderLink,
	onNavigate,
	className,
	renderIcon,
	collapsed,
	onToggleSection,
	footer,
}: SidebarNavProps) {
	const foldable = !!collapsed && !!onToggleSection
	return (
		<div className={cn('lg:space-y-2', className)} data-slot="sidebar-nav">
			{sections.map((section) => {
				const open = !foldable || isNavSectionOpen(section, collapsed)
				const holdsActive = section.items.some((entry) => entry.active)
				const listId = `sidebar-nav-${section.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
				return (
					<div key={section.title} data-slot="sidebar-nav-section" data-open={open ? 'true' : 'false'}>
						<h3 className="bg-text-high mb-0 px-4 py-2 font-header text-bg lg:mb-2" data-slot="sidebar-nav-heading">
							{foldable ? (
								<button
									type="button"
									className="flex w-full items-center justify-between gap-2 text-left uppercase"
									aria-expanded={open}
									aria-controls={listId}
									// The section holding the current page cannot fold away.
									aria-disabled={holdsActive || undefined}
									onClick={() => !holdsActive && onToggleSection?.(section.title)}
									data-testid={`sidebar-nav-toggle-${section.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
								>
									<span>{section.title}</span>
									<ChevronDown
										className={cn('size-3.5 shrink-0 transition-transform', !open && '-rotate-90', holdsActive && 'opacity-0')}
										aria-hidden="true"
									/>
								</button>
							) : (
								section.title
							)}
						</h3>
						{open && (
							<nav id={listId} className="space-y-2 p-[calc(var(--gap)*1rem)] text-xl lg:p-0 lg:text-base">
								{section.items.map((item) =>
									item.lockedReason ? (
										<span
											key={item.path}
											className="flex items-center gap-2 p-[calc(var(--gap)*1rem)] lg:px-[calc(var(--gap)*1.5rem)] lg:py-[calc(var(--gap)*0.5rem)] text-text-mid opacity-60 cursor-not-allowed"
											aria-disabled="true"
											title={item.lockedReason}
											data-slot="sidebar-nav-locked"
											data-testid={`sidebar-nav-locked-${item.path}`}
										>
											<Lock className="size-3.5 shrink-0" aria-hidden="true" />
											<span className="flex-1">
												<NavItemContent item={item} icon={renderIcon?.(item)} />
											</span>
											<span className="sr-only">{item.lockedReason}</span>
										</span>
									) : (
										renderLink({
											item,
											active: item.active,
											className: SIDEBAR_NAV_LINK_CLASS,
											onNavigate: () => onNavigate?.(),
											children: <NavItemContent item={item} icon={renderIcon?.(item)} />,
										})
									),
								)}
							</nav>
						)}
					</div>
				)
			})}
			{footer && (
				<div className="px-4 pt-2 pb-3 text-xs" data-slot="sidebar-nav-footer">
					{footer}
				</div>
			)}
		</div>
	)
}

export interface NavTabsProps {
	tabs: readonly { path: string; title: string; active: boolean }[]
	/** Renders one tab as the host's router link; apply `className` and `aria-current`. */
	renderLink: (args: { path: string; className: string; active: boolean; children: ReactNode }) => ReactNode
	className?: string
}

/** Tabs for a merged page, e.g. Payments: Make payments | Receive payments (ADR-0041). */
export function NavTabs({ tabs, renderLink, className }: NavTabsProps) {
	return (
		<div role="tablist" className={cn('flex gap-1 border-b border-border-default px-4 lg:px-8', className)} data-slot="nav-tabs">
			{tabs.map((tab) =>
				renderLink({
					path: tab.path,
					active: tab.active,
					className: cn(
						'-mb-px border-b-2 px-3 py-2.5 text-sm font-medium transition-colors',
						tab.active ? 'border-fill-accent text-text-high' : 'border-transparent text-text-mid hover:text-text-high',
					),
					children: tab.title,
				}),
			)}
		</div>
	)
}
