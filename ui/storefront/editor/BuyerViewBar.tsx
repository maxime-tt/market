import { Button } from '@ui/primitives/button'
import { cn } from '@ui/utils/cn'
import { Eye, Monitor, Smartphone, Tablet } from 'lucide-react'

export interface BuyerViewport {
	width: number
	label: string
	icon: 'Monitor' | 'Tablet' | 'Smartphone'
}

const ICONS = { Monitor, Tablet, Smartphone }

/**
 * The bar shown while the author looks at their page as a buyer would
 * (ADR-0057): what this is, the three screen sizes, and the way back.
 */
export function BuyerViewBar({
	viewports,
	currentWidth,
	onViewport,
	onExit,
	noun = 'shop',
}: {
	viewports: BuyerViewport[]
	currentWidth: number | '100%'
	onViewport: (width: number) => void
	onExit: () => void
	noun?: 'shop' | 'page'
}) {
	return (
		<div
			role="status"
			className="flex flex-wrap items-center justify-between gap-2 bg-primary px-3 py-2 text-primary-foreground sm:px-4"
			data-testid="storefront-buyer-bar"
		>
			<p className="flex min-w-0 items-center gap-2 text-sm font-medium">
				<Eye className="size-4 shrink-0" aria-hidden="true" />
				<span>You're seeing your {noun} the way buyers will.</span>
			</p>
			<div className="flex items-center gap-1">
				<div className="flex items-center gap-0.5 rounded-md bg-primary-foreground/15 p-0.5" role="group" aria-label="Screen size">
					{viewports.map((viewport) => {
						const Icon = ICONS[viewport.icon]
						const active = currentWidth === viewport.width
						return (
							<button
								key={viewport.width}
								type="button"
								title={viewport.label}
								aria-label={viewport.label}
								aria-pressed={active}
								onClick={() => onViewport(viewport.width)}
								className={cn(
									'inline-flex size-7 items-center justify-center rounded transition-colors',
									active ? 'bg-primary-foreground text-primary' : 'hover:bg-primary-foreground/20',
								)}
								data-testid={`storefront-buyer-viewport-${viewport.width}`}
							>
								<Icon className="size-4" aria-hidden="true" />
							</button>
						)
					})}
				</div>
				<Button size="sm" variant="secondary" onClick={onExit} data-testid="storefront-buyer-exit">
					Back to editing
				</Button>
			</div>
		</div>
	)
}
