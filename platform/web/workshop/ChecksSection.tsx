import { Badge } from '@ui/primitives/badge'
import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardHeader, CardTitle } from '@ui/primitives/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@ui/primitives/collapsible'
import { cn } from '@ui/utils/cn'
import {
	CheckCircle2,
	ChevronDown,
	Circle,
	CircleCheck,
	Clock,
	EyeOff,
	Fingerprint,
	Globe,
	LifeBuoy,
	Loader2,
	MinusCircle,
	Radar,
	Server,
	ShieldCheck,
	SlidersHorizontal,
	TriangleAlert,
	XCircle,
	type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { CheckKind } from '@platform/extensions/security-audit/checks'
import {
	attackUrl,
	checkRowId,
	checksSummary,
	formatDuration,
	KIND_META,
	kindCountText,
	liveAnnouncement,
	stateLabel,
	teaserStrips,
	type CheckGroup,
	type CheckRow,
	type CheckSource,
	type DotTone,
	type ResultStatus,
	type RowState,
	type TeaserStrip,
} from '@platform/web/workshop/securityChecks'

/** A new key (the list used to open by default): everyone starts on the teaser, and expanding is remembered. */
const OPEN_KEY = 'plebeian_security_checks_expanded'

const KIND_ICON: Record<CheckKind, LucideIcon> = {
	exposure: Radar,
	config: SlidersHorizontal,
	integrity: Fingerprint,
	security: ShieldCheck,
	privacy: EyeOff,
	resilience: LifeBuoy,
}

/** Exposure probes stand out; the other kinds stay quiet so status colours keep their meaning. */
function kindClass(kind: CheckKind): string {
	return kind === 'exposure' ? 'border-info-border bg-info-muted text-info-muted-foreground' : 'border-border text-text-mid'
}

const STATUS_STYLE: Record<ResultStatus, { icon: LucideIcon; className: string }> = {
	pass: { icon: CheckCircle2, className: 'text-success' },
	warn: { icon: TriangleAlert, className: 'text-warning' },
	fail: { icon: XCircle, className: 'text-error' },
	skip: { icon: MinusCircle, className: 'text-text-mid' },
}

function StateIcon({ state }: { state: RowState }) {
	if (state.kind === 'none') return <Circle className="size-4 text-text-mid" aria-hidden />
	if (state.kind === 'live') {
		if (state.live === 'done') return <CircleCheck className="size-4 text-success" aria-hidden />
		if (state.live === 'running') return <Loader2 className="size-4 animate-spin text-info motion-reduce:animate-none" aria-hidden />
		return <Clock className="size-4 text-text-mid" aria-hidden />
	}
	const { icon: Icon, className } = STATUS_STYLE[state.status]
	return <Icon className={cn('size-4', className)} aria-hidden />
}

/** "Pass · 100 · 0.4 s" */
function StateText({ state }: { state: RowState }) {
	const label = stateLabel(state)
	const tone =
		state.kind === 'result'
			? STATUS_STYLE[state.status].className
			: state.kind === 'live' && state.live === 'running'
				? 'text-info'
				: 'text-text-mid'
	return (
		<span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm tabular-nums">
			<StateIcon state={state} />
			<span className={cn('font-medium', tone)}>{label}</span>
			{state.kind === 'result' && state.score != null && <span className="text-text-high">{state.score}</span>}
			{state.kind === 'result' && state.duration != null && <span className="text-text-mid">{formatDuration(state.duration)}</span>}
		</span>
	)
}

const MAX_ATTACK = 3

function AttackIds({ ids }: { ids: string[] }) {
	if (!ids.length) return null
	const shown = ids.slice(0, MAX_ATTACK)
	const more = ids.length - shown.length
	return (
		<span className="inline-flex flex-wrap items-center gap-x-1.5 text-xs text-text-mid">
			<span className="sr-only">MITRE ATT&CK techniques:</span>
			<span aria-hidden>ATT&CK</span>
			{shown.map((id) => {
				const url = attackUrl(id)
				return url ? (
					<a key={id} href={url} target="_blank" rel="noopener noreferrer" className="font-mono hover:underline">
						{id}
					</a>
				) : (
					<span key={id} className="font-mono">
						{id}
					</span>
				)
			})}
			{more > 0 && <span title={ids.slice(MAX_ATTACK).join(', ')}>+{more}</span>}
		</span>
	)
}

function Row({ row, onShow, peek = false }: { row: CheckRow; onShow: (id: string, source: CheckSource) => void; peek?: boolean }) {
	const { check, state, source } = row
	const KindIcon = KIND_ICON[check.kind]
	const meta = KIND_META[check.kind]
	const canShow = state.kind === 'result'
	return (
		<li
			id={peek ? undefined : checkRowId(source, check.id)}
			tabIndex={peek ? undefined : -1}
			className="grid scroll-mt-24 grid-cols-1 gap-x-4 gap-y-1.5 rounded-sm py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start"
		>
			<div className="min-w-0 space-y-1">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
					{canShow ? (
						<button
							type="button"
							className="text-left font-medium text-text-high underline-offset-4 hover:underline focus-visible:underline"
							onClick={() => onShow(check.id, source)}
							aria-label={`${check.name}: show details`}
						>
							{check.name}
						</button>
					) : (
						<span className="font-medium text-text-high">{check.name}</span>
					)}
					<Badge variant="outline" className={kindClass(check.kind)} title={meta.hint}>
						<KindIcon aria-hidden />
						{meta.label}
					</Badge>
					<Badge variant="outline" className="border-border text-text-mid">
						{source === 'outside' ? <Globe aria-hidden /> : <Server aria-hidden />}
						{source === 'outside' ? 'From outside' : 'On the server'}
					</Badge>
				</div>
				<p className="text-sm text-text-mid">{check.purpose}</p>
				<AttackIds ids={check.attack} />
			</div>
			<div className="sm:pt-0.5 sm:text-right">
				<StateText state={state} />
				{state.kind === 'result' && state.findings > 0 && (
					<div className="text-xs text-text-mid">
						{state.findings} finding{state.findings === 1 ? '' : 's'}
					</div>
				)}
			</div>
		</li>
	)
}

function readOpen(): boolean {
	try {
		return localStorage.getItem(OPEN_KEY) === '1'
	} catch {
		return false
	}
}

const prefersReducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** A dot: the same icon as the row (shape and colour), small. */
function DotIcon({ tone }: { tone: DotTone }) {
	const state: RowState =
		tone === 'none'
			? { kind: 'none' }
			: tone === 'done' || tone === 'running' || tone === 'waiting'
				? { kind: 'live', live: tone }
				: { kind: 'result', status: tone, score: null, duration: null, findings: 0, skipReason: null }
	return <StateIcon state={state} />
}

/** "Host ● ● ▲": one line per area, a button per check that opens the list at its row. */
function Teaser({ strips, onDot }: { strips: TeaserStrip[]; onDot: (source: CheckSource, id: string) => void }) {
	return (
		<ul className="grid grid-cols-1 gap-x-8 gap-y-1 sm:grid-cols-2" aria-label="Checks by area">
			{strips.map((strip) => (
				<li key={`${strip.source}-${strip.title}`} className="flex min-w-0 items-center gap-3">
					<span className="flex w-32 shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-text-mid">
						{strip.source === 'outside' && <Globe className="size-3.5 shrink-0" aria-hidden />}
						{strip.title}
					</span>
					<span className="flex flex-wrap items-center">
						{strip.dots.map((dot) => (
							<button
								key={dot.id}
								type="button"
								className="rounded-full p-1 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								aria-label={dot.label}
								title={dot.label}
								onClick={() => onDot(dot.source, dot.id)}
							>
								<DotIcon tone={dot.tone} />
							</button>
						))}
					</span>
				</li>
			))}
		</ul>
	)
}

function GroupList({
	groups,
	onShow,
	peek = false,
}: {
	groups: CheckGroup[]
	onShow: (id: string, source: CheckSource) => void
	peek?: boolean
}) {
	return groups.map((g) => (
		<section key={`${g.source}-${g.title}`} aria-label={peek ? undefined : g.title}>
			<h3 className="flex items-center gap-2 border-b pb-1.5 text-xs font-semibold uppercase tracking-wide text-text-mid">
				{g.source === 'outside' && <Globe className="size-3.5" aria-hidden />}
				{g.title}
				<span className="font-normal normal-case tracking-normal">
					{g.source === 'outside' ? '· how a visitor sees your shop' : `· ${g.rows.length}`}
				</span>
			</h3>
			<ul className="divide-y">
				{g.rows.map((row) => (
					<Row key={row.check.id} row={row} onShow={onShow} peek={peek} />
				))}
			</ul>
		</section>
	))
}

/** "Server audit finished: 12 passed, …" once per start or end; nothing per row. */
function useAnnouncement(label: string, running: boolean, statuses: Record<ResultStatus, number> | null): string {
	const was = useRef(running)
	const [message, setMessage] = useState('')
	useEffect(() => {
		const next = liveAnnouncement(label, was.current, running, statuses)
		was.current = running
		if (next) setMessage(next)
	}, [label, running, statuses])
	return message
}

/**
 * Every check the Security Audit runs, grouped by area, with its last status
 * or live progress. Polls are the page's own; this adds no requests.
 */
export function ChecksSection({
	groups,
	fullRunning,
	outsideRunning,
	onShow,
}: {
	groups: CheckGroup[]
	fullRunning: boolean
	outsideRunning: boolean
	onShow: (id: string, source: CheckSource) => void
}) {
	const [open, setOpen] = useState(readOpen)
	const summary = checksSummary(groups)
	const fullMessage = useAnnouncement('Server audit', fullRunning, summary.fullStatuses)
	const outsideMessage = useAnnouncement('Outside check', outsideRunning, summary.outsideStatuses)
	const card = useRef<HTMLDivElement>(null)
	/** A dot asked for this row; it scrolls there once the full list is in the page. */
	const [target, setTarget] = useState<string | null>(null)
	const strips = teaserStrips(groups)
	const toggle = (next: boolean) => {
		setOpen(next)
		try {
			localStorage.setItem(OPEN_KEY, next ? '1' : '0')
		} catch {
			// private mode: just don't remember
		}
		// "Show less" from the bottom of the long list: bring the card's top back into view.
		if (!next)
			requestAnimationFrame(() => card.current?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }))
	}
	const openAt = (source: CheckSource, id: string) => {
		toggle(true)
		setTarget(checkRowId(source, id))
	}
	useEffect(() => {
		if (!open || !target) return
		const el = document.getElementById(target)
		setTarget(null)
		if (!el) return
		el.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
		el.focus({ preventScroll: true })
	}, [open, target])
	return (
		<Card ref={card} className="scroll-mt-24 gap-4" role="region" aria-labelledby="security-checks-title">
			<Collapsible open={open} onOpenChange={toggle}>
				<CardHeader className="gap-3">
					<CardTitle id="security-checks-title">What we check</CardTitle>
					<div className="flex flex-wrap items-center gap-1.5">
						<Badge variant="secondary">{summary.total} checks</Badge>
						{summary.kinds.map(({ kind, count }) => {
							const Icon = KIND_ICON[kind]
							return (
								<Badge key={kind} variant="outline" className={kindClass(kind)} title={KIND_META[kind].hint}>
									<Icon aria-hidden />
									{kindCountText(kind, count)}
								</Badge>
							)
						})}
						{summary.outside > 0 && (
							<Badge variant="outline" className="border-border text-text-mid">
								<Globe aria-hidden />
								{summary.outside} also from outside
							</Badge>
						)}
					</div>
					{summary.live && (
						<div className="flex flex-wrap items-center gap-1.5" aria-label="This run">
							<Badge variant="outline" className="border-border text-text-high">
								<CircleCheck className="text-success" aria-hidden />
								{summary.live.done} done
							</Badge>
							{summary.live.running > 0 && (
								<Badge variant="outline" className="border-border text-text-high">
									<Loader2 className="animate-spin text-info motion-reduce:animate-none" aria-hidden />
									{summary.live.running} checking
								</Badge>
							)}
							<Badge variant="outline" className="border-border text-text-high">
								<Clock className="text-text-mid" aria-hidden />
								{summary.live.waiting} waiting
							</Badge>
						</div>
					)}
					{summary.statuses && (
						<div className="flex flex-wrap items-center gap-1.5" aria-label="Last results">
							{(['pass', 'warn', 'fail', 'skip'] as const)
								.filter((s) => summary.statuses![s] > 0)
								.map((s) => {
									const { icon: Icon, className } = STATUS_STYLE[s]
									return (
										<Badge key={s} variant="outline" className="border-border text-text-high">
											<Icon className={className} aria-hidden />
											{summary.statuses![s]} {s === 'skip' ? 'skipped' : s}
										</Badge>
									)
								})}
						</div>
					)}
					<p className="sr-only" aria-live="polite">
						{fullMessage} {outsideMessage}
					</p>
				</CardHeader>
				{!open && (
					<CardContent className="space-y-4 pt-4">
						<Teaser strips={strips} onDot={openAt} />
						{/* A glimpse of the full list, fading out: not part of the page for keyboards or screen readers. */}
						<div
							aria-hidden
							inert
							className="pointer-events-none max-h-20 overflow-hidden select-none [mask-image:linear-gradient(to_bottom,rgb(0_0_0/0.7),transparent_75%)]"
						>
							<GroupList groups={groups.slice(0, 1)} onShow={onShow} peek />
						</div>
					</CardContent>
				)}
				<CollapsibleContent id="security-checks-list">
					<CardContent className="space-y-5 pt-5">
						<GroupList groups={groups} onShow={onShow} />
					</CardContent>
				</CollapsibleContent>
				<div className={cn('flex justify-center px-6', open ? 'pt-4' : '-mt-8')}>
					<CollapsibleTrigger asChild>
						<Button variant="outline" size="sm" aria-controls="security-checks-list">
							{open ? 'Show less' : `Show all ${summary.total} checks`}
							<ChevronDown className={cn('ml-1.5 size-4 motion-safe:transition-transform', open && 'rotate-180')} aria-hidden />
						</Button>
					</CollapsibleTrigger>
				</div>
			</Collapsible>
		</Card>
	)
}
