/**
 * `platform/web/lists/ListsView.tsx` — the user-lists manager's data binding.
 *
 * The `/lists`, seller and admin screens mount this one component, so the read, the item
 * resolution, the create/edit dialog and the delete confirm are identical everywhere. The
 * presentational markup is `ui/lists`' `ListManagerView`; this file owns the queries and the
 * editor/delete actions.
 *
 * The item resolution is one query set for every list on screen, shared across cards: a product
 * that appears in two lists is fetched once, and a card's cover shows the images the same read
 * already produced. An item the read could not place carries no image, so the cover never invents
 * a product.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { ListPlus } from 'lucide-react'
import { authStore } from '@platform/web/auth/authStore'
import { uiActions, type ListEditorTarget } from '@platform/web/app/uiStore'
import { useDeleteListMutation, useUpdateListMutation } from '@platform/web/lists/listPublish'
import { useLists, type UserList } from '@platform/web/lists/listQuery'
import { useListItemModels } from '@platform/web/lists/listItemQuery'
import { formatUpdatedAt, ListDetailView, ListManagerView, type ListCardModel, type ListEditorItemModel } from '@ui/lists'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@ui/primitives/dialog'
import { Button } from '@ui/wrappers/button'
import { EmptyState } from '@ui/shared/empty-state'
import { ConfirmDialog } from '@ui/shared/confirm-dialog'
import { removeItem, reorderItems } from '@sdk/commerce/lists'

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

export function ListsView() {
	const { user, isAuthenticated } = useStore(authStore)
	const pubkey = user?.pubkey
	const { data, isLoading, error } = useLists(pubkey)
	const lists = data ?? []
	const deleteMutation = useDeleteListMutation()
	const updateListMutation = useUpdateListMutation()
	const [pendingDelete, setPendingDelete] = useState<UserList | null>(null)
	/** The list whose full view is open; derived from `cards` so it tracks a live update. */
	const [openListId, setOpenListId] = useState<string | null>(null)
	const [detailError, setDetailError] = useState<string | null>(null)

	// One coordinate list for the whole screen; `useListItemModels` resolves it in one query set.
	const coordinates = useMemo(() => lists.flatMap((list) => list.items), [lists])
	const itemModels = useListItemModels(coordinates)
	const modelByCoordinate = useMemo(() => new Map(itemModels.map((item) => [item.coordinate, item])), [itemModels])

	const cards: ListCardModel[] = lists.map((list) => ({
		id: list.id,
		title: list.title,
		description: list.description,
		visibility: list.visibility,
		itemCount: list.items.length,
		contentReadable: list.contentReadable,
		rejectedItems: list.rejectedItems,
		updatedAt: list.createdAt,
		previewItems: list.items.map(
			(coordinate) => modelByCoordinate.get(coordinate) ?? { coordinate, title: '', status: 'missing' as const },
		),
	}))

	/** A resolved member becomes a client-side link; an unresolved one stays an inert row. */
	const renderItemLink = (item: ListEditorItemModel, className: string, children: ReactNode) => {
		if (!item.href) return <span className={className}>{children}</span>
		return (
			<Link to={item.href} className={className} data-testid={`list-item-link-${item.coordinate}`}>
				{children}
			</Link>
		)
	}

	const openList = openListId ? (cards.find((card) => card.id === openListId) ?? null) : null
	const openListTitle = openList ? openList.title || (openList.visibility === 'private' ? 'Private list' : 'Untitled list') : ''

	/**
	 * Republish the list with a new item order. `next` is only the admitted coordinates: the
	 * refused entries stay in the event (the notice promises they stay on the list), so they are
	 * appended back unchanged. `expectedCreatedAt` is the version the read produced — after a
	 * publish the query is invalidated before the mutation settles, so the next action reads the
	 * version just written, and a newer device version is a conflict rather than a clobber.
	 */
	const applyItems = async (list: UserList, next: readonly string[]) => {
		setDetailError(null)
		if (updateListMutation.isPending) return
		try {
			await updateListMutation.mutateAsync({
				listId: list.id,
				title: list.title,
				description: list.description || undefined,
				image: list.image || undefined,
				visibility: list.visibility,
				items: [...next, ...list.rejectedItems.map((rejection) => rejection.item)],
				expectedCreatedAt: list.createdAt,
			})
		} catch (error) {
			setDetailError(error instanceof Error ? error.message : 'Could not update the list.')
		}
	}

	// Both handlers resolve the list from the live read at click time, not from the card snapshot.
	const moveItem = (from: number, to: number) => {
		if (!openList) return
		const list = lists.find((candidate) => candidate.id === openList.id)
		if (!list || !list.contentReadable) return
		const moved = reorderItems(list.items, from, to)
		if (moved.ok) void applyItems(list, moved.value)
	}

	const removeListItem = (coordinate: string) => {
		if (!openList) return
		const list = lists.find((candidate) => candidate.id === openList.id)
		if (!list || !list.contentReadable) return
		const removed = removeItem(list.items, coordinate)
		if (removed.ok) void applyItems(list, removed.value)
	}

	if (!isAuthenticated || !pubkey) {
		return (
			<div data-testid="lists-signed-out">
				<EmptyState
					icon={<ListPlus aria-hidden />}
					title="Sign in to keep lists"
					description="Lists are yours: sign in to save products and auctions, publicly or privately."
					action={
						<Button variant="outline" onClick={() => uiActions.openDialog('login')} data-testid="lists-sign-in">
							Sign in
						</Button>
					}
				/>
			</div>
		)
	}

	return (
		<>
			<ListManagerView
				lists={cards}
				isLoading={isLoading}
				errorMessage={error instanceof Error ? error.message : null}
				renderItemLink={renderItemLink}
				onCreate={() => uiActions.openListEditor({})}
				onEdit={(id) => {
					const list = lists.find((candidate) => candidate.id === id)
					if (list) uiActions.openListEditor({ target: toTarget(list) })
				}}
				onDelete={(id) => {
					const list = lists.find((candidate) => candidate.id === id)
					if (list) setPendingDelete(list)
				}}
				onOpen={(id) => {
					setDetailError(null)
					setOpenListId(id)
				}}
			/>

			{/*
			 * The list's full view: every member, not the card's first four. The scroll region is the
			 * dialog body (`min-h-0` + `overflow-y-auto`), so a long list is read by scrolling it, and
			 * the header stays put. Rows are the same rows the card shows, with the same links.
			 */}
			<Dialog
				open={openList !== null}
				onOpenChange={(open) => {
					if (!open) {
						setDetailError(null)
						setOpenListId(null)
					}
				}}
			>
				{openList ? (
					<DialogContent
						className="flex max-h-[85vh] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
						data-testid="list-detail-dialog"
					>
						<DialogHeader className="gap-1 border-b border-border-default px-6 py-4 pr-12 text-left">
							<DialogTitle data-testid="list-detail-title">{openListTitle}</DialogTitle>
							<DialogDescription data-testid="list-detail-meta">
								{[
									openList.visibility === 'private' ? 'Private' : 'Public',
									openList.itemCount === 1 ? '1 item' : `${openList.itemCount} items`,
									`Updated ${formatUpdatedAt(openList.updatedAt)}`,
								].join(' · ')}
								{openList.description ? ` — ${openList.description}` : ''}
							</DialogDescription>
						</DialogHeader>

						<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
							<ListDetailView
								items={openList.previewItems}
								contentReadable={openList.contentReadable}
								rejectedItems={openList.rejectedItems}
								renderItemLink={renderItemLink}
								onMoveItem={moveItem}
								onRemoveItem={removeListItem}
								busy={updateListMutation.isPending}
								errorMessage={detailError}
							/>
						</div>
					</DialogContent>
				) : null}
			</Dialog>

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
