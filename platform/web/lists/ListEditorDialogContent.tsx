/**
 * `platform/web/lists/ListEditorDialogContent.tsx` — the `list-editor` dialog.
 *
 * Name, description, public/private and membership, over the create/update mutations. The target
 * and the `onSaved` callback ride the dialog's callback channel (`ListEditorDialogRequest`), the
 * same mechanism `scan-qr` and `v4v-setup` use. Both "New list…" from the add-to-list menu and
 * "Edit" from the manager mount this one component.
 *
 * The shell is a fixed header, one scroll region (the form), and the form's own pinned action row.
 * `min-h-0` on the scroll region and `min-w-0` on the form are load-bearing: the dialog is a CSS
 * grid, so a grid item's default `min-width: auto` would size the column to the widest unbreakable
 * content — the nowrap mono coordinate of an item — and push a horizontal scrollbar into the modal.
 */
import { useEffect, useState } from 'react'
import type { ListEditorDialogRequest } from '@platform/web/app/uiStore'
import type { ListVisibilityValue } from '@ui/lists'
import { ListEditorView } from '@ui/lists'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@ui/primitives/dialog'
import { useCreateListMutation, useUpdateListMutation } from '@platform/web/lists/listPublish'
import { useListItemModels } from '@platform/web/lists/listItemQuery'

export interface ListEditorDialogContentProps {
	/** The dialog request from the callback channel; absent/empty means "create". */
	request?: ListEditorDialogRequest
	/** Close the dialog (the registry's `closeDialog`). */
	onClose: () => void
}

export function ListEditorDialogContent({ request, onClose }: ListEditorDialogContentProps) {
	const target = request?.target
	const mode = target ? 'edit' : 'create'

	const [title, setTitle] = useState(target?.title ?? '')
	const [description, setDescription] = useState(target?.description ?? '')
	const [visibility, setVisibility] = useState<ListVisibilityValue>(target?.visibility ?? 'public')
	const [items, setItems] = useState<string[]>(target?.items ?? request?.initialItems ?? [])
	const [errorMessage, setErrorMessage] = useState<string | null>(null)

	const createMutation = useCreateListMutation()
	const updateMutation = useUpdateListMutation()
	const isSaving = createMutation.isPending || updateMutation.isPending
	const itemModels = useListItemModels(items)

	// The dialog is remounted per open by the registry, but the target can change under a live
	// instance when a menu opens a "New list…" over an already-open editor: keep the draft honest by
	// resetting fields when the request identity changes.
	useEffect(() => {
		setTitle(target?.title ?? '')
		setDescription(target?.description ?? '')
		setVisibility(target?.visibility ?? 'public')
		setItems(target?.items ?? request?.initialItems ?? [])
		setErrorMessage(null)
	}, [target, request?.initialItems])

	const handleRemove = (coordinate: string) => setItems((current) => current.filter((item) => item !== coordinate))

	const handleMove = (from: number, to: number) => {
		setItems((current) => {
			if (from < 0 || from >= current.length || to < 0 || to >= current.length) return current
			const next = [...current]
			const [moved] = next.splice(from, 1)
			next.splice(to, 0, moved)
			return next
		})
	}

	const handleSubmit = async () => {
		const trimmed = title.trim()
		if (!trimmed || isSaving) return
		setErrorMessage(null)
		try {
			const form = { title: trimmed, description: description.trim() || undefined, visibility, items }
			const outcome = target
				? await updateMutation.mutateAsync({ ...form, listId: target.listId, expectedCreatedAt: target.createdAt })
				: await createMutation.mutateAsync(form)
			request?.onSaved?.(outcome.listId)
			onClose()
		} catch (error) {
			setErrorMessage(error instanceof Error ? error.message : 'Could not save the list.')
		}
	}

	return (
		<Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<DialogContent className="flex max-h-[90vh] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl" data-testid="list-editor-dialog">
				<DialogHeader className="gap-1 border-b border-border-default px-6 py-4 pr-12 text-left">
					<DialogTitle>{mode === 'edit' ? 'Edit list' : 'New list'}</DialogTitle>
					<DialogDescription>
						{mode === 'edit' ? 'Change the name, visibility or items, then save.' : 'Name the list and choose who can read it.'}
					</DialogDescription>
				</DialogHeader>

				{/* The one scroll region. `min-h-0` lets it shrink inside the flex column. */}
				<div className="min-h-0 flex-1 overflow-y-auto">
					<ListEditorView
						mode={mode}
						title={title}
						description={description}
						visibility={visibility}
						items={itemModels}
						isSaving={isSaving}
						errorMessage={errorMessage}
						onChangeTitle={setTitle}
						onChangeDescription={setDescription}
						onChangeVisibility={setVisibility}
						onRemoveItem={handleRemove}
						onMoveItem={handleMove}
						onSubmit={handleSubmit}
						onCancel={onClose}
					/>
				</div>
			</DialogContent>
		</Dialog>
	)
}
