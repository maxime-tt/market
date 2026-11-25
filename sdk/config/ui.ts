/**
 * sdk/config/ui.ts — the app's UI state (drawers, dialogs, toasts, title, currency, NSFW visibility) and the
 * actions over it, on the generic state primitive.
 *
 * The state moved here from `src/lib/stores/ui.ts` and is one `createStateStore` instance; every action reads
 * or replaces it through `get`/`set`. The public surface the app already imports is unchanged — `UIState`,
 * `uiActions` and `useUI` keep every method and the same semantics — so a consumer sees no difference; only
 * the mechanism underneath is now shared rather than a hand-rolled `@tanstack/store` `Store`.
 *
 * This module holds no React and no `@tanstack/*`. Unlike the state modules rebuilt before it, `ui` has
 * consumers that need a `@tanstack/store`-shaped object — 15 components read it with `useStore(uiStore)` and
 * several call `uiStore.setState(...)` / read `uiStore.state` directly — so the `Store`-shaped adapter lives
 * in `src/lib/stores/ui.ts`, not here.
 *
 * This is app state, not nostr-derived state: it is not synced from a query and is written by the UI itself
 * (a settings toggle, opening a drawer), so per the owner's ruling it does NOT automatically get a reactive
 * binding in `platform/web/config/`. A binding is added only if a future consumer needs cross-tree reactivity;
 * the two browser-only preferences it reads/writes (`selectedCurrency`, `showNSFWContent`) already persist
 * through `localStorage` inline, exactly as before.
 */
import { createStateStore } from '../core/state'
import type { StateStore } from '../core/state'
import { CURRENCIES } from './constants'

// Define types for different UI elements
export type DrawerType = 'cart' | 'createProduct' | 'createAuction' | 'createCollection' | 'conversation' | 'add-to-list'
export type DialogType =
	| 'login'
	| 'signup'
	| 'checkout'
	| 'product-details'
	| 'scan-qr'
	| 'v4v-setup'
	| 'terms'
	| 'nsfw-confirmation'
	| 'list-editor'
export type ToastType = 'success' | 'error' | 'warning' | 'info'
export type SupportedCurrency = (typeof CURRENCIES)[number]

// Toast notification structure
export interface Toast {
	id: string
	type: ToastType
	message: string
	duration?: number
}

// Navigation state type
export type NavigationState = {
	productSourcePath: string | null
	originalResultsPath: string | null // Track the first/original results page
}

// Dashboard header action structure
export interface DashboardHeaderAction {
	label: string
	onClick: () => void
}

/** One list as the `list-editor` dialog loads it for editing. Mirrors the read model's fields. */
export interface ListEditorTarget {
	/** The random `d` (D2). */
	listId: string
	title: string
	description: string
	image: string
	visibility: 'public' | 'private'
	items: string[]
	/** `created_at` of the loaded version, so the update can refuse to clobber a newer one (R2). */
	createdAt: number
}

/**
 * The `list-editor` dialog's parameter. It rides the existing dialog callback channel
 * (`openDialog(dialog, callback)` / `dialogCallbacks`), exactly like `scan-qr` and `v4v-setup`,
 * so no new mechanism is introduced for a parameterised dialog.
 */
export interface ListEditorDialogRequest {
	/** Present when editing an existing list; absent to create a new one. */
	target?: ListEditorTarget
	/** Items to seed a new list with (e.g. the coordinate the add-to-list drawer is acting on). */
	initialItems?: string[]
	/** Called after a successful save with the saved list's `d`. */
	onSaved?: (listId: string) => void
}

// UI State interface
export interface UIState {
	drawers: Record<DrawerType, boolean>
	dialogs: Record<DialogType, boolean>
	toasts: Toast[]
	activeElement?: string
	dialogCallbacks?: Partial<Record<DialogType, any>>
	dashboardTitle: string
	dashboardHeaderAction: DashboardHeaderAction | null
	/**
	 * Whether the navigation panel is open (ADR-0049 §4). One flag at two
	 * depths: on a compact viewport it is the `MobileMenu` overlay, on a wide
	 * viewport it is the inline panel. The bar's trigger toggles it — in the
	 * browse experience at every width, in the seller and admin experiences
	 * below `xl`. Off by default.
	 */
	mobileMenuOpen: boolean
	/**
	 * Whether the console's inline panel is folded away (ADR-0049 §4). The page
	 * builders fold it so the editor columns and the live preview get the whole
	 * width; the bar's Show/Hide menu control toggles it. It lives here rather
	 * than in the console chrome because the one bar owns that control, and the
	 * bar is the frame's, above the console. Off by default, and folded again on
	 * every route change.
	 */
	workspaceMenuOpen: boolean
	navigation: NavigationState
	selectedCurrency: SupportedCurrency
	conversationPubkey: string | null // Track which conversation to open
	/**
	 * The coordinate the "Add to list" drawer acts on, as `30402:<seller>:<d>` or
	 * `1440:<seller>:<d>`. Set by `openAddToList` (the `openConversation` pattern), cleared on
	 * close, so one parameterised drawer serves every detail surface.
	 */
	addToListCoordinate: string | null
	showNSFWContent: boolean // Whether to show NSFW/adult content
}

const getSelectedCurrency = (): SupportedCurrency => {
	const saved = typeof window !== 'undefined' ? localStorage.getItem('selectedCurrency') : null
	return saved && CURRENCIES.includes(saved as SupportedCurrency) ? (saved as SupportedCurrency) : 'USD'
}

const getShowNSFWContent = (): boolean => {
	if (typeof window === 'undefined') return false
	return localStorage.getItem('showNSFWContent') === 'true'
}

// Initial state
const initialState: UIState = {
	drawers: {
		cart: false,
		createProduct: false,
		createAuction: false,
		createCollection: false,
		conversation: false,
		'add-to-list': false,
	},
	conversationPubkey: null,
	addToListCoordinate: null,
	dialogs: {
		login: false,
		signup: false,
		checkout: false,
		'product-details': false,
		'scan-qr': false,
		'v4v-setup': false,
		terms: false,
		'nsfw-confirmation': false,
		'list-editor': false,
	},
	toasts: [],
	dialogCallbacks: {},
	dashboardTitle: 'DASHBOARD',
	dashboardHeaderAction: null,
	mobileMenuOpen: false,
	workspaceMenuOpen: false,
	navigation: {
		productSourcePath: null,
		originalResultsPath: null,
	},
	selectedCurrency: getSelectedCurrency(),
	showNSFWContent: getShowNSFWContent(),
}

/**
 * The UI state, on the generic primitive. Exposed so a host can bridge it to its own reactivity or seed it;
 * `src/lib/stores/ui.ts` keeps the `@tanstack/store`-shaped adapter consumers read with `useStore`. This
 * module holds no React and no `@tanstack/*`.
 */
export const uiState: StateStore<UIState> = createStateStore<UIState>({ initial: initialState })

// UI Actions
export const uiActions = {
	// Drawer actions
	openDrawer: (drawer: DrawerType) => {
		uiState.set((state) => ({
			...state,
			drawers: {
				...state.drawers,
				[drawer]: true,
			},
			activeElement: `drawer-${drawer}`,
		}))
	},

	closeDrawer: (drawer: DrawerType) => {
		uiState.set((state) => ({
			...state,
			drawers: {
				...state.drawers,
				[drawer]: false,
			},
			activeElement: state.activeElement === `drawer-${drawer}` ? undefined : state.activeElement,
		}))
	},

	toggleDrawer: (drawer: DrawerType) => {
		uiState.set((state) => ({
			...state,
			drawers: {
				...state.drawers,
				[drawer]: !state.drawers[drawer],
			},
			activeElement: state.drawers[drawer] ? undefined : `drawer-${drawer}`,
		}))
	},

	// Dialog actions
	openDialog: (dialog: DialogType, callback?: any) => {
		uiState.set((state) => ({
			...state,
			dialogs: {
				...state.dialogs,
				[dialog]: true,
			},
			dialogCallbacks: {
				...state.dialogCallbacks,
				[dialog]: callback,
			},
			activeElement: `dialog-${dialog}`,
		}))
	},

	closeDialog: (dialog: DialogType) => {
		uiState.set((state) => {
			const newCallbacks = { ...state.dialogCallbacks }
			delete newCallbacks[dialog]

			return {
				...state,
				dialogs: {
					...state.dialogs,
					[dialog]: false,
				},
				dialogCallbacks: newCallbacks,
				activeElement: state.activeElement === `dialog-${dialog}` ? undefined : state.activeElement,
			}
		})
	},

	toggleDialog: (dialog: DialogType) => {
		uiState.set((state) => ({
			...state,
			dialogs: {
				...state.dialogs,
				[dialog]: !state.dialogs[dialog],
			},
			activeElement: state.dialogs[dialog] ? undefined : `dialog-${dialog}`,
		}))
	},

	// Close all drawers and dialogs
	closeAll: () => {
		uiState.set((state) => {
			const drawersClosed = Object.keys(state.drawers).reduce(
				(acc, key) => {
					acc[key as DrawerType] = false
					return acc
				},
				{} as Record<DrawerType, boolean>,
			)

			const dialogsClosed = Object.keys(state.dialogs).reduce(
				(acc, key) => {
					acc[key as DialogType] = false
					return acc
				},
				{} as Record<DialogType, boolean>,
			)

			return {
				...state,
				drawers: drawersClosed,
				dialogs: dialogsClosed,
				activeElement: undefined,
			}
		})
	},

	// Toast actions
	addToast: (toast: Omit<Toast, 'id'>) => {
		const id = Math.random().toString(36).substring(2, 9)

		uiState.set((state) => ({
			...state,
			toasts: [...state.toasts, { ...toast, id }],
		}))

		// Auto-remove toast after duration (default: 5000ms)
		const duration = toast.duration || 5000
		setTimeout(() => {
			uiActions.removeToast(id)
		}, duration)

		return id
	},

	removeToast: (id: string) => {
		uiState.set((state) => ({
			...state,
			toasts: state.toasts.filter((toast) => toast.id !== id),
		}))
	},

	clearToasts: () => {
		uiState.set((state) => ({
			...state,
			toasts: [],
		}))
	},

	// Mobile menu actions
	openMobileMenu: () => {
		uiState.set((state) => ({
			...state,
			mobileMenuOpen: true,
			activeElement: 'mobile-menu',
		}))
	},

	closeMobileMenu: () => {
		uiState.set((state) => ({
			...state,
			mobileMenuOpen: false,
			activeElement: state.activeElement === 'mobile-menu' ? undefined : state.activeElement,
		}))
	},

	toggleMobileMenu: () => {
		uiState.set((state) => ({
			...state,
			mobileMenuOpen: !state.mobileMenuOpen,
			activeElement: state.mobileMenuOpen ? undefined : 'mobile-menu',
		}))
	},

	/**
	 * The console panel fold (ADR-0049 §4). The bar's control toggles it and the
	 * route change folds it back, so an editor always starts wide.
	 */
	toggleWorkspaceMenu: () => {
		uiState.set((state) => ({
			...state,
			workspaceMenuOpen: !state.workspaceMenuOpen,
		}))
	},

	setWorkspaceMenuOpen: (open: boolean) => {
		uiState.set((state) => ({
			...state,
			workspaceMenuOpen: open,
		}))
	},

	// Dashboard title action
	setDashboardTitle: (title: string) => {
		uiState.set((state) => ({
			...state,
			dashboardTitle: title,
		}))
	},

	// Dashboard header action
	setDashboardHeaderAction: (action: DashboardHeaderAction | null) => {
		uiState.set((state) => ({
			...state,
			dashboardHeaderAction: action,
		}))
	},

	clearDashboardHeaderAction: () => {
		uiState.set((state) => ({
			...state,
			dashboardHeaderAction: null,
		}))
	},

	// Navigation actions
	setProductSourcePath: (path: string | null) => {
		uiState.set((state) => ({
			...state,
			navigation: {
				...state.navigation,
				productSourcePath: path,
				// Only set originalResultsPath if it's not already set and we're setting a new path
				originalResultsPath: state.navigation.originalResultsPath || path,
			},
		}))
	},

	setCollectionSourcePath: (path: string | null) => {
		uiState.set((state) => ({
			...state,
			navigation: {
				...state.navigation,
				collectionSourcePath: path,
				// Only set originalResultsPath if it's not already set and we're setting a new path
				originalResultsPath: state.navigation.originalResultsPath || path,
			},
		}))
	},

	clearProductNavigation: () => {
		uiState.set((state) => ({
			...state,
			navigation: {
				productSourcePath: null,
				originalResultsPath: null,
			},
		}))
	},

	// Currency actions
	setCurrency: (currency: SupportedCurrency) => {
		if (typeof window !== 'undefined') {
			localStorage.setItem('selectedCurrency', currency)
		}

		uiState.set((state) => ({
			...state,
			selectedCurrency: currency,
		}))
	},

	// Conversation actions
	openConversation: (pubkey: string) => {
		uiState.set((state) => ({
			...state,
			conversationPubkey: pubkey,
			drawers: {
				...state.drawers,
				conversation: true,
			},
			activeElement: 'drawer-conversation',
		}))
	},

	closeConversation: () => {
		uiState.set((state) => ({
			...state,
			conversationPubkey: null,
			drawers: {
				...state.drawers,
				conversation: false,
			},
			activeElement: state.activeElement === 'drawer-conversation' ? undefined : state.activeElement,
		}))
	},

	// Add-to-list drawer (D7). Parameterised exactly like `openConversation`: the coordinate is a
	// store field, so a detail surface opens the drawer with the address it is showing.
	openAddToList: (coordinate: string) => {
		uiState.set((state) => ({
			...state,
			addToListCoordinate: coordinate,
			drawers: {
				...state.drawers,
				'add-to-list': true,
			},
			activeElement: 'drawer-add-to-list',
		}))
	},

	closeAddToList: () => {
		uiState.set((state) => ({
			...state,
			addToListCoordinate: null,
			drawers: {
				...state.drawers,
				'add-to-list': false,
			},
			activeElement: state.activeElement === 'drawer-add-to-list' ? undefined : state.activeElement,
		}))
	},

	/** Open the list editor (D7: a dialog). The target/onSaved ride the dialog callback channel. */
	openListEditor: (request: ListEditorDialogRequest = {}) => {
		uiActions.openDialog('list-editor', request)
	},

	// NSFW content actions
	enableNSFWContent: () => {
		if (typeof window !== 'undefined') {
			localStorage.setItem('showNSFWContent', 'true')
		}
		uiState.set((state) => ({
			...state,
			showNSFWContent: true,
			dialogs: {
				...state.dialogs,
				'nsfw-confirmation': false,
			},
		}))
	},

	disableNSFWContent: () => {
		if (typeof window !== 'undefined') {
			localStorage.setItem('showNSFWContent', 'false')
		}
		uiState.set((state) => ({
			...state,
			showNSFWContent: false,
		}))
	},

	openNSFWConfirmation: () => {
		uiState.set((state) => ({
			...state,
			dialogs: {
				...state.dialogs,
				'nsfw-confirmation': true,
			},
		}))
	},
}

/**
 * Non-reactive accessor: the current UI state merged with the actions. Kept for parity with the source
 * module; no consumer reads it today.
 */
export const useUI = () => {
	return {
		...uiState.get(),
		...uiActions,
	}
}
