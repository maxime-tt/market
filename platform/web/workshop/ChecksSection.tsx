import { Badge } from '@ui/primitives/badge'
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
	checksSummary,
	formatDuration,
	KIND_META,
	kindCountText,
	liveAnnouncement,
	stateLabel,
	type CheckGroup,
	type CheckRow,
	type CheckSource,
	type ResultStatus,
	type RowState,
} from '@platform/web/workshop/securityChecks'

const OPEN_KEY = 'plebeian_security_checks_open'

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

function Row({ row, onShow }: { row: CheckRow; onShow: (id: string, source: CheckSource) => void }) {
	const { check, state, source } = row
	const KindIcon = KIND_ICON[check.kind]
	const meta = KIND_META[check.kind]
	const canShow = state.kind === 'result'
	return (
		<li className="grid grid-cols-1 gap-x-4 gap-y-1.5 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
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
		return localStorage.getItem(OPEN_KEY) !== '0'
	} catch {
		return true
	}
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
	const toggle = (next: boolean) => {
		setOpen(next)
		try {
			localStorage.setItem(OPEN_KEY, next ? '1' : '0')
		} catch {
			// private mode: just don't remember
		}
	}
	return (
		<Card className="gap-4" role="region" aria-labelledby="security-checks-title">
			<Collapsible open={open} onOpenChange={toggle}>
				<CardHeader className="gap-3">
					<CollapsibleTrigger className="flex w-full items-center justify-between gap-3 text-left">
						<CardTitle id="security-checks-title">What we check</CardTitle>
						<ChevronDown className={cn('size-4 shrink-0 text-text-mid transition-transform', open && 'rotate-180')} aria-hidden />
					</CollapsibleTrigger>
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
				<CollapsibleContent>
					<CardContent className="space-y-5 pt-5">
						{groups.map((g) => (
							<section key={`${g.source}-${g.title}`} aria-label={g.title}>
								<h3 className="flex items-center gap-2 border-b pb-1.5 text-xs font-semibold uppercase tracking-wide text-text-mid">
									{g.source === 'outside' && <Globe className="size-3.5" aria-hidden />}
									{g.title}
									<span className="font-normal normal-case tracking-normal">
										{g.source === 'outside' ? '· how a visitor sees your shop' : `· ${g.rows.length}`}
									</span>
								</h3>
								<ul className="divide-y">
									{g.rows.map((row) => (
										<Row key={row.check.id} row={row} onShow={onShow} />
									))}
								</ul>
							</section>
						))}
					</CardContent>
				</CollapsibleContent>
			</Collapsible>
		</Card>
	)
}
