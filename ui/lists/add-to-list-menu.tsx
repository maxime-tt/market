/**
 * `ui/lists/add-to-list-menu.tsx` — the add-to-list dropdown's items.
 *
 * One click on a list adds the item; there is no confirm step, so an option that cannot take the
 * coordinate (a list that already holds it, or a private list this signer could not decrypt) is
 * rendered disabled with the reason in the row. The Radix items themselves are wiring; the copy and
 * the "can this option take it" rule are plain functions so they are testable without a menu
 * context.
 */
import { Globe, ListPlus, Lock } from 'lucide-react'
import { Badge } from '../primitives/badge'
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '../primitives/dropdown-menu'
import type { ListVisibilityValue } from './list-manager-view'

/** One selectable list in the menu. */
export interface AddToListOption {
	id: string
	title: string
	visibility: ListVisibilityValue
	/** The list already contains the incoming coordinate. */
	containsItem: boolean
	/** False only for a private list the reading signer could not decrypt. */
	readable: boolean
}

/** The list's display name, with a fallback for a private list whose payload we could not read. */
export function listOptionTitle(option: AddToListOption): string {
	return option.title || (option.visibility === 'private' ? 'Private list' : 'Untitled list')
}

/** Can this list take the coordinate? A list that already holds it, or an unreadable one, cannot. */
export function canAddToList(option: AddToListOption): boolean {
	return option.readable && !option.containsItem
}

/** The visibility pill. The class comes from the list event's `l` marker, never a guess. */
function VisibilityBadge({ visibility }: { visibility: ListVisibilityValue }) {
	return (
		<Badge variant={visibility === 'private' ? 'secondary' : 'outline'} className="shrink-0">
			{visibility === 'private' ? <Lock aria-hidden /> : <Globe aria-hidden />}
			{visibility === 'private' ? 'Private' : 'Public'}
		</Badge>
	)
}

/** One option's contents: name, the reason it cannot be used (if any), and the visibility pill. */
export function AddToListOptionRow({ option }: { option: AddToListOption }) {
	const reason = !option.readable ? 'Could not read this private list.' : option.containsItem ? 'Already in this list' : null

	return (
		<>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-sm font-medium">{listOptionTitle(option)}</span>
				{reason ? (
					<span className="truncate text-xs text-text-mid" data-testid={`add-to-list-reason-${option.id}`}>
						{reason}
					</span>
				) : null}
			</span>
			<VisibilityBadge visibility={option.visibility} />
		</>
	)
}

export interface AddToListMenuProps {
	options: readonly AddToListOption[]
	isLoading?: boolean
	errorMessage?: string | null
	/** A list was chosen; the host appends the coordinate and publishes. */
	onPick: (id: string) => void
	/** "New list…" — hands off to the list-editor dialog, seeded with the coordinate. */
	onCreateNew: () => void
}

export function AddToListMenu({ options, isLoading = false, errorMessage = null, onPick, onCreateNew }: AddToListMenuProps) {
	return (
		<>
			<DropdownMenuLabel>Add to list</DropdownMenuLabel>

			{errorMessage ? (
				<p className="px-2 py-1.5 text-xs text-error" data-testid="add-to-list-error">
					{errorMessage}
				</p>
			) : null}

			{isLoading ? (
				<DropdownMenuItem disabled data-testid="add-to-list-loading">
					Loading your lists…
				</DropdownMenuItem>
			) : options.length === 0 ? (
				<DropdownMenuItem disabled data-testid="add-to-list-empty">
					No lists yet
				</DropdownMenuItem>
			) : (
				options.map((option) => {
					const enabled = canAddToList(option)
					return (
						<DropdownMenuItem
							key={option.id}
							data-testid={`add-to-list-option-${option.id}`}
							data-contains={option.containsItem ? 'true' : 'false'}
							disabled={!enabled}
							onSelect={() => {
								if (enabled) onPick(option.id)
							}}
						>
							<AddToListOptionRow option={option} />
						</DropdownMenuItem>
					)
				})
			)}

			<DropdownMenuSeparator />

			<DropdownMenuItem onSelect={onCreateNew} data-testid="add-to-list-new">
				<ListPlus aria-hidden />
				New list…
			</DropdownMenuItem>
		</>
	)
}
