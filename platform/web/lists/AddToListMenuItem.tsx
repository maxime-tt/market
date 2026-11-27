/**
 * `platform/web/lists/AddToListMenuItem.tsx` — the "Add to list" row a card's
 * context menu renders in place of the card owning list machinery.
 *
 * Signed out, the row sends the visitor to sign-in (the action is ungated, not
 * anonymous). Signed in, it opens the same list menu the product page's
 * `AddToListButton` opens, as a submenu to the right of the card menu. The row
 * classes match the context menu's own rows so it reads as one menu.
 */
import { useStore } from '@tanstack/react-store'
import { ChevronRight } from 'lucide-react'
import { admitListItem } from '@sdk/commerce/lists'
import { uiActions } from '@platform/web/app/uiStore'
import { authStore } from '@platform/web/auth/authStore'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@ui/primitives/dropdown-menu'
import { cn } from '@ui/utils/cn'
import { AddToListMenuBody } from './AddToListButton'

const MENU_ROW_CLASS = cn(
	'flex',
	'items-center',
	'justify-between',
	'gap-2.5',
	'h-8.5',
	'px-2.5',
	'rounded',
	'text-sm',
	'text-text-high',
	'hover:bg-surface-sunken',
	'cursor-pointer',
	'transition-colors',
)

export interface AddToListMenuItemProps {
	/** The item's coordinate, `30402:<seller>:<d>` or `1440:<seller>:<d>`. */
	coordinate: string
}

export function AddToListMenuItem({ coordinate }: AddToListMenuItemProps) {
	const { isAuthenticated } = useStore(authStore)
	const validCoordinate = admitListItem(coordinate).ok

	const label = (
		<>
			Add to list
			<ChevronRight aria-hidden="true" className="size-3 text-text-mid" />
		</>
	)

	if (!isAuthenticated) {
		return (
			<button
				type="button"
				data-slot="menu-add-to-list"
				data-testid="widget-context-menu-add-to-list"
				className={MENU_ROW_CLASS}
				onClick={() => uiActions.openDialog('login')}
			>
				{label}
			</button>
		)
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					data-slot="menu-add-to-list"
					data-testid="widget-context-menu-add-to-list"
					disabled={!validCoordinate}
					className={MENU_ROW_CLASS}
				>
					{label}
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent side="right" align="start" className="w-72">
				<AddToListMenuBody coordinate={coordinate} />
			</DropdownMenuContent>
		</DropdownMenu>
	)
}
