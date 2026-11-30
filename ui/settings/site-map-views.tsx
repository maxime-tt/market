import { ExternalLink, Minus, Plus } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../primitives/button'
import { cn } from '../utils/cn'

/**
 * The site map on Pages (ADR-0061 §8), as presentation only: Home at the top,
 * the pages one click away below it, and so on, with the links between them
 * drawn as lines. The host composes the levels and the links from the site
 * itself (the menu, the footer, and the links inside each page) and owns every
 * write; this file draws what it is given.
 *
 * Lines are measured from the rendered cards, so the map reflows with the
 * screen: on a phone the levels wrap and the lines follow.
 */

export type SiteMapEdgeKindView = 'menu' | 'footer' | 'content' | 'builtIn'

export interface SiteMapNodeView {
	key: string
	kind: 'built-in' | 'custom' | 'group'
	name: string
	path: string | null
	status: 'live' | 'hidden' | 'draft'
	canEdit: boolean
	/**
	 * Its top-menu button: `on` offers Remove from menu, `off` offers Add to
	 * menu (a custom page not shown yet is shown first); null offers neither
	 * (Home, reached by the logo, and addresses that are not pages).
	 */
	menu: 'on' | 'off' | null
}

export interface SiteMapPanelView {
	key: string
	name: string
	path: string | null
	kind: SiteMapNodeView['kind']
	status: SiteMapNodeView['status']
	from: { name: string; kind: SiteMapEdgeKindView }[]
	to: { name: string; kind: SiteMapEdgeKindView }[]
	menu: SiteMapNodeView['menu']
	canEdit: boolean
	editNote: string | null
	settings: { label: string; href: string } | null
	note: string | null
}

export interface SiteMapViewProps {
	levels: readonly (readonly SiteMapNodeView[])[]
	/** The lines to draw: one per pair of cards, downward only. */
	edges: readonly { from: string; to: string; kind: SiteMapEdgeKindView }[]
	unlinked: readonly SiteMapNodeView[]
	selected: SiteMapPanelView | null
	pendingKey: string | null
	onSelect: (key: string | null) => void
	onEdit: (key: string) => void
	onMenuChange: (key: string, inMenu: boolean) => void
}

const STATUS_DOT = { live: 'bg-success', hidden: 'bg-border-strong', draft: 'bg-warning' } as const
const STATUS_TEXT = { live: 'Live', hidden: 'Not shown', draft: 'Draft' } as const
const EDGE_CLASS: Record<SiteMapEdgeKindView, string> = {
	menu: 'stroke-primary',
	footer: 'stroke-warning',
	content: 'stroke-info',
	builtIn: 'stroke-border-strong',
}
const EDGE_DASH: Record<SiteMapEdgeKindView, string | undefined> = { menu: undefined, footer: '2 5', content: '6 5', builtIn: undefined }
const KIND_TEXT: Record<SiteMapEdgeKindView, string> = {
	menu: 'top menu',
	footer: 'footer',
	content: 'inside the page',
	builtIn: 'built in',
}
const LEVEL_LABEL = ['Logo', 'One click away', 'Two clicks away', 'Three clicks away']

interface Line {
	key: string
	d: string
	kind: SiteMapEdgeKindView
}

/** Map or List: the two views of the same pages. */
export function PagesViewToggle({ view, onChange }: { view: 'map' | 'list'; onChange: (view: 'map' | 'list') => void }) {
	return (
		<div className="inline-flex rounded-lg border border-border-default p-0.5" role="group" aria-label="View">
			{(['map', 'list'] as const).map((mode) => (
				<button
					key={mode}
					type="button"
					aria-pressed={view === mode}
					onClick={() => onChange(mode)}
					className={cn('rounded-md px-3 py-1 text-sm', view === mode ? 'bg-primary font-medium text-primary-foreground' : 'text-text-mid')}
					data-testid={`pages-view-${mode}`}
				>
					{mode === 'map' ? 'Map' : 'List'}
				</button>
			))}
		</div>
	)
}

export function SiteMapLegend() {
	return (
		<div className="flex flex-wrap items-center gap-4 text-text-mid text-xs" data-testid="site-map-legend">
			<LegendItem kind="menu" label="Top menu" />
			<LegendItem kind="content" label="Link inside a page" />
			<LegendItem kind="footer" label="Footer" />
			<LegendItem kind="builtIn" label="Built in" />
		</div>
	)
}

function LegendItem({ kind, label }: { kind: SiteMapEdgeKindView; label: string }) {
	return (
		<span className="inline-flex items-center gap-1.5">
			<svg width="26" height="6" aria-hidden="true">
				<line x1="0" y1="3" x2="26" y2="3" className={EDGE_CLASS[kind]} strokeWidth="2" strokeDasharray={EDGE_DASH[kind]} />
			</svg>
			{label}
		</span>
	)
}

export function SiteMapView({ levels, edges, unlinked, selected, pendingKey, onSelect, onEdit, onMenuChange }: SiteMapViewProps) {
	const canvas = useRef<HTMLDivElement>(null)
	const [lines, setLines] = useState<Line[]>([])
	const [size, setSize] = useState({ width: 0, height: 0 })

	const measure = useCallback(() => {
		const root = canvas.current
		if (!root) return
		const box = root.getBoundingClientRect()
		const rect = (key: string) => {
			const element = root.querySelector<HTMLElement>(`[data-node-key="${CSS.escape(key)}"]`)
			return element?.getBoundingClientRect() ?? null
		}
		const next: Line[] = []
		for (const edge of edges) {
			const a = rect(edge.from)
			const b = rect(edge.to)
			if (!a || !b) continue
			const sameRow = Math.abs(a.top - b.top) < 4
			if (sameRow) {
				// A footer link to a page beside Home: a short line across.
				const leftToRight = a.left < b.left
				const x1 = (leftToRight ? a.right : a.left) - box.left
				const x2 = (leftToRight ? b.left : b.right) - box.left
				const y = a.top + a.height / 2 - box.top
				next.push({ key: `${edge.from}>${edge.to}`, d: `M${x1} ${y} L${x2} ${y}`, kind: edge.kind })
				continue
			}
			const x1 = a.left + a.width / 2 - box.left
			const y1 = a.bottom - box.top
			const x2 = b.left + b.width / 2 - box.left
			const y2 = b.top - box.top
			const mid = (y1 + y2) / 2
			next.push({ key: `${edge.from}>${edge.to}`, d: `M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2 - 2}`, kind: edge.kind })
		}
		setLines(next)
		setSize({ width: root.offsetWidth, height: root.offsetHeight })
	}, [edges])

	// The map is centred on Home; when it is wider than the screen, start
	// scrolled to the middle so Home is in view, not off to one side.
	const scroller = useRef<HTMLDivElement>(null)
	const centred = useRef(false)
	useLayoutEffect(() => {
		const element = scroller.current
		if (!element || centred.current || levels.length === 0) return
		centred.current = true
		element.scrollLeft = Math.max(0, (element.scrollWidth - element.clientWidth) / 2)
	}, [levels])

	useLayoutEffect(() => {
		measure()
		const root = canvas.current
		if (!root || typeof ResizeObserver === 'undefined') return
		const observer = new ResizeObserver(() => measure())
		observer.observe(root)
		return () => observer.disconnect()
	}, [measure, levels])

	return (
		<div className="space-y-3">
			<div ref={scroller} className="min-w-0 overflow-x-auto rounded-lg border border-border-default bg-muted" data-testid="site-map">
				{/* Each level is one row that never wraps, so a line never
					    runs through a card; a wide site scrolls sideways. */}
				<div ref={canvas} className="relative w-max min-w-full p-4 md:p-6">
					<svg className="pointer-events-none absolute inset-0" width={size.width} height={size.height} aria-hidden="true">
						{lines.map((line) => (
							<path
								key={line.key}
								d={line.d}
								fill="none"
								strokeWidth={line.kind === 'menu' ? 2 : 1.6}
								strokeDasharray={EDGE_DASH[line.kind]}
								className={EDGE_CLASS[line.kind]}
								data-edge-kind={line.kind}
							/>
						))}
					</svg>
					<div className="relative space-y-10">
						{levels.map((level, depth) => (
							<div key={depth} className="space-y-2">
								<p className="font-semibold text-[11px] text-text-mid uppercase tracking-wider">
									{LEVEL_LABEL[depth] ?? `${depth} clicks away`}
								</p>
								<div className="flex justify-center gap-4 md:gap-6">
									{level.map((node) => (
										<MapCard
											key={node.key}
											node={node}
											selected={selected?.key === node.key}
											pending={pendingKey === node.key}
											onSelect={onSelect}
											onEdit={onEdit}
											onMenuChange={onMenuChange}
										/>
									))}
								</div>
							</div>
						))}
					</div>
				</div>
			</div>

			<SiteMapPanel
				selected={selected}
				pending={selected !== null && pendingKey === selected.key}
				onEdit={onEdit}
				onMenuChange={onMenuChange}
			/>

			{unlinked.length > 0 && (
				<div className="min-w-0 space-y-2 rounded-lg border border-warning-border bg-warning-muted p-3" data-testid="site-map-unlinked">
					<p className="font-semibold text-warning-muted-foreground text-xs uppercase tracking-wider">Not linked from anywhere</p>
					<div className="flex flex-wrap gap-2">
						{unlinked.map((node) => (
							<div
								key={node.key}
								className={cn(
									'flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border bg-card py-1.5 pr-1.5 pl-3 text-sm',
									selected?.key === node.key ? 'border-primary' : 'border-border-default',
								)}
								data-testid="site-map-unlinked-page"
								data-node-key={node.key}
							>
								<button type="button" className="flex min-w-0 items-center gap-2 text-left" onClick={() => onSelect(node.key)}>
									<span className={cn('size-2 rounded-full', STATUS_DOT[node.status])} aria-hidden="true" />
									<span className="font-medium">{node.name}</span>
									<code className="text-text-mid text-xs">{node.path ?? STATUS_TEXT[node.status]}</code>
								</button>
								{node.menu && <MenuButton node={node} pending={pendingKey === node.key} onMenuChange={onMenuChange} />}
								{node.canEdit && (
									<Button variant="outline" size="sm" onClick={() => onEdit(node.key)} data-testid="site-map-edit">
										Edit
									</Button>
								)}
							</div>
						))}
					</div>
					<p className="text-text-mid text-xs">
						Visitors cannot click their way to these. Add one to the top menu, or link to it from a page.
					</p>
				</div>
			)}
		</div>
	)
}

function MapCard({
	node,
	selected,
	pending,
	onSelect,
	onEdit,
	onMenuChange,
}: {
	node: SiteMapNodeView
	selected: boolean
	pending: boolean
	onSelect: (key: string | null) => void
	onEdit: (key: string) => void
	onMenuChange: (key: string, inMenu: boolean) => void
}) {
	if (node.kind === 'group') {
		return (
			<button
				type="button"
				onClick={() => onSelect(node.key)}
				className={cn(
					'w-44 shrink-0 rounded-xl border border-dashed bg-card px-3 py-2.5 text-left text-sm',
					selected ? 'border-primary' : 'border-border-default',
				)}
				data-node-key={node.key}
				data-testid="site-map-group"
			>
				<span className="block text-text-mid">{node.name}</span>
				<code className="text-text-mid text-xs">{node.path}</code>
			</button>
		)
	}
	return (
		<div
			className={cn(
				'w-44 shrink-0 rounded-xl border bg-card px-3 pt-2.5 pb-2 shadow-sm transition-shadow',
				selected ? 'border-primary ring-2 ring-primary/25' : 'border-border-default',
				pending && 'opacity-60',
			)}
			data-node-key={node.key}
			data-testid="site-map-node"
		>
			<button type="button" className="block w-full text-left" onClick={() => onSelect(node.key)} aria-label={`${node.name}: details`}>
				<span className="flex items-center justify-between gap-2">
					<span className="truncate font-semibold">{node.name}</span>
					<span className={cn('size-2 shrink-0 rounded-full', STATUS_DOT[node.status])} aria-label={STATUS_TEXT[node.status]} />
				</span>
				<code className="block truncate text-text-mid text-xs">{node.path ?? '—'}</code>
			</button>
			<div className="mt-2 flex items-center justify-between">
				<span
					className={cn(
						'rounded px-1.5 py-0.5 font-semibold text-[10px]',
						node.kind === 'built-in' ? 'bg-surface-sunken text-text-mid' : 'bg-primary/15 text-primary',
					)}
				>
					{node.kind === 'built-in' ? 'Built in' : 'Custom'}
				</span>
				{node.canEdit && (
					<Button variant="outline" size="sm" className="h-7 px-2.5" onClick={() => onEdit(node.key)} data-testid="site-map-edit">
						Edit
					</Button>
				)}
			</div>
			{node.menu && (
				<div className="mt-1.5 border-border-default border-t pt-1.5">
					<MenuButton node={node} pending={pending} onMenuChange={onMenuChange} compact />
				</div>
			)}
		</div>
	)
}

/** Add to menu / Remove from menu, the same everywhere a page appears on the map. */
function MenuButton({
	node,
	pending,
	onMenuChange,
	compact,
}: {
	node: Pick<SiteMapNodeView, 'key' | 'name' | 'menu'>
	pending: boolean
	onMenuChange: (key: string, inMenu: boolean) => void
	compact?: boolean
}) {
	const inMenu = node.menu === 'on'
	return (
		<Button
			variant="ghost"
			size="sm"
			className={cn(compact && 'h-7 w-full justify-start gap-1 px-1 text-xs', inMenu && 'text-text-mid')}
			disabled={pending}
			onClick={() => onMenuChange(node.key, !inMenu)}
			aria-label={`${inMenu ? 'Remove' : 'Add'} ${node.name} ${inMenu ? 'from' : 'to'} the top menu`}
			data-testid={inMenu ? 'site-map-remove-from-menu' : 'site-map-add-to-menu'}
		>
			{inMenu ? <Minus className="size-3.5" aria-hidden="true" /> : <Plus className="size-3.5" aria-hidden="true" />}
			{inMenu ? 'Remove from menu' : 'Add to menu'}
		</Button>
	)
}

function SiteMapPanel({
	selected,
	pending,
	onEdit,
	onMenuChange,
}: {
	selected: SiteMapPanelView | null
	pending: boolean
	onEdit: (key: string) => void
	onMenuChange: (key: string, inMenu: boolean) => void
}) {
	if (!selected) {
		return (
			<aside className="h-fit rounded-lg border border-border-default bg-card p-4 text-sm text-text-mid" data-testid="site-map-panel">
				Pick a page to see what links to it and where it links.
			</aside>
		)
	}
	return (
		<aside className="h-fit space-y-3 rounded-lg border border-border-default bg-card p-4 text-sm" data-testid="site-map-panel">
			<div>
				<h3 className="font-semibold text-base">{selected.name}</h3>
				<p className="text-text-mid text-xs">
					<code>{selected.path ?? '—'}</code> · {STATUS_TEXT[selected.status]}
				</p>
				{selected.note && <p className="mt-1 text-text-mid text-xs">{selected.note}</p>}
			</div>
			<LinkList title="Linked from" links={selected.from} empty="Nothing links here yet" />
			<LinkList title="Links to" links={selected.to} empty="No links to other pages" />
			{selected.menu && (
				<div className="flex flex-wrap items-center gap-2 text-xs">
					<span className="font-semibold text-text-mid uppercase tracking-wider">Top menu</span>
					<span className={selected.menu === 'on' ? 'text-primary' : 'text-text-mid'}>
						{selected.menu === 'on' ? 'In the menu' : 'Not in the menu'}
					</span>
					<MenuButton node={selected} pending={pending} onMenuChange={onMenuChange} />
				</div>
			)}
			<div className="flex flex-wrap gap-2">
				{selected.canEdit && (
					<Button size="sm" onClick={() => onEdit(selected.key)} data-testid="site-map-panel-edit">
						Edit
					</Button>
				)}
				{selected.settings && (
					<Button variant="outline" size="sm" asChild>
						<a href={selected.settings.href}>{selected.settings.label}</a>
					</Button>
				)}
				{selected.status === 'live' && selected.path && selected.kind !== 'group' && (
					<Button variant="ghost" size="sm" asChild>
						<a href={selected.path} target="_blank" rel="noreferrer">
							View
							<ExternalLink className="size-3.5" aria-hidden="true" />
						</a>
					</Button>
				)}
			</div>
			{selected.editNote && <p className="text-text-mid text-xs">{selected.editNote}.</p>}
		</aside>
	)
}

function LinkList({ title, links, empty }: { title: string; links: SiteMapPanelView['from']; empty: string }) {
	return (
		<div>
			<p className="font-semibold text-text-mid text-xs uppercase tracking-wider">{title}</p>
			{links.length === 0 ? (
				<p className="text-text-mid text-xs">{empty}</p>
			) : (
				<ul className="mt-1 space-y-0.5">
					{links.map((link, index) => (
						<li key={`${link.name}-${link.kind}-${index}`}>
							{link.name} <span className="text-text-mid text-xs">· {KIND_TEXT[link.kind]}</span>
						</li>
					))}
				</ul>
			)}
		</div>
	)
}
