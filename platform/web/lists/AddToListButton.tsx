/**
 * `platform/web/lists/AddToListButton.tsx` — the ungated "Add to list" control (S6), opening a
 * dropdown of the user's lists.
 *
 * Adding to a list is a per-user bookmark action, so this control sits OUTSIDE `EntityActionsMenu`
 * (that menu is permission-gated to owners/editors/admins) and is available to any signed-in user.
 * A signed-out visitor is sent to sign-in instead: the action is ungated, not anonymous.
 *
 * Picking a list adds the item and publishes immediately — the menu is the whole interaction, with
 * no confirm step. The user's lists are read only while the menu is open: the menu body is mounted
 * by Radix's content (which renders on open and unmounts on close), so a closed control on a product
 * or lot page costs neither a relay read nor a query client.
 *
 * The coordinate must already be an admitted list item (`admitListItem`); a malformed address
 * disables the control rather than opening a menu that could only fail.
 */
import { useStore } from '@tanstack/react-store'
import { ListPlus } from 'lucide-react'
import { admitListItem } from '@sdk/commerce/lists'
import { uiActions } from '@platform/web/app/uiStore'
import { authStore } from '@platform/web/auth/authStore'
import { useLists } from '@platform/web/lists/listQuery'
import { useUpdateListMutation } from '@platform/web/lists/listPublish'
import { AddToListMenu, type AddToListOption } from '@ui/lists'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@ui/primitives/dropdown-menu'
import { Button } from '@ui/wrappers/button'
import { cn } from '@ui/utils/cn'

export interface AddToListButtonProps {
	/** The item's coordinate, `30402:<seller>:<d>` or `1440:<seller>:<d>`. */
	coordinate: string
	/** Extra classes; the product page passes the action-row gap, the lot host its own row. */
	className?: string
}

/**
 * The open menu's contents. Kept separate from the trigger so the read happens only while the menu
 * is mounted, and so the trigger can render on a surface that provides no query client.
 */
export function AddToListMenuBody({ coordinate }: { coordinate: string }) {
	const { user } = useStore(authStore)
	const { data, isLoading, error } = useLists(user?.pubkey)
	const updateMutation = useUpdateListMutation()
	const rows = data ?? []

	const options: AddToListOption[] = rows.map((list) => ({
		id: list.id,
		title: list.title,
		visibility: list.visibility,
		containsItem: list.items.includes(coordinate),
		readable: list.contentReadable,
	}))

	/** Append the coordinate to a freshly read list. The mutation toasts both outcomes. */
	const handlePick = async (listId: string) => {
		const list = rows.find((entry) => entry.id === listId)
		if (!list || !list.contentReadable || list.items.includes(coordinate)) return
		await updateMutation
			.mutateAsync({
				listId: list.id,
				expectedCreatedAt: list.createdAt,
				title: list.title,
				description: list.description || undefined,
				image: list.image || undefined,
				visibility: list.visibility,
				items: [...list.items, coordinate],
			})
			.catch(() => undefined)
	}

	return (
		<AddToListMenu
			options={options}
			isLoading={isLoading}
			errorMessage={error instanceof Error ? error.message : null}
			onPick={handlePick}
			onCreateNew={() => uiActions.openListEditor({ initialItems: [coordinate] })}
		/>
	)
}

export function AddToListButton({ coordinate, className }: AddToListButtonProps) {
	const { isAuthenticated } = useStore(authStore)
	const validCoordinate = admitListItem(coordinate).ok

	const label = (
		<>
			<ListPlus aria-hidden />
			Add to list
		</>
	)

	// Signed out: the same click opens sign-in rather than a menu with nothing in it.
	if (!isAuthenticated) {
		return (
			<Button
				type="button"
				variant="outline"
				size="sm"
				data-testid="add-to-list-button"
				className={cn(className)}
				onClick={() => uiActions.openDialog('login')}
			>
				{label}
			</Button>
		)
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={!validCoordinate}
					data-testid="add-to-list-button"
					className={cn(className)}
				>
					{label}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-72" data-testid="add-to-list-menu">
				<AddToListMenuBody coordinate={coordinate} />
			</DropdownMenuContent>
		</DropdownMenu>
	)
}
