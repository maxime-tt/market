import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
import {
	SettingsAccessDenied,
	SettingsLoadingSkeleton,
	SettingsMobileHeader,
	SettingsPageHeader,
} from '@ui/settings/operator-settings-views'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { INSTALLED_PLUGINS } from '@platform/extensions/workshop/catalog'
import { createFileRoute, Link } from '@tanstack/react-router'
import { Puzzle } from 'lucide-react'

export const Route = createFileRoute('/_admin-layout/admin/plugins')({
	component: PluginsComponent,
})

const header = {
	icon: Puzzle,
	title: 'Plugins',
	description: 'Optional add-ons this site runs. Find more in the Workshop.',
}

function PluginsComponent() {
	useDashboardTitle('Plugins')
	const { data: config } = useConfigQuery()
	const { amIOwner, amIAdmin, isLoading } = useUserRole(config?.appPublicKey)
	if (isLoading) return <SettingsLoadingSkeleton />
	if (!amIAdmin && !amIOwner) return <SettingsAccessDenied header={header} message="Only the owner and admins can manage plugins." />

	return (
		<div>
			<SettingsPageHeader {...header} />
			<div className="space-y-6 p-4 lg:p-8">
				<SettingsMobileHeader {...header} />
				{INSTALLED_PLUGINS.map((plugin) => (
					<Card key={plugin.id}>
						<CardHeader>
							<CardTitle>
								{plugin.name} <span className="font-mono text-xs text-text-mid">v{plugin.version}</span>
							</CardTitle>
							<CardDescription>{plugin.tagline}</CardDescription>
						</CardHeader>
						<CardContent className="flex flex-wrap gap-4 text-sm">
							{plugin.adminPath && (
								<Link to={plugin.adminPath} className="font-medium underline">
									Open
								</Link>
							)}
							<Link to="/workshop" search={{ item: plugin.id }} className="underline">
								Workshop page
							</Link>
						</CardContent>
					</Card>
				))}
				<p className="text-sm text-text-mid">
					Plugins add to this site; apps stand on their own. Browse both, or share your own, in the{' '}
					<Link to="/workshop" className="underline">
						Workshop
					</Link>
					.
				</p>
			</div>
		</div>
	)
}
