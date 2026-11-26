import { AppWindow, AtSign, Copy, Eye, Palette, Settings2 } from 'lucide-react'
import { Button } from '../primitives/button'
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '../primitives/dropdown-menu'
import type { PageChrome } from './page-authoring-views'

export interface PageSettingsMenuProps {
	/** Whether the page renders inside the site's header, footer, cart and menu. */
	chrome: PageChrome
	onChromeChange: (next: PageChrome) => void
	/** Reopens the setup wizard (layout, colours, make it yours). */
	onChangeTemplate: () => void
	/** Copies the live page's address; omitted when the page has none yet. */
	onCopyLink?: () => void
	/** Where to claim a web address and Nostr address; seller pages only. */
	addressHref?: string
	/**
	 * Whether visitors can see the page once it is published (the document's
	 * `enabled`). Omitted hides the switch. The publish button never changes
	 * this; only the author does, here (ADR-0055).
	 */
	visible?: boolean
	onVisibleChange?: (next: boolean) => void
	disabled?: boolean
}

/**
 * The page editor's "Page settings" menu (ADR-0041): the switches you rarely
 * touch, so the top bar keeps only the status and its button. Presentational — the
 * builder owns the state and the draft write (ADR-0007).
 */
export function PageSettingsMenu({
	chrome,
	onChromeChange,
	onChangeTemplate,
	onCopyLink,
	addressHref,
	visible,
	onVisibleChange,
	disabled,
}: PageSettingsMenuProps) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="outline" size="lg" className="shrink-0" disabled={disabled} data-testid="page-settings-menu">
					<Settings2 className="size-4" aria-hidden="true" />
					Page settings
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-72">
				<DropdownMenuLabel>Page settings</DropdownMenuLabel>
				{visible !== undefined && onVisibleChange && (
					<DropdownMenuCheckboxItem
						checked={visible}
						onCheckedChange={(next) => onVisibleChange(Boolean(next))}
						onSelect={(event) => event.preventDefault()}
						data-testid="storefront-enable-toggle"
						className="items-start"
					>
						<span className="flex flex-col gap-0.5">
							<span className="flex items-center gap-2 font-medium">
								<Eye className="size-4 text-muted-foreground" aria-hidden="true" />
								Show to visitors
							</span>
							<span className="text-xs text-muted-foreground">Turn off to keep the page hidden while you work on it.</span>
						</span>
					</DropdownMenuCheckboxItem>
				)}
				<DropdownMenuCheckboxItem
					checked={chrome === 'app'}
					onCheckedChange={(next) => onChromeChange(next ? 'app' : 'standalone')}
					onSelect={(event) => event.preventDefault()}
					data-testid="page-chrome-toggle"
					className="items-start"
				>
					<span className="flex flex-col gap-0.5">
						<span className="flex items-center gap-2 font-medium">
							<AppWindow className="size-4 text-muted-foreground" aria-hidden="true" />
							Show site header and footer
						</span>
						<span className="text-xs text-muted-foreground">Turn off for a stand-alone page, such as a landing page.</span>
					</span>
				</DropdownMenuCheckboxItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={onChangeTemplate} data-testid="storefront-change-template">
					<Palette aria-hidden="true" />
					Change template
				</DropdownMenuItem>
				{onCopyLink && (
					<DropdownMenuItem onSelect={onCopyLink} data-testid="page-settings-copy-link">
						<Copy aria-hidden="true" />
						Copy page link
					</DropdownMenuItem>
				)}
				{addressHref && (
					<DropdownMenuItem asChild data-testid="page-settings-address">
						<a href={addressHref}>
							<AtSign aria-hidden="true" />
							Web address and Nostr address
						</a>
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	)
}
