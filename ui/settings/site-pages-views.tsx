import { ExternalLink, Plus, Search } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '../primitives/button'
import { Input } from '../primitives/input'
import { Switch } from '../primitives/switch'
import { cn } from '../utils/cn'

/**
 * The one Pages list (ADR-0061), as presentation only: every page on the site
 * — built in and custom — with its address, whether it is live and whether it
 * is in the top menu. The host (`pageAuthoringPage.tsx`) composes the rows and
 * owns every write; this file renders the rows it is given.
 *
 * The row shape is declared here, not imported from `platform/`, so `ui/`
 * stays independent of the host (ADR-0007).
 */

export type SitePageStatusView = 'live' | 'hidden' | 'draft'

export interface SitePageRowView {
	key: string
	kind: 'built-in' | 'custom'
	name: string
	path: string | null
	proposedPath: string | null
	status: SitePageStatusView
	blockedNote: string | null
	byLabel: string | null
	menu: { state: 'on' | 'off' } | { state: 'fixed' } | { state: 'unavailable' }
	menuLabel: string | null
	canEdit: boolean
	canToggleShown: boolean
	showLabel: 'Show' | 'Hide' | 'Use my version' | 'Use my copy'
	editNote: string | null
	settings: { label: string; href: string } | null
	note: string | null
}

export type SitePagesFilterView = 'all' | 'built-in' | 'custom' | 'menu'

const FILTERS: readonly { id: SitePagesFilterView; label: string }[] = [
	{ id: 'all', label: 'All' },
	{ id: 'built-in', label: 'Built in' },
	{ id: 'custom', label: 'Custom' },
	{ id: 'menu', label: 'In menu' },
]

const STATUS_TEXT: Record<SitePageStatusView, string> = { live: 'Live', hidden: 'Not shown', draft: 'Draft' }
const STATUS_DOT: Record<SitePageStatusView, string> = { live: 'bg-success', hidden: 'bg-border-strong', draft: 'bg-warning' }

export interface SitePagesToolbarProps {
	query: string
	onQueryChange: (query: string) => void
	filter: SitePagesFilterView
	onFilterChange: (filter: SitePagesFilterView) => void
	counts: Record<SitePagesFilterView, number>
	onNewPage: () => void
}

/** Search, the new-page button and the four filters. */
export function SitePagesToolbar({ query, onQueryChange, filter, onFilterChange, counts, onNewPage }: SitePagesToolbarProps) {
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center gap-2">
				<div className="relative min-w-0 flex-1">
					<Search className="-translate-y-1/2 absolute top-1/2 left-3 size-4 text-text-mid" aria-hidden="true" />
					<Input
						value={query}
						onChange={(event) => onQueryChange(event.target.value)}
						placeholder="Search pages"
						aria-label="Search pages"
						className="pl-9"
						data-testid="site-pages-search"
					/>
				</div>
				<Button onClick={onNewPage} data-testid="site-pages-new">
					<Plus className="size-4" />
					New page
				</Button>
			</div>
			<div className="flex flex-wrap gap-2" role="tablist" aria-label="Show">
				{FILTERS.map((entry) => (
					<button
						key={entry.id}
						type="button"
						role="tab"
						aria-selected={filter === entry.id}
						onClick={() => onFilterChange(entry.id)}
						data-testid={`site-pages-filter-${entry.id}`}
						className={cn(
							'rounded-full border px-3 py-1 text-sm',
							filter === entry.id
								? 'border-text-high bg-text-high font-semibold text-background'
								: 'border-border-default text-text-mid hover:text-text-high',
						)}
					>
						{entry.label}
						<span className="ml-1.5 opacity-60">{counts[entry.id]}</span>
					</button>
				))}
			</div>
		</div>
	)
}

/** The live top menu, in order, so a switch's effect is visible at once. */
export function SiteMenuPreview({ labels }: { labels: readonly string[] }) {
	return (
		<div
			className="flex flex-wrap items-center gap-2 rounded-lg border border-border-default bg-muted px-3 py-2.5"
			data-testid="site-menu-preview"
		>
			<span className="mr-1 text-text-mid text-xs">Top menu</span>
			{labels.length === 0 ? (
				<span className="text-text-mid text-xs">Empty</span>
			) : (
				labels.map((label, index) => (
					<span key={`${label}-${index}`} className="rounded-md border border-border-default bg-card px-2.5 py-1 text-sm">
						{label}
					</span>
				))
			)}
		</div>
	)
}

export interface SitePagesTableProps {
	rows: readonly SitePageRowView[]
	/** The row whose write is in flight; its controls wait. */
	pendingKey: string | null
	onMenuChange: (row: SitePageRowView, inMenu: boolean) => void
	onMenuLabelSave: (row: SitePageRowView, label: string) => string | null
	onShownChange: (row: SitePageRowView, shown: boolean) => void
	onEdit: (row: SitePageRowView) => void
	/** Shown under the last row: e.g. how many pages the read left out. */
	footer?: string | null
}

/** Every page, one row each. Stacks into cards on a narrow screen. */
export function SitePagesTable({ rows, pendingKey, onMenuChange, onMenuLabelSave, onShownChange, onEdit, footer }: SitePagesTableProps) {
	if (rows.length === 0) {
		return (
			<p className="rounded-lg border border-border-default p-6 text-center text-sm text-text-mid" data-testid="site-pages-none">
				No pages match.
			</p>
		)
	}
	return (
		<div className="overflow-hidden rounded-lg border border-border-default" data-testid="site-pages">
			<div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] gap-4 border-border-default border-b px-4 py-2.5 font-semibold text-text-mid text-xs tracking-wider md:grid">
				<span>PAGE</span>
				<span>ADDRESS</span>
				<span>STATUS</span>
				<span>TOP MENU</span>
				<span className="w-36" />
			</div>
			{rows.map((row) => (
				<SitePageRowItem
					key={row.key}
					row={row}
					pending={pendingKey === row.key}
					onMenuChange={onMenuChange}
					onMenuLabelSave={onMenuLabelSave}
					onShownChange={onShownChange}
					onEdit={onEdit}
				/>
			))}
			{footer && <p className="border-border-default border-t px-4 py-2.5 text-text-mid text-xs">{footer}</p>}
		</div>
	)
}

function SitePageRowItem({
	row,
	pending,
	onMenuChange,
	onMenuLabelSave,
	onShownChange,
	onEdit,
}: {
	row: SitePageRowView
	pending: boolean
	onMenuChange: SitePagesTableProps['onMenuChange']
	onMenuLabelSave: SitePagesTableProps['onMenuLabelSave']
	onShownChange: SitePagesTableProps['onShownChange']
	onEdit: SitePagesTableProps['onEdit']
}) {
	const address = row.path ?? row.proposedPath
	return (
		<div
			className="grid grid-cols-1 gap-2 border-border-default border-b px-4 py-3 last:border-b-0 md:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] md:items-center md:gap-4"
			data-testid="site-page-row"
			data-row-key={row.key}
			data-kind={row.kind}
		>
			<div className="min-w-0">
				<p className="truncate font-semibold">{row.name}</p>
				<div className="mt-1 flex flex-wrap gap-1.5">
					<span
						className={cn(
							'rounded px-1.5 py-0.5 font-semibold text-[11px]',
							row.kind === 'built-in' ? 'bg-surface-sunken text-text-mid' : 'bg-primary/15 text-primary',
						)}
					>
						{row.kind === 'built-in' ? 'Built in' : 'Custom'}
					</span>
					{row.byLabel && (
						<span className="rounded bg-warning-muted px-1.5 py-0.5 font-semibold text-[11px] text-warning-muted-foreground">
							by {row.byLabel}
						</span>
					)}
				</div>
			</div>

			<code className={cn('truncate text-sm', row.path ? 'text-text-high' : 'text-text-mid')}>{address ?? '—'}</code>

			<span className="inline-flex items-center gap-2 text-sm" data-testid="site-page-status">
				<span className={cn('size-2 rounded-full', STATUS_DOT[row.status])} aria-hidden="true" />
				{STATUS_TEXT[row.status]}
				{row.blockedNote && <span className="text-text-mid text-xs">· {row.blockedNote}</span>}
				{row.note && <span className="text-text-mid text-xs">· {row.note}</span>}
			</span>

			<MenuCell row={row} pending={pending} onMenuChange={onMenuChange} onMenuLabelSave={onMenuLabelSave} />

			<div className="flex flex-wrap justify-start gap-2 md:min-w-36 md:justify-end">
				{row.canToggleShown && (
					<Button
						variant="outline"
						size="sm"
						disabled={pending}
						onClick={() => onShownChange(row, row.showLabel !== 'Hide')}
						data-testid="site-page-show"
					>
						{row.showLabel}
					</Button>
				)}
				{row.canEdit && (
					<Button
						variant="outline"
						size="sm"
						disabled={pending}
						onClick={() => onEdit(row)}
						title={row.editNote ?? undefined}
						data-testid="site-page-edit"
					>
						Edit
					</Button>
				)}
				{row.settings && (
					<Button variant="ghost" size="sm" asChild>
						<a href={row.settings.href} data-testid="site-page-settings">
							{row.settings.label}
						</a>
					</Button>
				)}
				{row.status === 'live' && row.path && (
					<Button variant="ghost" size="sm" asChild>
						<a href={row.path} target="_blank" rel="noreferrer" aria-label={`Open ${row.path}`}>
							View
							<ExternalLink className="size-3.5" aria-hidden="true" />
						</a>
					</Button>
				)}
			</div>
		</div>
	)
}

function MenuCell({
	row,
	pending,
	onMenuChange,
	onMenuLabelSave,
}: {
	row: SitePageRowView
	pending: boolean
	onMenuChange: SitePagesTableProps['onMenuChange']
	onMenuLabelSave: SitePagesTableProps['onMenuLabelSave']
}) {
	const saved = row.menuLabel ?? ''
	const [label, setLabel] = useState(saved)
	const [error, setError] = useState<string | null>(null)
	useEffect(() => setLabel(saved), [saved])

	if (row.menu.state === 'fixed') return <span className="text-text-mid text-xs">Logo link</span>
	const on = row.menu.state === 'on'
	const unavailable = row.menu.state === 'unavailable'
	const save = () => {
		if (label.trim() === saved) return
		setError(onMenuLabelSave(row, label))
	}
	return (
		<div className="flex min-w-0 flex-wrap items-center gap-2">
			<Switch
				checked={on}
				disabled={unavailable || pending}
				onCheckedChange={(next) => onMenuChange(row, next)}
				aria-label={`${row.name} in the top menu`}
				data-testid="site-page-menu"
			/>
			<span className="text-sm md:hidden">Top menu</span>
			{on && row.kind === 'custom' && (
				<Input
					value={label}
					maxLength={24}
					disabled={pending}
					onChange={(event) => setLabel(event.target.value)}
					onBlur={save}
					onKeyDown={(event) => {
						if (event.key === 'Enter') save()
					}}
					className="h-8 w-full min-w-0 max-w-32"
					aria-label="Menu label"
					data-testid="site-page-menu-label"
				/>
			)}
			{error && (
				<span role="alert" className="text-error text-xs">
					{error}
				</span>
			)}
		</div>
	)
}
