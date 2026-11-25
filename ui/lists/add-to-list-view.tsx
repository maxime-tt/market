/**
 * `ui/lists/add-to-list-view.tsx` — the drawer's body (D7: picking a list is a drawer).
 *
 * A radio of the user's own lists plus "New list…", and one primary action. The coordinate arrives
 * as a prop; nothing else about the item is assumed. A list that already holds the coordinate is
 * shown as such and cannot be re-added (membership is a set). A private list the reading signer
 * could not decrypt is unselectable rather than silently adding to unknown contents.
 */
import { Globe, ListPlus, Lock } from 'lucide-react'
import { Badge } from '../primitives/badge'
import { EmptyState } from '../shared/empty-state'
import { LoadingState } from '../shared/loading-state'
import { Notice } from '../shared/notice'
import { RadioGroup, RadioGroupItem } from '../primitives/radio-group'
import { Button } from '../wrappers/button'
import { cn } from '../utils/cn'
import type { ListVisibilityValue } from './list-manager-view'

/** One selectable list in the drawer. */
export interface AddToListOption {
	id: string
	title: string
	visibility: ListVisibilityValue
	/** The list already contains the incoming coordinate. */
	containsItem: boolean
	/** False only for a private list the reading signer could not decrypt. */
	readable: boolean
}

export interface AddToListViewProps {
	/** The item being added, as `30402:<seller>:<d>` or `1440:<seller>:<d>`. */
	coordinate: string
	options: readonly AddToListOption[]
	selectedId: string | null
	isLoading?: boolean
	isSaving?: boolean
	errorMessage?: string | null
	onSelect: (id: string) => void
	onCreateNew: () => void
	onSubmit: () => void
	onCancel: () => void
	className?: string
}

export function AddToListView({
	coordinate,
	options,
	selectedId,
	isLoading = false,
	isSaving = false,
	errorMessage = null,
	onSelect,
	onCreateNew,
	onSubmit,
	onCancel,
	className,
}: AddToListViewProps) {
	const selected = options.find((option) => option.id === selectedId) ?? null
	const canSubmit = selected !== null && selected.readable && !selected.containsItem && !isSaving

	return (
		<div data-slot="add-to-list-view" className={cn('flex flex-col gap-4', className)}>
			<div className="rounded-md border border-border-default p-3">
				<p className="text-xs text-text-mid">Item</p>
				<p className="truncate font-mono text-xs" data-testid="add-to-list-coordinate">
					{coordinate}
				</p>
			</div>

			{errorMessage ? (
				<Notice tone="error" compact data-testid="add-to-list-error">
					{errorMessage}
				</Notice>
			) : null}

			{isLoading ? (
				<LoadingState label="Loading your lists…" compact />
			) : options.length === 0 ? (
				<EmptyState
					compact
					icon={<ListPlus aria-hidden />}
					title="No lists yet"
					description="Create your first list and this item is added to it."
					action={
						<Button onClick={onCreateNew} data-testid="add-to-list-new">
							New list
						</Button>
					}
				/>
			) : (
				<>
					<RadioGroup value={selectedId ?? ''} onValueChange={onSelect} className="gap-2" data-testid="add-to-list-options">
						{options.map((option) => {
							const disabled = !option.readable
							return (
								<label
									key={option.id}
									data-testid={`add-to-list-option-${option.id}`}
									data-disabled={disabled ? 'true' : 'false'}
									data-contains={option.containsItem ? 'true' : 'false'}
									className={cn(
										'flex cursor-pointer items-center gap-2 rounded-md border border-border-default p-3',
										disabled && 'cursor-not-allowed opacity-60',
									)}
								>
									<RadioGroupItem value={option.id} disabled={disabled} />
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="truncate text-sm font-medium">
											{option.title || (option.visibility === 'private' ? 'Private list' : 'Untitled list')}
										</span>
										{!option.readable ? (
											<span className="text-xs text-text-mid">Could not read this private list.</span>
										) : option.containsItem ? (
											<span className="text-xs text-text-mid" data-testid={`add-to-list-contains-${option.id}`}>
												Already in this list
											</span>
										) : null}
									</span>
									<Badge variant={option.visibility === 'private' ? 'secondary' : 'outline'}>
										{option.visibility === 'private' ? <Lock aria-hidden /> : <Globe aria-hidden />}
										{option.visibility === 'private' ? 'Private' : 'Public'}
									</Badge>
								</label>
							)
						})}
					</RadioGroup>

					<Button variant="outline" onClick={onCreateNew} data-testid="add-to-list-new">
						<ListPlus aria-hidden />
						New list…
					</Button>
				</>
			)}

			<div className="flex items-center justify-end gap-2">
				<Button variant="outline" onClick={onCancel} disabled={isSaving} data-testid="add-to-list-cancel">
					Cancel
				</Button>
				<Button onClick={onSubmit} pending={isSaving} disabled={!canSubmit} data-testid="add-to-list-submit">
					{selected?.containsItem ? 'Already added' : 'Add to list'}
				</Button>
			</div>
		</div>
	)
}
