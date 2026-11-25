import type { QueryClient } from '@tanstack/react-query'
import { useStore } from '@tanstack/react-store'
import { useEffect } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { readServedPage, ServedPageRoot } from './servedPage'
import { createQueryClient } from '@platform/web/queryClient'
import { createAppRouter } from '@platform/web/app/appRouter'
import { bootApp, bootStore } from '@platform/web/boot'
import { syncEventStoresToQueryClient } from '@platform/web/eventStoreQuerySync'
import { useServiceWorker } from '@platform/web/app/useServiceWorker'
import { AppTree } from '@platform/web/app/AppTree'
import { bindSeededEvents, readSsrPayload, seedQueryClient, type SsrPayload } from '@platform/web/ssr/ssrPayload'
import { ndkActions } from '@platform/web/ndk/ndkStore'

if (process.env.NODE_ENV !== 'development') {
	console.log = () => {}
	console.debug = () => {}
	console.error = () => {}
	console.info = () => {}
}

// Create queryClient + router once at module level. Re-creating the
// router on every render would lose route state (TanStack Router stores
// match cache + pending nav on the instance).
const queryClient = createQueryClient()
syncEventStoresToQueryClient(queryClient)

const router = createAppRouter(queryClient)

/**
 * Root component. All of the boot heavy-lifting lives in `bootApp`
 * (see `src/lib/boot.ts`) — this component just kicks it off once on
 * mount and renders based on the resulting status.
 */
function App() {
	const { status, error } = useStore(bootStore)
	const { showUpdateDialog, dismissUpdate } = useServiceWorker()

	const handleReload = () => {
		window.location.reload()
	}

	useEffect(() => {
		// bootApp is idempotent — safe under StrictMode double-mount.
		bootApp(queryClient).catch(() => {
			// Error already surfaced via bootStore; swallow here so React
			// doesn't see an unhandled promise rejection.
		})
	}, [])

	// ADR-0048: after hydration (effects run once the server's HTML is adopted),
	// bind the server-seeded events to the browser's NDK so the buttons gated on
	// `event.ndk` turn on. Before hydration it would change the first render.
	useEffect(() => {
		if (status === 'ready' && ssrPayload) bindSeededEvents(queryClient, ssrPayload, ndkActions.getNDK() ?? undefined)
	}, [status])

	if (status === 'error') {
		return (
			<div className="flex justify-center items-center h-screen flex-col gap-2">
				<div className="text-red-500">Error: {error}</div>
				<button className="px-4 py-2 bg-blue-500 text-white rounded" onClick={() => window.location.reload()}>
					Retry
				</button>
			</div>
		)
	}

	if (status !== 'ready') {
		return <div className="flex justify-center items-center h-screen">Loading...</div>
	}

	return (
		<AppTree
			queryClient={queryClient}
			router={router}
			showUpdateDialog={showUpdateDialog}
			onDismissUpdate={dismissUpdate}
			onReload={handleReload}
		/>
	)
}

const elem = document.getElementById('root')!

/**
 * The served page, read before anything mounts.
 *
 * When the server answered with a page it composed, `#root` already holds that
 * page and `#__AR_PAGE__` names the coordinate it came from: the routing
 * decision is made, and the client's job is to keep the bytes and fill the
 * data-bound regions (`platform/web/servedPage.tsx`). When it is absent the
 * server sent the SPA shell and the app mounts exactly as before.
 */
const servedPage = readServedPage()

/**
 * A product or category page the server rendered with the app itself
 * (ADR-0048): `#root` holds the server's render of `<App />` and
 * `#__AR_SSR__` the data it used.
 */
const ssrPayload = servedPage ? null : readSsrPayload()

/**
 * Hydrate the server's render. The cache is seeded from the server's payload,
 * boot finishes (it waits only for `/api/config`, which the page preloads) and
 * the router resolves its matches, so the first client render is the server's
 * render: same data, same route, booted app. Until then the server's HTML is
 * the page. If boot fails the app mounts as before.
 */
async function hydrateServerRender(payload: SsrPayload) {
	seedQueryClient(queryClient, payload)
	try {
		await bootApp(queryClient)
		await router.load()
	} catch {
		createRoot(elem).render(<App />)
		return
	}
	// TanStack's `Matches` renders a `<Suspense>` on the client and a fragment on
	// the server unless the router is marked as hydrating server HTML. Marked,
	// both trees are the same (and its Transitioner skips the mount-time load,
	// which ran above). It stays set: unsetting it would remount the tree.
	;(router as unknown as { ssr?: { manifest: undefined } }).ssr = { manifest: undefined }
	const root = hydrateRoot(elem, <App />, {
		onRecoverableError: (error, info) => reportHydrationError(error, info.componentStack),
	})
	if (import.meta.hot)
		import.meta.hot.data.root = root
		// For tests: the page was hydrated, not mounted fresh.
	;(window as unknown as { __AR_SSR_HYDRATED__?: boolean }).__AR_SSR_HYDRATED__ = true
}

/** Hydration mismatches, kept where tests and people can see them (console.error is muted outside development). */
function reportHydrationError(error: unknown, componentStack?: string) {
	const message = error instanceof Error ? error.message : String(error)
	const list = ((window as unknown as { __AR_HYDRATION_ERRORS__?: string[] }).__AR_HYDRATION_ERRORS__ ??= [])
	list.push(message + (componentStack ? `\n${componentStack.trim().split('\n').slice(0, 8).join('\n')}` : ''))
	console.warn('Hydration mismatch:', message, componentStack)
}

if (servedPage) {
	// The boot the slots' reads depend on starts now, in parallel with
	// hydration, rather than after a mount that is already showing the page.
	void bootApp(queryClient).catch(() => {})
	const served = <ServedPageRoot payload={servedPage} queryClient={queryClient} router={router} app={<App />} />

	// Hydrate, never render: the server's DOM is the page, and replacing it
	// would trade a correct first paint for a blank one.
	if (import.meta.hot) {
		const root = (import.meta.hot.data.servedRoot ??= hydrateRoot(elem, served))
		root.render(served)
	} else {
		hydrateRoot(elem, served)
	}
} else if (ssrPayload) {
	void hydrateServerRender(ssrPayload)
} else if (import.meta.hot) {
	// With hot module reloading, `import.meta.hot.data` is persisted.
	const root = (import.meta.hot.data.root ??= createRoot(elem))
	root.render(<App />)
} else {
	// The hot module reloading API is not available in production.
	createRoot(elem).render(<App />)
}
