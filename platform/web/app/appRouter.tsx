import type { QueryClient } from '@tanstack/react-query'
import { createRouter, type RouterHistory } from '@tanstack/react-router'
import { routeTree } from '@platform/web/routeTree.gen'
import type { AppRouterContext } from '@platform/web/router-utils'

function DefaultPending() {
	return (
		<div className="flex-1 flex items-center justify-center py-20">
			<div className="flex flex-col items-center gap-4">
				<div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
				<p className="text-sm text-muted-foreground">Loading...</p>
			</div>
		</div>
	)
}

/**
 * The app router. The browser uses browser history; the server renders with a
 * memory history at the requested path (ADR-0048). Every other option is the
 * same, because the two renders must match.
 */
export function createAppRouter(queryClient: QueryClient, history?: RouterHistory) {
	return createRouter({
		routeTree,
		...(history ? { history, isServer: true } : {}),
		context: {
			queryClient,
		} as AppRouterContext,
		defaultPreload: 'intent',
		defaultPreloadStaleTime: 0,
		defaultPendingMs: 0,
		defaultPendingMinMs: 200,
		defaultPendingComponent: DefaultPending,
	})
}
