/**
 * `ui/lists/list-editor-view.tsx` — the list form (D7: a dialog, not a drawer).
 *
 * This form edits the list's name, description and public/private visibility only; membership
 * lives in the list's full view, where each row carries its own move/remove controls. It is a
 * pure function of its props: the host owns the draft state and the mutation, so the same form
 * serves "New list…" from the add-to-list drawer and "Edit" from the manager.
 *
 * A private list keeps its `d`-random address but hides its name, description and items inside a
 * NIP-44-to-self payload (D2/D9); the two radios state that plainly instead of letting the user
 * believe a private list is somehow less real.
 */
import { Notice } from '../shared/notice'
import { Input } from '../primitives/input'
import { Label } from '../primitives/label'
import { RadioGroup, RadioGroupItem } from '../primitives/radio-group'
import { Textarea } from '../primitives/textarea'
import { Button } from '../wrappers/button'
import { cn } from '../utils/cn'
import type { ListVisibilityValue } from './list-manager-view'

export interface ListEditorViewProps {
	mode: 'create' | 'edit'
	title: string
	description: string
	visibility: ListVisibilityValue
	isSaving?: boolean
	errorMessage?: string | null
	onChangeTitle: (value: string) => void
	onChangeDescription: (value: string) => void
	onChangeVisibility: (value: ListVisibilityValue) => void
	onSubmit: () => void
	onCancel: () => void
	className?: string
}

export function ListEditorView({
	mode,
	title,
	description,
	visibility,
	isSaving = false,
	errorMessage = null,
	onChangeTitle,
	onChangeDescription,
	onChangeVisibility,
	onSubmit,
	onCancel,
	className,
}: ListEditorViewProps) {
	const canSubmit = title.trim().length > 0 && !isSaving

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
