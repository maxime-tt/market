import { cn } from '@ui/utils/cn'
import { ChevronDown, Plus } from 'lucide-react'
import { useState } from 'react'
import { BlockThumbnail } from './BlockThumbnail'
import { STOREFRONT_READY_SECTIONS, type ReadySection } from './readySections'

/**
 * The "Ready-made sections" shelf at the top of the block drawer (ADR-0057).
 * Each card shows its blocks as stacked sketches; pressing it adds them all.
 * Single blocks stay below, dragged as before.
 */
export function ReadySectionsPanel({
	sections = STOREFRONT_READY_SECTIONS,
	onAdd,
	defaultOpen = true,
}: {
	sections?: ReadySection[]
	onAdd: (id: string) => void
	defaultOpen?: boolean
}) {
	const [open, setOpen] = useState(defaultOpen)
	return (
		<section className="border-b border-border px-3 pt-3 pb-2" data-testid="storefront-sections">
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className="flex w-full items-center justify-between gap-2 rounded-md py-1 text-left"
				data-testid="storefront-sections-toggle"
			>
				<span className="flex flex-col">
					<span className="text-sm font-semibold text-foreground">Ready-made sections</span>
					<span className="text-xs text-muted-foreground">A few blocks that work well together, in one click.</span>
				</span>
				<ChevronDown
					className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')}
					aria-hidden="true"
				/>
			</button>
			{open && (
				<ul className="mt-2 flex flex-col gap-2">
					{sections.map((section) => (
						<li key={section.id}>
							<button
								type="button"
								onClick={() => onAdd(section.id)}
								className="group flex w-full items-center gap-2.5 rounded-lg border border-dashed border-primary/40 bg-background p-2 text-left transition-colors hover:border-primary hover:bg-primary/5 focus-visible:outline-2 focus-visible:outline-primary"
								data-testid={`storefront-section-${section.id}`}
								aria-label={`Add ${section.title}`}
							>
								<span className="flex h-12 w-16 shrink-0 flex-col justify-center gap-0.5 overflow-hidden rounded-md bg-muted/60 p-1 text-foreground">
									{section.blocks.map((block, i) => (
										<BlockThumbnail key={i} type={block.type} className="min-h-0 w-full flex-1" />
									))}
								</span>
								<span className="flex min-w-0 flex-1 flex-col">
									<span className="text-sm font-medium leading-snug text-foreground">{section.title}</span>
									<span className="line-clamp-2 text-xs leading-snug text-muted-foreground">{section.summary}</span>
								</span>
								<Plus className="size-4 shrink-0 text-primary opacity-70 group-hover:opacity-100" aria-hidden="true" />
							</button>
						</li>
					))}
				</ul>
			)}
		</section>
	)
}
