/**
 * `ui/lists/list-editor-view.tsx` — the list form (D7: a dialog, not a drawer).
 *
 * Name, description, public/private, and the membership list with remove + reorder. It is a pure
 * function of its props: the host owns the draft state, the mutations and the item resolution, so
 * the same form serves "New list…" from the add-to-list drawer and "Edit" from the manager.
 *
 * A private list keeps its `d`-random address but hides its name, description and items inside a
 * NIP-44-to-self payload (D2/D9); the two radios state that plainly instead of letting the user
 * believe a private list is somehow less real.
 */
import { ChevronDown, ChevronUp, ListPlus, Trash2 } from 'lucide-react'
import { EmptyState } from '../shared/empty-state'
import { Media } from '../shared/media'
import { Notice } from '../shared/notice'
import { Input } from '../primitives/input'
import { Label } from '../primitives/label'
import { RadioGroup, RadioGroupItem } from '../primitives/radio-group'
import { Spinner } from '../primitives/spinner'
import { Textarea } from '../primitives/textarea'
import { Button } from '../wrappers/button'
import { cn } from '../utils/cn'
import type { ListVisibilityValue } from './list-manager-view'

/** How well the host could resolve one listed coordinate for display. */
export type ListEditorItemStatus = 'ready' | 'loading' | 'missing'

/** One membership row. `title` is the host's resolved label; `coordinate` is the address itself. */
export interface ListEditorItemModel {
	coordinate: string
	title: string
	subtitle?: string
	status: ListEditorItemStatus
	/** The item's first image, when the host resolved one; rows show it as a thumbnail. */
	imageUrl?: string
	/** Where the item lives, when the host resolved it; a row without it is not a link. */
	href?: string
}

export interface ListEditorViewProps {
	mode: 'create' | 'edit'
	title: string
	description: string
	visibility: ListVisibilityValue
	items: readonly ListEditorItemModel[]
	isSaving?: boolean
	errorMessage?: string | null
	onChangeTitle: (value: string) => void
	onChangeDescription: (value: string) => void
	onChangeVisibility: (value: ListVisibilityValue) => void
	onRemoveItem?: (coordinate: string) => void
	onMoveItem?: (from: number, to: number) => void
	onSubmit: () => void
	onCancel: () => void
	className?: string
}

export function ListEditorView({
	mode,
	title,
	description,
	visibility,
	items,
	isSaving = false,
	errorMessage = null,
	onChangeTitle,
	onChangeDescription,
	onChangeVisibility,
	onRemoveItem,
	onMoveItem,
	onSubmit,
	onCancel,
	className,
}: ListEditorViewProps) {
	const canSubmit = title.trim().length > 0 && !isSaving
	const canReorder = onMoveItem !== undefined && items.length > 1

	return (
		<form
			data-slot="list-editor-view"
			data-mode={mode}
			className={cn('flex min-w-0 flex-col gap-5 px-6 py-5', className)}
			onSubmit={(event) => {
				event.preventDefault()
				if (canSubmit) onSubmit()
			}}
		>
			{errorMessage ? (
				<Notice tone="error" compact data-testid="list-editor-error">
					{errorMessage}
				</Notice>
			) : null}

			<div className="flex flex-col gap-2">
				<Label htmlFor="list-editor-title">Name</Label>
				<Input
					id="list-editor-title"
					value={title}
					data-testid="list-editor-title"
					autoComplete="off"
					placeholder="e.g. Workshop plans"
					onChange={(event) => onChangeTitle(event.target.value)}
				/>
			</div>

			<div className="flex flex-col gap-2">
				<Label htmlFor="list-editor-description">Description</Label>
				<Textarea
					id="list-editor-description"
					value={description}
					data-testid="list-editor-description"
					rows={2}
					placeholder="Optional"
					onChange={(event) => onChangeDescription(event.target.value)}
				/>
			</div>

			<fieldset className="flex flex-col gap-2">
				<legend className="mb-1 text-sm font-medium">Visibility</legend>
				<RadioGroup
					value={visibility}
					onValueChange={(value) => onChangeVisibility(value as ListVisibilityValue)}
					className="gap-2"
					data-testid="list-editor-visibility"
				>
					<label className="flex cursor-pointer items-start gap-2 rounded-md border border-border-default p-3">
						<RadioGroupItem value="public" data-testid="list-editor-visibility-public" className="mt-0.5" />
						<span>
							<span className="block text-sm font-medium">Public</span>
							<span className="block text-xs text-text-mid">Anyone can read it. It can be sourced by a storefront row.</span>
						</span>
					</label>
					<label className="flex cursor-pointer items-start gap-2 rounded-md border border-border-default p-3">
						<RadioGroupItem value="private" data-testid="list-editor-visibility-private" className="mt-0.5" />
						<span>
							<span className="block text-sm font-medium">Private</span>
							<span className="block text-xs text-text-mid">
								Encrypted to you. Its name and items are not published. A signer without NIP-44 cannot create one.
							</span>
						</span>
					</label>
				</RadioGroup>
			</fieldset>

			<div className="flex flex-col gap-2">
				<div className="flex items-center justify-between">
					<span className="text-sm font-medium">Items</span>
					<span className="text-xs text-text-mid" data-testid="list-editor-item-count">
						{items.length === 1 ? '1 item' : `${items.length} items`}
					</span>
				</div>

				{items.length === 0 ? (
					<EmptyState
						compact
						icon={<ListPlus aria-hidden />}
						title="No items yet"
						description="Add products or auctions to this list from their pages."
					/>
				) : (
					<ul className="flex min-w-0 flex-col gap-2" data-testid="list-editor-items">
						{items.map((item, index) => (
							<li
								key={item.coordinate}
								data-testid={`list-editor-item-${index}`}
								data-status={item.status}
								className="flex items-center gap-2 rounded-md border border-border-default p-2"
							>
								{item.imageUrl ? (
									<span
										data-testid={`list-editor-item-thumb-${index}`}
										className="size-10 shrink-0 overflow-hidden rounded-sm border border-border-default bg-surface-sunken"
									>
										<Media src={item.imageUrl} alt="" className="h-full w-full object-cover" fallbackClassName="bg-surface-sunken" />
									</span>
								) : null}
								<div className="min-w-0 flex-1">
									<span className="flex items-center gap-1.5">
										{item.status === 'loading' ? <Spinner className="size-3" aria-hidden /> : null}
										<span className={cn('truncate text-sm', item.status === 'missing' && 'text-text-mid')}>
											{item.status === 'missing' ? 'Unavailable item' : item.title || 'Untitled item'}
										</span>
									</span>
									<span className="block truncate font-mono text-[11px] text-text-mid">{item.coordinate}</span>
								</div>

								{canReorder ? (
									<span className="flex shrink-0 items-center">
										<button
											type="button"
											aria-label={`Move item ${index + 1} up`}
											data-testid={`list-editor-item-up-${index}`}
											disabled={index === 0}
											onClick={() => onMoveItem?.(index, index - 1)}
											className="rounded-sm p-1 text-text-mid hover:text-text-high disabled:opacity-30"
										>
											<ChevronUp className="size-4" aria-hidden />
										</button>
										<button
											type="button"
											aria-label={`Move item ${index + 1} down`}
											data-testid={`list-editor-item-down-${index}`}
											disabled={index === items.length - 1}
											onClick={() => onMoveItem?.(index, index + 1)}
											className="rounded-sm p-1 text-text-mid hover:text-text-high disabled:opacity-30"
										>
											<ChevronDown className="size-4" aria-hidden />
										</button>
									</span>
								) : null}

								{onRemoveItem ? (
									<button
										type="button"
										aria-label={`Remove item ${index + 1}`}
										data-testid={`list-editor-item-remove-${index}`}
										onClick={() => onRemoveItem(item.coordinate)}
										className="shrink-0 rounded-sm p-1 text-text-mid hover:text-error"
									>
										<Trash2 className="size-4" aria-hidden />
									</button>
								) : null}
							</li>
						))}
					</ul>
				)}
			</div>

			{/* Pinned footer: the dialog body is the scroll container (`px-6 py-5` above), so the
			    action row sticks to its bottom and bleeds through that padding (-mx-6/-mb-5 pairs
			    with it). One vertical scrollbar, never a horizontal one. */}
			<div className="sticky bottom-0 -mx-6 -mb-5 mt-1 flex items-center justify-end gap-2 border-t border-border-default bg-background px-6 py-4">
				<Button type="button" variant="outline" onClick={onCancel} disabled={isSaving} data-testid="list-editor-cancel">
					Cancel
				</Button>
				<Button type="submit" pending={isSaving} disabled={!canSubmit} data-testid="list-editor-submit">
					{mode === 'create' ? 'Create list' : 'Save changes'}
				</Button>
			</div>
		</form>
	)
}
