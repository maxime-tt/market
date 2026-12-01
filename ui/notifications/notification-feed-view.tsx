/**
 * ui/notifications/notification-feed-view.tsx — the notification feed, one view at two depths (ADR-0049 §8,
 * ADR-0054 §5).
 *
 * A pure function of props: filter chips with unread counts, a list of rows (title, supporting line, time,
 * unread marker) and an action strip per row. Links go through `renderLink` so this module never imports a
 * router; buttons call back. Every string is rendered as text — relay-sourced content never becomes markup.
 * External links (seller tracking URLs, already restricted to http(s) by the host) open in a new tab with
 * `noopener noreferrer`.
 */
import type { ReactNode } from 'react'
import { Bell, Gavel, Loader2, MessageSquare, Package, ShoppingBag, Timer, Truck } from 'lucide-react'
import { cn } from '../utils/cn'

export type NotificationFeedDepth = 'panel' | 'screen'

/** One action on a row: an in-app link, an external link, or a button the host executes. */
export interface NotificationFeedActionView {
	readonly id: string
	readonly label: string
	/** The row's main next step: filled; the rest are outlined. */
	readonly primary: boolean
	readonly kind: 'link' | 'external' | 'button'
	/** `link` / `external` only. */
	readonly href?: string
	/** `button` only. */
	readonly onSelect?: () => void
	/** `button` only: the host is running it. */
	readonly pending?: boolean
	readonly disabled?: boolean
}

export interface NotificationFeedRowView {
	readonly id: string
	/** Drives the row icon: orders, shipping, messages, bids, auctions, products. */
	readonly category: string
	readonly title: string
	readonly body?: string
	readonly timeLabel: string
	readonly unread: boolean
	readonly actions: readonly NotificationFeedActionView[]
}

export interface NotificationFeedFilterView {
	readonly id: string
	readonly label: string
	/** Unread items under this chip. Zero renders no count. */
	readonly count: number
}

export interface NotificationFeedViewProps {
	readonly depth: NotificationFeedDepth
	readonly filters: readonly NotificationFeedFilterView[]
	readonly activeFilter: string
	readonly onFilterChange: (id: string) => void
	readonly rows: readonly NotificationFeedRowView[]
	/** The ledger's total (ADR-0049 §8) — shown in the screen header only. */
	readonly totalUnseen?: number
	/** Clear the active filter's read-mark families. Omit to hide the control. */
	readonly onMarkRead?: () => void
	readonly markReadDisabled?: boolean
	/** Render an in-app link. The host supplies its router's link. */
	readonly renderLink: (href: string, children: ReactNode, className: string) => ReactNode
	/** Rows hidden by the panel's limit; the host renders its own "See all" when this is positive. */
	readonly hiddenCount?: number
	readonly className?: string
}

const CATEGORY_ICONS: Record<string, typeof Bell> = {
	orders: ShoppingBag,
	shipping: Truck,
	messages: MessageSquare,
	bids: Gavel,
	auctions: Timer,
	products: Package,
}

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus'

function actionClass(action: NotificationFeedActionView, isPanel: boolean): string {
	return cn(
		'inline-flex shrink-0 items-center gap-1 rounded-md border font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
		isPanel ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs',
		action.primary
			? 'border-fill-ink bg-fill-ink text-on-fill-ink hover:bg-fill-ink-hover'
			: 'border-border-default text-text-high hover:bg-surface-hover',
		FOCUS,
	)
}

function FeedAction({
	action,
	isPanel,
	renderLink,
}: {
	action: NotificationFeedActionView
	isPanel: boolean
	renderLink: NotificationFeedViewProps['renderLink']
}) {
	const className = actionClass(action, isPanel)
	const testId = `notification-action-${action.id}`

	if (action.kind === 'button') {
		return (
			<button
				type="button"
				data-testid={testId}
				className={className}
				disabled={action.disabled || action.pending}
				aria-busy={action.pending || undefined}
				onClick={action.onSelect}
			>
				{action.pending && <Loader2 className="size-3 animate-spin" aria-hidden />}
				{action.label}
			</button>
		)
	}

	if (!action.href) return null

	if (action.kind === 'external') {
		return (
			<a href={action.href} target="_blank" rel="noopener noreferrer" data-testid={testId} className={className}>
				{action.label}
			</a>
		)
	}

	return <span data-testid={testId}>{renderLink(action.href, action.label, className)}</span>
}

/** The feed: chips, rows, actions. Renders an empty state per filter. */
export function NotificationFeedView({
	depth,
	filters,
	activeFilter,
	onFilterChange,
	rows,
	totalUnseen,
	onMarkRead,
	markReadDisabled,
	renderLink,
	hiddenCount = 0,
	className,
}: NotificationFeedViewProps) {
	const isPanel = depth === 'panel'
	const activeLabel = filters.find((filter) => filter.id === activeFilter)?.label ?? 'All'

	return (
		<div data-slot="notification-feed" data-depth={depth} className={cn('flex w-full flex-col', className)}>
			{!isPanel && totalUnseen !== undefined && (
				<div className="flex items-center justify-between border-b border-border-default px-3 py-2 text-xs uppercase tracking-wide text-text-mid">
					<span>Unseen</span>
					<span className="tabular-nums" data-testid="notifications-total">
						{totalUnseen}
					</span>
				</div>
			)}

			<div className={cn('flex gap-2', isPanel ? 'items-center px-1 py-1.5' : 'items-start px-3 py-3')}>
				{/* The panel scrolls its chips sideways; the full page wraps them so none hide behind Mark read. */}
				<div
					role="tablist"
					aria-label="Filter notifications"
					className={cn('flex min-w-0 flex-1 gap-1', isPanel ? 'overflow-x-auto' : 'flex-wrap gap-y-1.5')}
				>
					{filters.map((filter) => {
						const active = filter.id === activeFilter
						return (
							<button
								key={filter.id}
								type="button"
								role="tab"
								aria-selected={active}
								data-testid={`notification-filter-${filter.id}`}
								data-active={active ? 'true' : 'false'}
								onClick={() => onFilterChange(filter.id)}
								className={cn(
									'inline-flex shrink-0 items-center gap-1 rounded-full border transition-colors',
									isPanel ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1 text-xs',
									active
										? 'border-fill-ink bg-fill-ink text-on-fill-ink'
										: 'border-border-default text-text-mid hover:bg-surface-hover hover:text-text-high',
									FOCUS,
								)}
							>
								<span>{filter.label}</span>
								{filter.count > 0 && (
									<span className="tabular-nums" data-testid={`notification-filter-count-${filter.id}`}>
										{filter.count}
									</span>
								)}
							</button>
						)
					})}
				</div>
				{onMarkRead && (
					<button
						type="button"
						data-testid="notifications-mark-read"
						disabled={markReadDisabled}
						onClick={onMarkRead}
						className={cn(
							'shrink-0 rounded-md text-text-mid underline-offset-2 hover:text-text-high hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-40',
							isPanel ? 'text-[11px]' : 'py-1 text-xs',
							FOCUS,
						)}
					>
						Mark read
					</button>
				)}
			</div>

			{rows.length === 0 ? (
				/* The cart drawer's empty state (`EmptyCartScreen`): centred both ways in whatever height the feed
				   is given, heading then muted copy. */
				<div data-testid="notifications-empty" className="flex flex-1 flex-col items-center justify-center p-8 text-center">
					<h2 className="mb-2 text-xl font-semibold text-text-high">
						{activeFilter === 'all' ? 'Nothing new' : `No ${activeLabel.toLowerCase()} notifications`}
					</h2>
					<p className="text-text-mid">New orders, messages, bids and auction activity appear here.</p>
				</div>
			) : (
				<ul className={cn('flex flex-col', !isPanel && 'border-t border-border-default')}>
					{rows.map((row) => {
						const Icon = CATEGORY_ICONS[row.category] ?? Bell
						return (
							<li
								key={row.id}
								data-testid={`notification-item-${row.id}`}
								data-category={row.category}
								data-unread={row.unread ? 'true' : 'false'}
								className={cn(
									// On phones the actions wrap onto their own line under the text, so titles get the full width.
									'flex flex-wrap gap-2.5 sm:flex-nowrap',
									isPanel ? 'rounded-md px-2 py-2' : 'border-b border-border-default px-3 py-3 last:border-b-0',
									row.unread ? 'bg-surface-sunken' : 'opacity-80',
								)}
							>
								<div className="relative mt-0.5 shrink-0 text-text-mid">
									<Icon className={isPanel ? 'size-4' : 'size-5'} aria-hidden />
									{row.unread && <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-fill-accent" aria-label="Unread" />}
								</div>
								<div className="flex min-w-0 flex-1 flex-col gap-1">
									<div className="flex items-baseline gap-2">
										<p
											className={cn(
												'min-w-0 flex-1 text-text-high',
												isPanel ? 'truncate' : 'line-clamp-2 sm:line-clamp-1',
												isPanel ? 'text-xs' : 'text-sm',
												row.unread && 'font-semibold',
											)}
										>
											{row.title}
										</p>
										<span className="shrink-0 text-[11px] tabular-nums text-text-mid">{row.timeLabel}</span>
									</div>
									{row.body && (
										<p className={cn('text-text-mid', isPanel ? 'line-clamp-1 text-[11px]' : 'line-clamp-2 text-xs')}>{row.body}</p>
									)}
								</div>
								{row.actions.length > 0 && (
									/*
									 * Phones: a full-width line under the text, lined up with the title (icon + gap).
									 * Wider screens: beside the text, capped at half the row so it wraps instead of squeezing it.
									 */
									<div
										data-testid={`notification-actions-${row.id}`}
										className={cn(
											'flex basis-full flex-wrap items-center justify-start gap-1.5',
											isPanel ? 'pl-[26px]' : 'pl-[30px]',
											'sm:max-w-[50%] sm:shrink-0 sm:basis-auto sm:justify-end sm:self-center sm:pl-0',
										)}
									>
										{row.actions.map((action) => (
											<FeedAction key={action.id} action={action} isPanel={isPanel} renderLink={renderLink} />
										))}
									</div>
								)}
							</li>
						)
					})}
				</ul>
			)}

			{isPanel && hiddenCount > 0 && (
				<p className="px-2 pt-1 text-center text-[11px] text-text-mid" data-testid="notifications-hidden-count">
					{hiddenCount} more
				</p>
			)}
		</div>
	)
}
