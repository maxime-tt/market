/**
 * `platform/web/lists/AddToListButton.tsx` — the ungated "Add to list" control (S6).
 *
 * Adding to a list is a per-user bookmark action, so this control sits OUTSIDE `EntityActionsMenu`
 * (that menu is permission-gated to owners/editors/admins) and is available to any signed-in user.
 * A signed-out visitor is sent to sign-in instead: the action is ungated, not anonymous.
 *
 * The coordinate must already be an admitted list item (`admitListItem`); a malformed address
 * disables the control rather than opening a drawer that could only fail.
 */
import { useStore } from '@tanstack/react-store'
import { ListPlus } from 'lucide-react'
import { admitListItem } from '@sdk/commerce/lists'
import { uiActions } from '@platform/web/app/uiStore'
import { authStore } from '@platform/web/auth/authStore'
import { Button } from '@ui/wrappers/button'
import { cn } from '@ui/utils/cn'

export interface AddToListButtonProps {
	/** The item's coordinate, `30402:<seller>:<d>` or `1440:<seller>:<d>`. */
	coordinate: string
	/** Extra classes; the product page passes the action-row gap, the lot host its own row. */
	className?: string
}

export function AddToListButton({ coordinate, className }: AddToListButtonProps) {
	const { isAuthenticated } = useStore(authStore)
	const validCoordinate = admitListItem(coordinate).ok

	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			disabled={!validCoordinate}
			data-testid="add-to-list-button"
			className={cn(className)}
			onClick={() => {
				if (isAuthenticated) uiActions.openAddToList(coordinate)
				else uiActions.openDialog('login')
			}}
		>
			<ListPlus aria-hidden />
			Add to list
		</Button>
	)
}
