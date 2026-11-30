/**
 * platform/web/layout/AccountMenu.tsx — the AppBar's one account surface.
 *
 * A single auth-aware dropdown (`ui/primitives/dropdown-menu.tsx`) mounted in the bar's account slot. It
 * subsumes the legacy header's account cluster (dashboard, profile, sign-out, cart, wallet, currency)
 * with one trigger and one menu, at every width — the small-screen gating that hid the wallet, dashboard and
 * sign-out on phones (the deleted `Header.tsx`) is gone, because a dropdown works at any size.
 *
 * - **Signed out** the trigger is the sign-in action itself: a one-item menu would only add a press before
 *   the login dialog, which is the only thing it can offer.
 * - **Signed in** it holds the identity header (avatar, npub, how the session is signed in), profile, wallet,
 *   the seller door (ADR-0049 §6: "Become a seller" or "Seller dashboard"), the buyer entries that left the
 *   dashboard (Your Purchases, Messages, Preferences), cart (with its item count), the currency submenu and
 *   sign-out.
 * - **Currency** is a submenu over `CURRENCIES`, checked against `uiStore.selectedCurrency` and writing
 *   through `uiActions.setCurrency` — the same setter and persistence the standalone currency dropdown used.
 * - **Wallet** opens the Coco wallet panel (`CocoWalletPanelHost`). The panel is NOT embedded in the menu
 *   content: a Radix menu content is `role="menu"` with roving focus and printable-key typeahead on its root,
 *   so a panel with real `<Input>`s inside it cannot be typed in (the first letter matching an item moves
 *   focus out of the field) and its portalled dialogs fight the menu's focus scope. Instead the item opens
 *   the unchanged host in a `Popover` anchored to this same trigger — the pattern the legacy header used —
 *   so the wallet stays one click deep from the account menu without losing a working surface.
 *
 * Styling is the widget role vocabulary (`bg-surface-raised`, `text-text-high`, `border-border-default`,
 * `bg-fill-ink`/`text-on-fill-ink` for the highlight), not the primitive's shadcn defaults: the token classes
 * are merged after the defaults, so `.arena-chrome`'s token rebinding styles the menu in both chromes.
 *
 * The auth read is the machine's, not a second store: `authStore` is the `@tanstack/store` mirror of
 * `sdk/core/auth`'s machine (registered through `authBinding`), so `signerType` and `user` are the same values
 * every other auth consumer sees.
 */

import { Link } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import {
	ArrowLeft,
	Bell,
	Coins,
	LayoutDashboard,
	ListChecks,
	Loader2,
	LogOut,
	MessagesSquare,
	PackageCheck,
	Receipt,
	ShieldCheck,
	ShoppingBag,
	SlidersHorizontal,
	User,
	Wallet,
	X,
} from 'lucide-react'
import { nip19 } from 'nostr-tools'
import { lazy, Suspense, useRef, useState, type FC, type ReactNode } from 'react'
import { CURRENCIES } from '@sdk/config/constants'
import type { AuthSignerType } from '@sdk/core/auth'
import { useAmIAdmin } from '@platform/web/app-settings/appSettingsQuery'
import { uiActions, uiStore, type SupportedCurrency } from '@platform/web/app/uiStore'
import { authActions, authStore } from '@platform/web/auth/authStore'
import { cartStore } from '@platform/web/cart/cartStore'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { appNotificationsBinding, appUnseenCounts } from '@platform/web/notifications'
import { NotificationsView } from '@platform/web/notifications/NotificationsView'

import { AvatarHost } from '@platform/web/profiles/userCardHosts'
import { useAmISeller } from '@platform/web/seller/sellerQuery'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from '@ui/primitives/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@ui/primitives/popover'
import { cn } from '@ui/utils/cn'

// The wallet panel (Cashu, Lightning tools, QR codes) is its own chunk, fetched when the
// panel first opens (ADR-0037).
const CocoWalletPanelHost = lazy(() => import('@platform/web/wallet/CocoWalletPanelHost').then((m) => ({ default: m.CocoWalletPanelHost })))

// The history glance rides the same wallet chunk: it reads the cashu store the panel host initializes.
const WalletRecentActivityHost = lazy(() =>
	import('@platform/web/wallet/WalletRecentActivityHost').then((m) => ({ default: m.WalletRecentActivityHost })),
)

// ---------------------------------------------------------------------------
// Presentation vocabulary
// ---------------------------------------------------------------------------

/**
 * The Arena token *scope* (`styles/arena-chrome.css`, imported globally). The menu is portalled to
 * `<body>`, outside the layout's `.arena-chrome` wrapper, so without this class the content inherits
 * the light token defaults and opens light under a bar that is Arena-dark. It rebinds the tokens the
 * menu already uses — it is not a second set of values, and nothing here copies a colour.
 */
const ARENA_SCOPE = 'arena-chrome'

/** The menu surface, in widget tokens (the primitive's shadcn skin is merged before these). */
const CONTENT_CLASS = cn(ARENA_SCOPE, 'w-64 min-w-0 border border-border-default bg-surface-raised p-1 text-text-high shadow-xl')

/**
 * The menu surface while the notifications panel is open: the cart drawer's widths (`CartSheetContent`:
 * full width on phones, then 85vw / 55vw / 35vw), and every pixel of height Radix reports as available below
 * the trigger. The content stops scrolling as a whole; the feed scrolls inside it, between the back row and
 * "See all".
 */
const NOTIFICATIONS_CONTENT_CLASS =
	'flex h-(--radix-dropdown-menu-content-available-height) w-[100vw] flex-col overflow-hidden sm:w-[85vw] md:w-[55vw] xl:w-[35vw]'

/** One row: the token highlight instead of the primitive's `accent`. */
const ITEM_CLASS =
	'cursor-pointer rounded-md px-2 py-2 text-sm text-text-high focus:bg-fill-ink focus:text-on-fill-ink data-[highlighted]:bg-fill-ink data-[highlighted]:text-on-fill-ink'

const SUB_TRIGGER_CLASS = cn(ITEM_CLASS, 'data-[state=open]:bg-fill-ink data-[state=open]:text-on-fill-ink [&>svg]:ml-auto [&>svg]:size-4')

const SUB_CONTENT_CLASS = cn(ARENA_SCOPE, 'w-32 border border-border-default bg-surface-raised p-1 text-text-high shadow-xl')

/**
 * The separator: `border-strong`, not `border-default`. Inside the Arena scope the default hairline
 * sits a step above the surface and reads as no line at all between two groups of rows; the strong
 * line is the same token pair at a value the dark surface can show, and the light chrome keeps the
 * same relationship one step darker. Both are widget role tokens — no colour is written here.
 */
const SEPARATOR_CLASS = 'bg-border-strong'

/** Icon size inside a row (the primitive sizes bare `<svg>` to 4, the token colour is set here). */
const ICON_CLASS = 'size-4 shrink-0 text-text-mid'

/** The panel's close control, matching the cart drawer's X (`SheetContent`): faded until hovered or focused. */
const CLOSE_CLASS =
	'mr-1 shrink-0 cursor-pointer rounded-xs p-2 text-text-high opacity-70 transition-opacity hover:opacity-100 focus:opacity-100 data-[highlighted]:bg-transparent data-[highlighted]:opacity-100 focus:ring-2 focus:ring-focus'

/** How each lane reads in the identity header. The machine reports the lane; the copy is the UI's. */
const SIGNER_TYPE_LABELS: Record<AuthSignerType, string> = {
	extension: 'Browser extension',
	nsec: 'Private key',
	ncryptsec: 'Encrypted private key',
	bunker: 'Remote signer',
}

/** `npub1…`, shortened for the identity header. A malformed pubkey is shown as-is rather than crashing. */
function shortenedNpub(pubkey: string): string {
	try {
		const npub = nip19.npubEncode(pubkey)
		return `${npub.slice(0, 10)}…${npub.slice(-6)}`
	} catch {
		return pubkey
	}
}

/** A small count pill on a row (cart items, unseen notifications). Renders nothing at zero. */
function RowCount({ count }: { count: number }): ReactNode {
	if (count <= 0) return null
	return (
		<span className="ml-auto rounded-full bg-fill-ink px-2 py-0.5 text-xs font-semibold text-on-fill-ink">
			{count > 99 ? '99+' : count}
		</span>
	)
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface AccountMenuProps {
	/** Extra classes for the trigger wrapper. The bar mounts it with none. */
	className?: string
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const AccountMenu: FC<AccountMenuProps> = ({ className }) => {
	const { isAuthenticated, isAuthenticating, user, signerType } = useStore(authStore)
	const { selectedCurrency } = useStore(uiStore)
	const { cart } = useStore(cartStore)
	const ledgerCounts = useStore(appNotificationsBinding.store, (snapshot) => snapshot.ledger.counts)
	const { unseenTotal } = appUnseenCounts(ledgerCounts)
	// The seller door (ADR-0049 §6): the flag names the destination, the account
	// menu is where a buyer becomes a seller or returns to selling.
	const { data: config } = useConfigQuery()
	const { amISeller } = useAmISeller(config?.appPublicKey)
	// The admin console's door (ADR-0049 §3): the same role read the console
	// gate uses, so a non-admin is never shown a row the gate would bounce.
	const { amIAdmin, isLoading: isLoadingAdmin } = useAmIAdmin(config?.appPublicKey)

	/**
	 * The wallet panel is its own surface (a popover on this trigger), not a menu body — see the file header.
	 * Local state only; nothing else reads it.
	 */
	const [walletOpen, setWalletOpen] = useState(false)
	/**
	 * Whether the menu is open. Controlled so the notifications panel can close it on a row link, which a Radix
	 * menu does not do for a plain anchor; closing also returns the panel to its root.
	 */
	const [menuOpen, setMenuOpen] = useState(false)
	/**
	 * Which panel the menu content shows: its root rows, or the notifications panel in place (ADR-0049 §8).
	 * Selecting Notifications swaps the content without closing the menu; a back control returns. Rendering the
	 * panel inside the same `DropdownMenuContent` keeps it in the anchored position and makes real navigation
	 * away from the root close the menu as usual.
	 */
	const [panel, setPanel] = useState<'root' | 'notifications'>('root')
	/**
	 * Opening the panel straight from the item's `onSelect` lost it: the menu then closed and returned focus
	 * to its trigger, which sits outside the just-opened popover, so the popover's focus-outside dismissal
	 * shut it in the same tick (the "Wallet" item did nothing). The item now only marks the intent; the panel
	 * opens once the menu has finished closing, in place of the menu's focus return.
	 */
	const walletRequested = useRef(false)
	/**
	 * The panel's own focus contract. Radix has no `PopoverTrigger` here — the panel is opened from a menu
	 * item — so the contract lives in these refs instead: the trigger the panel is anchored to (where focus
	 * returns when the panel closes itself), and whether that close came from a press outside it (in which
	 * case focus stays where the user put it).
	 */
	const triggerRef = useRef<HTMLButtonElement>(null)
	const dismissedByPressRef = useRef(false)

	const totalItems = Object.values(cart.products).reduce((total, product) => total + product.amount, 0)
	const pubkey = user?.pubkey ?? null

	const triggerClassName = cn(
		'inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border-default bg-surface-raised text-text-high transition-colors hover:bg-fill-ink hover:text-on-fill-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus',
		className,
	)

	if (isAuthenticating) {
		return (
			<button
				type="button"
				disabled
				data-testid="auth-loading"
				aria-label="Signing in"
				aria-busy="true"
				className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border-default bg-surface-raised text-text-high"
			>
				<Loader2 className="size-4 animate-spin" aria-hidden />
			</button>
		)
	}

	/**
	 * Signed out there is exactly one destination: the login dialog. A dropdown
	 * whose only row repeats that press would make the visitor choose the same
	 * thing twice, so the trigger opens the dialog directly.
	 */
	if (!isAuthenticated || !pubkey) {
		return (
			<button
				type="button"
				data-testid="account-menu-trigger"
				data-slot="account-menu-trigger"
				aria-label="Sign in"
				className={triggerClassName}
				onClick={() => uiActions.openDialog('login')}
			>
				<User className="size-5" aria-hidden />
			</button>
		)
	}

	const trigger = (
		<button
			ref={triggerRef}
			type="button"
			data-testid="account-menu-trigger"
			data-slot="account-menu-trigger"
			aria-label="Account menu"
			className={triggerClassName}
		>
			<AvatarHost pubkey={pubkey} className="h-6 w-6" />
		</button>
	)

	return (
		<Popover open={walletOpen} onOpenChange={setWalletOpen}>
			<DropdownMenu
				open={menuOpen}
				onOpenChange={(open) => {
					setMenuOpen(open)
					if (!open) setPanel('root')
				}}
			>
				<PopoverAnchor
					data-slot="account-menu-anchor"
					className="inline-flex"
					// Opening the account menu closes the wallet panel, so the two surfaces never co-render.
					onPointerDown={() => setWalletOpen(false)}
				>
					<DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
				</PopoverAnchor>

				<DropdownMenuContent
					data-testid="account-menu-content"
					align="end"
					sideOffset={8}
					className={cn(CONTENT_CLASS, panel === 'notifications' && isAuthenticated && NOTIFICATIONS_CONTENT_CLASS)}
					onCloseAutoFocus={(event) => {
						if (!walletRequested.current) return
						walletRequested.current = false
						event.preventDefault()
						setWalletOpen(true)
					}}
				>
					{panel === 'notifications' ? (
						/* The notifications panel, in place of the root rows and in the same anchored position
						   (ADR-0049 §8). It is a list of rows — links and buttons, no inputs — so it stays in
						   the menu content; a back control returns to the root panel, and "See all" leaves for
						   the screen. */
						<div
							data-testid="notifications-panel"
							className="flex min-h-0 flex-1 flex-col"
							// A row is a real link; following one is an engagement, so the menu closes. The Clear
							// buttons are not anchors, so clearing stays in place.
							onClick={(event) => {
								if (event.target instanceof Element && event.target.closest('a[href]')) setMenuOpen(false)
							}}
						>
							<div className="flex shrink-0 items-center gap-1">
								<DropdownMenuItem
									data-testid="notifications-back"
									className={cn(ITEM_CLASS, 'min-w-0 flex-1')}
									onSelect={(event) => {
										event.preventDefault()
										setPanel('root')
									}}
								>
									<ArrowLeft className={ICON_CLASS} aria-hidden />
									<span>Notifications</span>
									<RowCount count={unseenTotal} />
								</DropdownMenuItem>
								{/* The cart drawer's close control: a faded X at the top right. Selecting a menu item
								    closes the menu through `onOpenChange`, which also resets the panel to the root. */}
								<DropdownMenuItem data-testid="notifications-close" aria-label="Close" className={CLOSE_CLASS}>
									<X className="size-4" aria-hidden />
								</DropdownMenuItem>
							</div>
							<div data-testid="notifications-panel-scroll" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1 pb-1">
								<NotificationsView depth="panel" className="flex-1" />
							</div>
							<DropdownMenuItem asChild className={cn(ITEM_CLASS, 'justify-center font-semibold')}>
								<Link to="/notifications" data-testid="notifications-see-all">
									See all
								</Link>
							</DropdownMenuItem>
						</div>
					) : (
						<>
							{/* Identity: who, and how the session is signed in. */}
							<DropdownMenuLabel className="flex items-center gap-2 px-2 py-2">
								<AvatarHost pubkey={pubkey} className="h-8 w-8 shrink-0" />
								<span className="min-w-0">
									<span className="block truncate text-sm font-semibold text-text-high">{shortenedNpub(pubkey)}</span>
									<span className="block truncate text-xs text-text-mid">{signerType ? SIGNER_TYPE_LABELS[signerType] : 'Signed in'}</span>
								</span>
							</DropdownMenuLabel>
							<DropdownMenuSeparator className={SEPARATOR_CLASS} />

							<DropdownMenuItem asChild className={ITEM_CLASS}>
								<Link to="/profile/$profileId" params={{ profileId: pubkey }} data-testid="profile-button">
									<User className={ICON_CLASS} aria-hidden />
									<span>Profile</span>
								</Link>
							</DropdownMenuItem>

							{/*
							 * Invites and causes are the seller's own pages (ADR-0042): they
							 * live in the seller experience's ACCOUNT section, beside the
							 * rest of the workspace, and they are not buyer entries. A buyer
							 * reaches this menu without the seller flag, so a link from here
							 * would only bounce them to the onboarding door.
							 */}

							<DropdownMenuItem
								data-testid="wallet-button"
								className={ITEM_CLASS}
								onSelect={() => {
									walletRequested.current = true
								}}
							>
								<Wallet className={ICON_CLASS} aria-hidden />
								<span>Wallet</span>
							</DropdownMenuItem>

							{/* The seller door (ADR-0049 §6): "Become a seller" without the
							    flag, "Seller dashboard" with it. The legacy dashboard-button
							    marker rides on the label so existing instrumentation holds. */}
							<DropdownMenuItem asChild className={ITEM_CLASS}>
								<Link to={amISeller ? '/dashboard' : '/dashboard/onboarding'} data-testid="seller-door">
									<LayoutDashboard className={ICON_CLASS} aria-hidden />
									<span data-testid="dashboard-button">{amISeller ? 'Seller dashboard' : 'Become a seller'}</span>
									<RowCount count={unseenTotal} />
								</Link>
							</DropdownMenuItem>

							{/* The admin console's door (ADR-0049 §3), beside the seller
							    door: both are consoles an account may hold. Hidden while
							    the role read is in flight, and for every non-admin, so the
							    row never appears before the answer does. */}
							{amIAdmin && !isLoadingAdmin && (
								<DropdownMenuItem asChild className={ITEM_CLASS}>
									<Link to="/admin" data-testid="admin-dashboard-button">
										<ShieldCheck className={ICON_CLASS} aria-hidden />
										<span>Admin dashboard</span>
									</Link>
								</DropdownMenuItem>
							)}

							{/* The buyer's control surface: the screens that left the dashboard
							    (ADR-0049 §6) are reached from here. */}
							<DropdownMenuItem asChild className={ITEM_CLASS}>
								<Link to="/purchases" data-testid="purchases-button">
									<PackageCheck className={ICON_CLASS} aria-hidden />
									<span>Your Purchases</span>
								</Link>
							</DropdownMenuItem>

							{/* Bids: the other personal screen that left the browse panel
							    (ADR-0049 §3, §6); the account menu is now its only home. */}
							<DropdownMenuItem asChild className={ITEM_CLASS}>
								<Link to="/bids" data-testid="bids-button">
									<Receipt className={ICON_CLASS} aria-hidden />
									<span>Bids</span>
								</Link>
							</DropdownMenuItem>

							{/* Notifications (ADR-0049 item 6): selecting it swaps this menu's content for the
							    notifications panel in place — it does not close the menu and does not navigate.
							    The pill is the ledger's own total, not a counter of this row's making. */}
							<DropdownMenuItem
								data-testid="notifications-button"
								className={ITEM_CLASS}
								onSelect={(event) => {
									event.preventDefault()
									setPanel('notifications')
								}}
							>
								<Bell className={ICON_CLASS} aria-hidden />
								<span>Notifications</span>
								<RowCount count={unseenTotal} />
							</DropdownMenuItem>

							{/* My Lists (D8): the row leaves for the `/lists` screen — the shelf itself,
							    not a panel inside the menu. Available to any signed-in user: keeping a
							    list is not a gated act. */}
							<DropdownMenuItem asChild className={ITEM_CLASS}>
								<Link to="/lists" data-testid="lists-button" onClick={() => setMenuOpen(false)}>
									<ListChecks className={ICON_CLASS} aria-hidden />
									<span>My Lists</span>
								</Link>
							</DropdownMenuItem>

							<DropdownMenuItem asChild className={ITEM_CLASS}>
								<Link to="/messages" data-testid="messages-button">
									<MessagesSquare className={ICON_CLASS} aria-hidden />
									<span>Messages</span>
								</Link>
							</DropdownMenuItem>

							<DropdownMenuItem asChild className={ITEM_CLASS}>
								<Link to="/preferences" data-testid="preferences-button">
									<SlidersHorizontal className={ICON_CLASS} aria-hidden />
									<span>Preferences</span>
								</Link>
							</DropdownMenuItem>

							<DropdownMenuItem data-testid="cart-button" className={ITEM_CLASS} onSelect={() => uiActions.openDrawer('cart')}>
								<ShoppingBag className={ICON_CLASS} aria-hidden />
								<span>Cart</span>
								<RowCount count={totalItems} />
							</DropdownMenuItem>

							<DropdownMenuSub>
								<DropdownMenuSubTrigger className={SUB_TRIGGER_CLASS}>
									<Coins className={ICON_CLASS} aria-hidden />
									<span>Currency</span>
									<span className="ml-auto text-xs text-text-mid">{selectedCurrency}</span>
								</DropdownMenuSubTrigger>
								<DropdownMenuSubContent className={SUB_CONTENT_CLASS}>
									<DropdownMenuRadioGroup
										value={selectedCurrency}
										onValueChange={(value) => uiActions.setCurrency(value as SupportedCurrency)}
									>
										{CURRENCIES.map((currency) => (
											<DropdownMenuRadioItem
												key={currency}
												value={currency}
												data-testid={`currency-option-${currency}`}
												className={cn(ITEM_CLASS, 'pl-8')}
											>
												{currency}
											</DropdownMenuRadioItem>
										))}
									</DropdownMenuRadioGroup>
								</DropdownMenuSubContent>
							</DropdownMenuSub>

							<DropdownMenuSeparator className={SEPARATOR_CLASS} />

							<DropdownMenuItem
								data-testid="logout-button"
								className={cn(ITEM_CLASS, 'text-text-high')}
								onSelect={() => authActions.logout()}
							>
								<LogOut className={ICON_CLASS} aria-hidden />
								<span>Sign out</span>
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>

			<PopoverContent
				data-testid="wallet-panel"
				aria-label="Wallet"
				align="end"
				sideOffset={8}
				// The panel is portalled too, so it carries the same scope as the menu it opens from.
				className={cn(
					ARENA_SCOPE,
					'w-[calc(100vw-2rem)] rounded-3xl border border-border-default bg-surface-raised p-5 text-text-high shadow-2xl md:w-[400px]',
				)}
				// The panel dismisses on Escape and on a press outside it, never on focus arriving elsewhere.
				onFocusOutside={(event) => event.preventDefault()}
				onInteractOutside={(event) => {
					if (!event.defaultPrevented) dismissedByPressRef.current = true
				}}
				onCloseAutoFocus={(event) => {
					event.preventDefault()
					if (!dismissedByPressRef.current) triggerRef.current?.focus()
					dismissedByPressRef.current = false
				}}
			>
				<Suspense fallback={null}>
					<CocoWalletPanelHost />
					{/* The glance depth of the wallet's transaction history (ADR-0049 §8):
					    the same read as the /wallet screen, capped, with "See all" as the
					    exit to the screen. Inside the same Suspense so it rides the wallet
					    chunk, not the menu's. */}
					<WalletRecentActivityHost onNavigate={() => setWalletOpen(false)} />
				</Suspense>
				<Link
					to="/wallet"
					data-testid="wallet-connect-nwc"
					onClick={() => setWalletOpen(false)}
					className="mt-4 flex w-full items-center justify-center rounded-md border border-border-default px-3 py-2 text-sm font-medium text-text-high hover:bg-fill-ink hover:text-on-fill-ink"
				>
					Connect NWC
				</Link>
			</PopoverContent>
		</Popover>
	)
}
