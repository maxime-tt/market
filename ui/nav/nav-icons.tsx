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
	HandHeart,
	Info,
	Link,
	ListChecks,
	Megaphone,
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
	UserPlus,
	Users,
	Wallet,
	Puzzle,
	ShieldCheck,
} from 'lucide-react'

/**
 * Line icons for the dashboard menu, keyed by nav path.
 *
 * The admin console (ADR-0022) shows these instead of the nav model's emoji.
 * The emoji stay in the model as data for the surfaces that still use them.
 */
export const DASHBOARD_NAV_ICONS: Readonly<Record<string, LucideIcon>> = {
	'/dashboard/home/sales': Banknote,
	'/messages': MessagesSquare,
	'/dashboard/home/messages': MessagesSquare,
	'/dashboard/home/notifications': Bell,
	'/dashboard/home/circular-economy': Recycle,
	'/dashboard/catalog/products': Package,
	'/dashboard/catalog/auctions': Gavel,
	'/bids': Receipt,
	'/dashboard/catalog/collections': FolderOpen,
	'/dashboard/catalog/lists': ListChecks,
	'/dashboard/catalog/migration-tool': ArrowRightLeft,
	'/dashboard/catalog/shipping-options': Truck,
	'/dashboard/account/vanity-url': Link,
	'/dashboard/account/nostr-address': AtSign,
	'/dashboard/account/profile': User,
	'/dashboard/catalog/storefront': Palette,
	'/dashboard/account/receiving-payments': HandCoins,
	'/dashboard/other/preferences': SlidersHorizontal,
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
	'/admin/lists': ListChecks,
	'/admin/plugins': Puzzle,
	'/admin/security': ShieldCheck,
	'/admin/tip-jar': HandHeart,
	'/dashboard/other/about': Info,
	'/dashboard/account/invites': UserPlus,
	'/dashboard/account/causes': Megaphone,
}

/** The icon for a nav path, with a neutral dot for any path added later without one. */
export function dashboardNavIcon(path: string): LucideIcon {
	return DASHBOARD_NAV_ICONS[path] ?? Circle
}
