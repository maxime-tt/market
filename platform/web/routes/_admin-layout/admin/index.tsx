import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
import { DashboardIconTile } from '@ui/dashboard/dashboard-icon-tile'
import { ADMIN_NAV } from '@ui/nav/model'
import { dashboardNavIcon } from '@ui/nav/nav-icons'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { addedPluginIds } from '@sdk/config/plugins'
import { createFileRoute, Link } from '@tanstack/react-router'

/**
 * The admin console's landing page (`/admin`). It mirrors the seller console's
 * index (`platform/web/routes/_dashboard-layout/dashboard/index.tsx`): a card of
 * link tiles, here one per admin destination.
 *
 * The destinations come from `ADMIN_NAV` (ADR-0049 §3) — the same model the
 * console's sidebar renders — so paths and titles have one source of truth and
 * the tiles cannot drift from the panel beside them. Tiles keep ADR-0049's
 * `[SITE, APP SETTINGS]` order; `Routes` is `hiddenInSidebar` in the model, but
 * it is still a destination (reached from the foot of Pages), so it stays here.
 * The icons come from the same path → icon map the console's panel uses.
 */
export const Route = createFileRoute('/_admin-layout/admin/')({
	component: AdminInnerComponent,
})

/**
 * One line of copy per destination. The nav model carries paths, titles and
 * flags — not prose — so the tile descriptions are the one thing this page
 * keeps locally, keyed by the paths `ADMIN_NAV` lists.
 */
const ADMIN_TILE_DESCRIPTIONS: Readonly<Record<string, string>> = {
	'/admin/pages/home': "Edit the site's home page",
	'/admin/pages': 'Every page on your site',
	'/admin/app-miscelleneous': 'Miscellaneous app settings',
	'/admin/team': 'Manage administrators and editors',
	'/admin/relays': 'Review relay health and selection',
	'/admin/blacklists': 'Block products, tags or sellers',
	'/admin/lists': 'Manage your saved lists',
	'/admin/featured-items': 'Choose items featured on the site',
	'/admin/plugins': 'Add-ons from the Workshop',
	'/admin/security': 'Security check-up and fixes',
	'/admin/tip-jar': 'Tips, spends and credits',
	'/admin/fake-auctions': 'Fake-sats test lots on a schedule',
}

const ADMIN_TILES = ADMIN_NAV.flatMap((section) =>
	section.items.map((entry) => ({
		path: entry.path,
		title: entry.title,
		plugin: entry.plugin,
		icon: dashboardNavIcon(entry.path),
		description: ADMIN_TILE_DESCRIPTIONS[entry.path] ?? '',
	})),
)

function AdminInnerComponent() {
	useDashboardTitle('Admin')
	const { data: config } = useConfigQuery()
	// A plugin's page has a tile once the site adds that plugin (ADR-0060).
	const added = addedPluginIds(config?.appSettings)
	const tiles = ADMIN_TILES.filter((tile) => !tile.plugin || added.has(tile.plugin))

	return (
		<div className="space-y-6">
			<Card>
				<CardHeader>
					<CardTitle>Admin</CardTitle>
					<CardDescription>Manage this site's settings and content</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
						{tiles.map((tile) => (
							<Link key={tile.path} to={tile.path} data-testid="admin-index-tile">
								<Button variant="outline" className="justify-start py-4 rounded-2xl w-full h-auto normal-case tracking-normal">
									<div className="flex items-center gap-3">
										<DashboardIconTile icon={tile.icon} />
										<div className="text-left">
											<div className="font-semibold">{tile.title}</div>
											<div className="text-xs text-muted-foreground">{tile.description}</div>
										</div>
									</div>
								</Button>
							</Link>
						))}
					</div>
				</CardContent>
			</Card>
		</div>
	)
}
