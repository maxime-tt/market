import { Popover, PopoverContent, PopoverTrigger } from '@ui/primitives/popover'
import { cn } from '@ui/utils/cn'
import { GripVertical, HelpCircle } from 'lucide-react'
import type { PointerEvent, ReactNode } from 'react'
import { BlockThumbnail } from './BlockThumbnail'
import { storefrontBlockGuide } from './blockGuide'

/**
 * A block in the editor's drawer, as a picture card (ADR-0055): a sketch of
 * what it looks like, its name, one line on what it is for, and a "?" that
 * says more. The whole card is the drag handle, as Puck's own item was.
 */
export function BlockCard({ type, label }: { type: string; label: string }) {
	const guide = storefrontBlockGuide(type)
	return (
		<div
			className="group flex cursor-grab items-center gap-2.5 rounded-lg border border-border bg-background p-2 text-left transition-colors hover:border-primary/60 hover:bg-primary/5 active:cursor-grabbing"
			data-testid={`storefront-block-card-${type}`}
		>
			<BlockThumbnail type={type} className="h-10 w-16 shrink-0 rounded-md bg-muted/60 p-1 text-foreground" />
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="text-sm font-medium leading-snug text-foreground">{label}</span>
				{guide && <span className="line-clamp-2 text-xs leading-snug text-muted-foreground">{guide.summary}</span>}
			</span>
			{guide && (
				<WhatsThis title={label} help={guide.help} testId={`storefront-block-help-${type}`} compact>
					<HelpCircle className="size-4" aria-hidden="true" />
				</WhatsThis>
			)}
			<GripVertical className="size-4 shrink-0 text-muted-foreground/60" aria-hidden="true" />
		</div>
	)
}

/**
 * The "What's this?" popover. Pointer-down is stopped so opening it inside a
 * draggable card never starts a drag.
 */
export function WhatsThis({
	title,
	help,
	testId,
	compact,
	children,
	className,
}: {
	title: string
	help: string
	testId?: string
	compact?: boolean
	children: ReactNode
	className?: string
}) {
	const stop = (event: PointerEvent | React.MouseEvent) => event.stopPropagation()
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type="button"
					aria-label={`What's this? ${title}`}
					title="What's this?"
					data-testid={testId}
					onPointerDown={stop}
					onMouseDown={stop}
					onClick={stop}
					className={cn(
						'inline-flex shrink-0 items-center justify-center gap-1 rounded-full text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-2 focus-visible:outline-ring',
						compact ? 'size-7' : 'h-7 px-2 text-xs font-medium',
						className,
					)}
				>
					{children}
				</button>
			</PopoverTrigger>
			<PopoverContent side="right" align="start" className="w-64 text-sm" data-testid={testId ? `${testId}-text` : undefined}>
				<p className="font-semibold text-foreground">{title}</p>
				<p className="mt-1 leading-relaxed text-muted-foreground">{help}</p>
			</PopoverContent>
		</Popover>
	)
}
