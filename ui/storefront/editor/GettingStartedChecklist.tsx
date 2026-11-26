import { Button } from '@ui/primitives/button'
import { Popover, PopoverContent, PopoverTrigger } from '@ui/primitives/popover'
import { cn } from '@ui/utils/cn'
import { Check } from 'lucide-react'
import type { GettingStartedStep, GettingStartedStepId } from './gettingStarted'

/** A small ring that fills as steps are done. */
export function ProgressRing({ done, total, size = 20 }: { done: number; total: number; size?: number }) {
	const stroke = 3
	const r = (size - stroke) / 2
	const c = 2 * Math.PI * r
	const filled = total === 0 ? 0 : (done / total) * c
	return (
		<svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="-rotate-90 shrink-0">
			<circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-current opacity-20" />
			<circle
				cx={size / 2}
				cy={size / 2}
				r={r}
				fill="none"
				strokeWidth={stroke}
				strokeLinecap="round"
				strokeDasharray={`${filled} ${c}`}
				className="stroke-primary transition-[stroke-dasharray] duration-500"
			/>
		</svg>
	)
}

/**
 * The getting-started pill in the editor toolbar (ADR-0057). It sits beside
 * the setup wizard, never instead of it: the wizard picks a template, this
 * shows what is left before the page is ready, and each step can be jumped to.
 */
export function GettingStartedChecklist({
	steps,
	open,
	onOpenChange,
	onDoIt,
	onHide,
}: {
	steps: GettingStartedStep[]
	open?: boolean
	onOpenChange?: (open: boolean) => void
	onDoIt: (id: GettingStartedStepId) => void
	onHide: () => void
}) {
	const done = steps.filter((step) => step.done).length
	const allDone = done === steps.length
	return (
		<Popover open={open} onOpenChange={onOpenChange}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className={cn(
						'inline-flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-medium transition-colors',
						allDone ? 'border-primary/40 bg-primary/10 text-foreground' : 'border-border bg-background text-foreground hover:bg-muted',
					)}
					data-testid="storefront-checklist-pill"
					aria-label={`Getting started: ${done} of ${steps.length} done`}
				>
					<ProgressRing done={done} total={steps.length} />
					<span>{allDone ? 'Ready to sell' : 'Getting started'}</span>
					<span className="tabular-nums text-muted-foreground">
						{done}/{steps.length}
					</span>
				</button>
			</PopoverTrigger>
			<PopoverContent align="start" className="w-80 p-0" data-testid="storefront-checklist">
				<div className="border-b px-4 py-3">
					<p className="text-sm font-semibold text-foreground">{allDone ? 'Your page is ready' : 'Get your page ready'}</p>
					<p className="text-xs text-muted-foreground">
						{allDone ? 'Every step is done. Nice work.' : 'These tick themselves off as you go.'}
					</p>
				</div>
				<ol className="flex flex-col py-1">
					{steps.map((step) => (
						<li
							key={step.id}
							className="flex items-start gap-3 px-4 py-2"
							data-testid={`storefront-checklist-step-${step.id}`}
							data-done={step.done}
						>
							<span
								className={cn(
									'mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border',
									step.done ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40',
								)}
							>
								{step.done && <Check className="size-3" aria-hidden="true" />}
							</span>
							<span className="flex min-w-0 flex-1 flex-col">
								<span className={cn('text-sm font-medium', step.done ? 'text-muted-foreground line-through' : 'text-foreground')}>
									{step.title}
								</span>
								{!step.done && <span className="text-xs text-muted-foreground">{step.hint}</span>}
							</span>
							{!step.done && (
								<Button
									size="sm"
									variant="outline"
									className="h-7 shrink-0 px-2 text-xs"
									onClick={() => onDoIt(step.id)}
									data-testid={`storefront-checklist-do-${step.id}`}
								>
									Do it
								</Button>
							)}
						</li>
					))}
				</ol>
				<div className="flex justify-end border-t px-2 py-1.5">
					<Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onHide} data-testid="storefront-checklist-hide">
						Hide this list
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	)
}
