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
import { BUILT_IN_PLUGINS } from '@platform/extensions/workshop/catalog'
import { useSitePlugins } from '@platform/web/workshop/useSitePlugins'
import { Button } from '@ui/wrappers/button'
import { toast } from 'sonner'
import { Link } from '@tanstack/react-router'
import { Puzzle } from 'lucide-react'

const header = {
	icon: Puzzle,
	title: 'Plugins',
	description: 'Optional add-ons for this shop. Add or remove them here or in the Workshop.',
}

export function PluginsScreen() {
	useDashboardTitle('Plugins')
	const { data: config } = useConfigQuery()
	const { amIOwner, amIAdmin, isLoading } = useUserRole(config?.appPublicKey)
	const site = useSitePlugins()
	if (isLoading || site.loading) return <SettingsLoadingSkeleton />
	if (!amIAdmin && !amIOwner) return <SettingsAccessDenied header={header} message="Only the owner and admins can manage plugins." />

	const toggle = (id: string, on: boolean, version?: string) =>
		site
			.setAdded(id, on, version)
			.then(() => toast.success(on ? 'Added. It is in your admin menu now.' : 'Removed.'))
			.catch((e: unknown) => toast.error(e instanceof Error ? e.message : 'Could not save'))

	return (
		<div>
			<SettingsPageHeader {...header} />
			<div className="space-y-6 p-4 lg:p-8">
				<SettingsMobileHeader {...header} />
				{BUILT_IN_PLUGINS.map((plugin) => {
					const added = site.added.has(plugin.id)
					const busy = site.busy === plugin.id
					return (
						<Card key={plugin.id}>
							<CardHeader>
								<CardTitle>
									{plugin.name} <span className="font-mono text-xs text-text-mid">v{plugin.version}</span>{' '}
									<span className="text-xs font-normal text-text-mid">{added ? '· On this shop' : '· Not added'}</span>
								</CardTitle>
								<CardDescription>{plugin.tagline}</CardDescription>
							</CardHeader>
							<CardContent className="flex flex-wrap items-center gap-4 text-sm">
								{added ? (
									<>
										{plugin.adminPath && (
											<Link to={plugin.adminPath} className="font-medium underline">
												Open
											</Link>
										)}
										<Button variant="outline" disabled={busy} onClick={() => void toggle(plugin.id, false)}>
											{busy ? 'Removing…' : 'Remove'}
										</Button>
									</>
								) : (
									<Button disabled={busy} onClick={() => void toggle(plugin.id, true, plugin.version)}>
										{busy ? 'Adding…' : 'Add to my shop'}
									</Button>
								)}
								<Link to="/workshop" search={{ item: plugin.id }} className="underline">
									Workshop page
								</Link>
							</CardContent>
						</Card>
					)
				})}
				<p className="text-sm text-text-mid">
					Plugins add to this shop; apps stand on their own. Browse both, find community listings, or share your own, in the{' '}
					<Link to="/workshop" className="underline">
						Workshop
					</Link>
					.
				</p>
			</div>
		</div>
	)
}
