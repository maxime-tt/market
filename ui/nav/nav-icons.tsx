import type { LucideIcon } from 'lucide-react'
import {
	Activity,
	ArrowRightLeft,
	AtSign,
	Ban,
	Banknote,
	Bell,
	Circle,
	FileText,
	House,
	FolderOpen,
	Gavel,
	HandCoins,
	Info,
	Link,
	MessagesSquare,
	Package,
	Palette,
	Receipt,
	Recycle,
	Route,
	Settings,
	ShoppingBag,
	SlidersHorizontal,
	Star,
	Truck,
	User,
	Users,
	Wallet,
} from 'lucide-react'

/**
 * Line icons for the dashboard menu, keyed by nav path.
 *
 * The admin console (ADR-0022) shows these instead of the nav model's emoji.
 * The emoji stay in the model as data for the surfaces that still use them.
 */
export const DASHBOARD_NAV_ICONS: Readonly<Record<string, LucideIcon>> = {
	'/dashboard/sales/sales': Banknote,
	'/messages': MessagesSquare,
	'/dashboard/messages': MessagesSquare,
	'/dashboard/notifications': Bell,
	'/dashboard/sales/circular-economy': Recycle,
	'/dashboard/products/products': Package,
	'/dashboard/products/auctions': Gavel,
	'/bids': Receipt,
	'/dashboard/products/collections': FolderOpen,
	'/dashboard/products/migration-tool': ArrowRightLeft,
	'/dashboard/products/shipping-options': Truck,
	'/dashboard/account/vanity-url': Link,
	'/dashboard/account/nostr-address': AtSign,
	'/dashboard/account/profile': User,
	'/dashboard/account/profile-page': Palette,
	'/dashboard/account/receiving-payments': HandCoins,
	'/dashboard/preferences': SlidersHorizontal,
	'/dashboard/profile': User,
	'/purchases': ShoppingBag,
	'/notifications': Bell,
	'/preferences': SlidersHorizontal,
	'/wallet': Wallet,
	'/admin/app-miscelleneous': Settings,
	'/admin/team': Users,
	'/admin/relays': Activity,
	'/admin/blacklists': Ban,
	'/admin/featured-items': Star,
	'/admin/routes': Route,
	'/admin/pages': FileText,
	'/admin/pages/home': House,
	'/dashboard/about': Info,
}

/** The icon for a nav path, with a neutral dot for any path added later without one. */
export function dashboardNavIcon(path: string): LucideIcon {
	return DASHBOARD_NAV_ICONS[path] ?? Circle
}
