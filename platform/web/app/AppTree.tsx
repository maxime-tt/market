import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { RouterContextProvider, RouterProvider, type AnyRouter } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { ThemeMigrationWrapper } from '@ui/theme/theme-migration-wrapper'
import { UpdateAvailableDialog } from '@ui/shared/update-available-dialog'
import { WebUiProvider } from '@platform/web/WebUiProvider'
import { AppMonitors } from '@platform/web/app/AppMonitors'
import { AppOverlays } from '@platform/web/app/AppOverlays'
import { AppProviders } from '@platform/web/app/AppProviders'

/**
 * The booted app: providers, monitors, the router and the overlays.
 *
 * One component for both renders (ADR-0048): the browser mounts it from
 * `frontend.tsx`, and the server renders it for product and category pages
 * (`platform/web/ssr/renderAppPage.tsx`). Hydration only matches if both
 * sides render the same tree, so neither side builds its own.
 */
export function AppTree({
	queryClient,
	router,
	showUpdateDialog = false,
	onDismissUpdate = () => {},
	onReload = () => {},
}: {
	queryClient: QueryClient
	router: AnyRouter
	showUpdateDialog?: boolean
	onDismissUpdate?: () => void
	onReload?: () => void
}) {
	return (
		<StrictMode>
			<QueryClientProvider client={queryClient}>
				<WebUiProvider>
					{/* P0b (D3/D4 contract rev 2.3 V11): mount the theme scope ONCE at the
					    app shell so every route and overlay resolves the `.theme-new`
					    tokens. `contents` keeps the wrapper out of the layout box tree. */}
					<ThemeMigrationWrapper className="contents">
						<AppProviders>
							<AppMonitors />
							<RouterProvider router={router} />
							{/* Overlays sit outside RouterProvider so they survive navigation, but the
							    cart sheet renders router links, so give them the router context. */}
							<RouterContextProvider router={router}>
								<AppOverlays />
							</RouterContextProvider>
						</AppProviders>
						<UpdateAvailableDialog open={showUpdateDialog} onDismiss={onDismissUpdate} onReload={onReload} />
					</ThemeMigrationWrapper>
				</WebUiProvider>
			</QueryClientProvider>
		</StrictMode>
	)
}
