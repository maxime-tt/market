/**
 * `platform/web/lists/AddToListSheetContent.tsx` — the `add-to-list` drawer (D7).
 *
 * A coordinate in (from the product page or the auction lot), a radio of the user's own lists out.
 * Picking an existing list appends the coordinate and publishes the replaceable list event; "New
 * list…" hands off to the `list-editor` dialog with the coordinate as the new list's first item.
 * A list that already holds the coordinate cannot be picked again, and a private list the signer
 * cannot decrypt is shown as unreadable rather than added to blindly.
 */
import { useEffect, useState } from 'react'
import { useStore } from '@tanstack/react-store'
import { authStore } from '@platform/web/auth/authStore'
import { uiActions } from '@platform/web/app/uiStore'
import { AddToListView, type AddToListOption } from '@ui/lists'
import { SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@ui/primitives/sheet'
import { useLists } from '@platform/web/lists/listQuery'
import { useUpdateListMutation } from '@platform/web/lists/listPublish'

export interface AddToListSheetContentProps {
	/** The item being added, as `30402:<seller>:<d>` or `1440:<seller>:<d>`. */
	coordinate: string
}

export function AddToListSheetContent({ coordinate }: AddToListSheetContentProps) {
	const { user } = useStore(authStore)
	const pubkey = user?.pubkey
	const { data: lists, isLoading, error } = useLists(pubkey)
	const [selectedId, setSelectedId] = useState<string | null>(null)
	const [errorMessage, setErrorMessage] = useState<string | null>(null)
	const updateMutation = useUpdateListMutation()

	const rows = lists ?? []

	// Pre-select the first list that can take the coordinate, once the read answers.
	useEffect(() => {
		if (selectedId !== null) return
		const candidate = rows.find((list) => list.contentReadable && !list.items.includes(coordinate))
		if (candidate) setSelectedId(candidate.id)
	}, [rows, selectedId, coordinate])

	const options: AddToListOption[] = rows.map((list) => ({
		id: list.id,
		title: list.title,
		visibility: list.visibility,
		containsItem: list.items.includes(coordinate),
		readable: list.contentReadable,
	}))

	const handleSubmit = async () => {
		const selected = rows.find((list) => list.id === selectedId)
		if (!selected || !selected.contentReadable || selected.items.includes(coordinate)) return
		setErrorMessage(null)
		try {
			await updateMutation.mutateAsync({
				listId: selected.id,
				expectedCreatedAt: selected.createdAt,
				title: selected.title,
				description: selected.description || undefined,
				image: selected.image || undefined,
				visibility: selected.visibility,
				items: [...selected.items, coordinate],
			})
			uiActions.closeAddToList()
		} catch (mutationError) {
			setErrorMessage(mutationError instanceof Error ? mutationError.message : 'Could not add the item to the list.')
		}
	}

	const handleCreateNew = () => {
		uiActions.openListEditor({ initialItems: [coordinate], onSaved: () => uiActions.closeAddToList() })
	}

	return (
		<SheetContent side="right" className="flex w-full flex-col p-0 sm:max-w-md" data-testid="add-to-list-sheet">
			<SheetHeader className="border-b p-6 pb-4">
				<SheetTitle>Add to list</SheetTitle>
				<SheetDescription>Pick a list to keep this item in, or start a new one.</SheetDescription>
			</SheetHeader>
			<div className="min-h-0 flex-1 overflow-y-auto p-6">
				<AddToListView
					coordinate={coordinate}
					options={options}
					selectedId={selectedId}
					isLoading={isLoading}
					isSaving={updateMutation.isPending}
					errorMessage={errorMessage ?? (error instanceof Error ? error.message : null)}
					onSelect={setSelectedId}
					onCreateNew={handleCreateNew}
					onSubmit={handleSubmit}
					onCancel={() => uiActions.closeAddToList()}
				/>
			</div>
		</SheetContent>
	)
}
