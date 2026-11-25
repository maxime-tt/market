/**
 * `platform/web/lists/ListsView.tsx` — the user-lists manager, one view at two depths.
 *
 * The in-place account-menu panel and the `/lists`, seller and admin screens all mount this same
 * component with a different `depth` (ADR-0049 §8): the read, the create/edit dialog and the delete
 * confirm are identical, so the four mounts cannot drift into four managers. The presentational
 * markup is `ui/lists`' `ListManagerView`; this file is the data binding.
 */
import { useState } from 'react'
import { useStore } from '@tanstack/react-store'
import { ListPlus } from 'lucide-react'
import { authStore } from '@platform/web/auth/authStore'
import { uiActions, type ListEditorTarget } from '@platform/web/app/uiStore'
import { useDeleteListMutation } from '@platform/web/lists/listPublish'
import { useLists, type UserList } from '@platform/web/lists/listQuery'
import { ListManagerView, type ListCardModel, type ListDepth } from '@ui/lists'
import { Button } from '@ui/wrappers/button'
import { EmptyState } from '@ui/shared/empty-state'
import { ConfirmDialog } from '@ui/shared/confirm-dialog'

export interface ListsViewProps {
	/** Which depth to render: the account-menu panel, or a full management screen. */
	depth: ListDepth
}

/** Project a read list into the card the manager renders. */
function toCard(list: UserList): ListCardModel {
	return {
		id: list.id,
		title: list.title,
		description: list.description,
		visibility: list.visibility,
		itemCount: list.items.length,
		contentReadable: list.contentReadable,
		rejectedItems: list.rejectedItems,
	}
}

/** Project a read list into the editor dialog's target snapshot. */
function toTarget(list: UserList): ListEditorTarget {
	return {
		listId: list.id,
		title: list.title,
		description: list.description,
		image: list.image,
		visibility: list.visibility,
		items: list.items,
		createdAt: list.createdAt,
	}
}

export function ListsView({ depth }: ListsViewProps) {
	const { user, isAuthenticated } = useStore(authStore)
	const pubkey = user?.pubkey
	const { data, isLoading, error } = useLists(pubkey)
	const lists = data ?? []
	const deleteMutation = useDeleteListMutation()
	const [pendingDelete, setPendingDelete] = useState<UserList | null>(null)
	const isPanel = depth === 'panel'

	if (!isAuthenticated || !pubkey) {
		return (
			<div data-testid="lists-signed-out" data-depth={depth}>
				<EmptyState
					compact={isPanel}
					icon={<ListPlus aria-hidden />}
					title="Sign in to keep lists"
					description="Lists are yours: sign in to save products and auctions, publicly or privately."
					action={
						!isPanel ? (
							<Button variant="outline" onClick={() => uiActions.openDialog('login')} data-testid="lists-sign-in">
								Sign in
							</Button>
						) : undefined
					}
				/>
			</div>
		)
	}

	return (
		<>
			<ListManagerView
				depth={depth}
				lists={lists.map(toCard)}
				isLoading={isLoading}
				errorMessage={error instanceof Error ? error.message : null}
				onCreate={() => uiActions.openListEditor({})}
				onEdit={(id) => {
					const list = lists.find((candidate) => candidate.id === id)
					if (list) uiActions.openListEditor({ target: toTarget(list) })
				}}
				onDelete={(id) => {
					const list = lists.find((candidate) => candidate.id === id)
					if (list) setPendingDelete(list)
				}}
			/>

			<ConfirmDialog
				open={pendingDelete !== null}
				onOpenChange={(open) => {
					if (!open && !deleteMutation.isPending) setPendingDelete(null)
				}}
				title="Delete list?"
				description={
					pendingDelete ? `Are you sure you want to delete "${pendingDelete.title || 'this list'}"? This cannot be undone.` : undefined
				}
				confirmLabel="Delete"
				destructive
				isPending={deleteMutation.isPending}
				onConfirm={() => {
					if (!pendingDelete) return
					deleteMutation.mutate(pendingDelete.id, { onSettled: () => setPendingDelete(null) })
				}}
			/>
		</>
	)
}
