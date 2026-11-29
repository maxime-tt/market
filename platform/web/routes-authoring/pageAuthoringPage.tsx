import { useCallback, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { FileText } from 'lucide-react'
import { ErrorState } from '@ui/shared/error-state'
import { LoadingState } from '@ui/shared/loading-state'
import { NewPageForm, PagesError, PagesLoading } from '@ui/settings/page-authoring-views'
import { SitePagesTable, SitePagesToolbar, SiteMenuPreview, type SitePageRowView } from '@ui/settings/site-pages-views'
import {
	SettingsAccessDenied,
	SettingsLoadingSkeleton,
	SettingsMobileHeader,
	SettingsPageHeader,
} from '@ui/settings/operator-settings-views'
import { useAmIAdmin } from '@platform/web/app-settings/appSettingsQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { StorefrontBuilder } from '@platform/web/storefront/LazyStorefrontBuilder'
import { pageNameNotice, validatePageName } from './pageIdentity'
import { useTeamPages } from './pageListQuery'
import { defaultNavLabel, hideIntent, menuIntent, nextNavOrder, showIntent, validateNavLabel } from './pageAddress'
import { composeSitePages, countSitePages, filterSitePages, type SitePagesFilter } from './sitePages'
import { useSiteMenu } from './useSiteMenu'
import { instanceHomeAuthors } from '@platform/web/storefront/instanceHomePage'
import { navItems } from '@platform/web/layout/navItems'
import { usePublishRouteIntent, useRouteTable } from './routeTableQuery'
import type { RouteIntent } from '@sdk/commerce/storefront/routeIntent'

/**
 * The pages surface: every page on the site in one list (ADR-0061), the
 * new-page flow and the page editor.
 *
 * The component only orchestrates. The rows come from `sitePages.ts`, the read
 * from `pageListQuery.ts`, the rendering from `ui/settings/site-pages-views.tsx`
 * and `page-authoring-views.tsx` (ADR-0007), and the editor is the same
 * `StorefrontBuilder` the storefront tab uses — opened at this page's address.
 *
 * Creating a page writes nothing: it navigates to the editor at that `d`, and
 * the document only reaches a relay when the author presses Publish there. That
 * is why a page created and abandoned is never live.
 *
 * Gating is `useAmIAdmin`, the same query
 * the dashboard nav already keys on. The server still decides — an editor who
 * reached the endpoint would be accepted by the ingest's ACL, and a non-admin is
 * refused there regardless of what this page shows.
 */

const HEADER = { icon: FileText, title: 'Pages', description: 'Every page on your site' }

/**
 * `/admin/pages` — every page on the site, built in and custom (ADR-0061), and
 * the one action that makes another: name it.
 */
export function PagesPage({ suggestedName }: { suggestedName?: string }) {
	useDashboardTitle('Pages')

	const { data: config } = useConfigQuery()
	const { amIAdmin, isLoading: isLoadingAdmin, currentUserPubkey, adminSettings } = useAmIAdmin(config?.appPublicKey)
	const navigate = useNavigate()
	const pubkey = currentUserPubkey ?? ''

	// The site's pages are the whole team's: the app key, the owner, every admin
	// and the signed-in admin. The same authors `/` takes its homepage from.
	const authors = useMemo(
		() => [...instanceHomeAuthors(config?.appPublicKey, adminSettings?.owner, adminSettings?.admins), ...(pubkey ? [pubkey] : [])],
		[config?.appPublicKey, adminSettings?.owner, adminSettings?.admins, pubkey],
	)
	const pages = useTeamPages(authors)

	const [name, setName] = useState(suggestedName ?? '')
	const [submitted, setSubmitted] = useState(false)
	const [query, setQuery] = useState('')
	const [filter, setFilter] = useState<SitePagesFilter>('all')

	const table = useRouteTable()
	const publish = usePublishRouteIntent()
	const siteMenu = useSiteMenu()
	const [pendingKey, setPendingKey] = useState<string | null>(null)
	const bindings = table.data?.bindings ?? []

	const rows = useMemo(
		() =>
			composeSitePages({
				me: pubkey,
				appPublicKey: config?.appPublicKey,
				menuBuiltIns: config?.appSettings?.menuBuiltIns,
				showNostrLink: config?.appSettings?.showNostrLink,
				pages: pages.data?.pages ?? [],
				bindings,
			}),
		[pubkey, config?.appPublicKey, config?.appSettings?.menuBuiltIns, config?.appSettings?.showNostrLink, pages.data, bindings],
	)
	const rowByKey = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows])
	const visible = useMemo(() => filterSitePages(rows, filter, query), [rows, filter, query])
	const menuLabels = useMemo(
		() => navItems(config?.appSettings?.showNostrLink, bindings, config?.appSettings?.menuBuiltIns).map((entry) => entry.label),
		[config?.appSettings?.showNostrLink, config?.appSettings?.menuBuiltIns, bindings],
	)

	const run = useCallback(async (key: string, work: () => Promise<unknown>, done: string) => {
		setPendingKey(key)
		try {
			await work()
			toast.success(done)
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error))
		} finally {
			setPendingKey(null)
		}
	}, [])
	const write = useCallback(
		(key: string, intent: RouteIntent, done: string) => run(key, () => publish.mutateAsync(intent), done),
		[run, publish],
	)

	const nameError = submitted || name.length > 0 ? validatePageName(name) : null
	const myNames = useMemo(
		() => (pages.data?.pages ?? []).filter((page) => page.author === pubkey).map((page) => page.d),
		[pages.data, pubkey],
	)
	const notice = useMemo(() => (nameError ? null : pageNameNotice(name, myNames)), [nameError, name, myNames])

	const openPage = useCallback(
		(target: string) => {
			void navigate({ to: '/admin/pages/$d', params: { d: target } })
		},
		[navigate],
	)

	const create = useCallback(() => {
		setSubmitted(true)
		if (validatePageName(name)) return
		openPage(name)
	}, [name, openPage])

	const onMenuChange = useCallback(
		(view: SitePageRowView, inMenu: boolean) => {
			const row = rowByKey.get(view.key)
			if (!row) return
			if (row.builtIn) {
				void run(row.key, () => siteMenu.setInMenu(row.builtIn!, inMenu), inMenu ? 'Added to the top menu' : 'Removed from the top menu')
				return
			}
			if (!row.target || !row.path) return
			const path = row.path.slice(1)
			void write(
				row.key,
				menuIntent(
					path,
					row.target.author,
					row.target.d,
					inMenu ? { label: defaultNavLabel(row.target), order: nextNavOrder(bindings) } : null,
				),
				inMenu ? 'Added to the top menu' : 'Removed from the top menu',
			)
		},
		[rowByKey, run, siteMenu, write, bindings],
	)

	const onMenuLabelSave = useCallback(
		(view: SitePageRowView, label: string) => {
			const error = validateNavLabel(label)
			const row = rowByKey.get(view.key)
			if (error || !row?.target || !row.path) return error
			const path = row.path.slice(1)
			const order = bindings.find((binding) => binding.path === path)?.nav?.order ?? nextNavOrder(bindings)
			void write(row.key, menuIntent(path, row.target.author, row.target.d, { label, order }), 'Menu label saved')
			return null
		},
		[rowByKey, write, bindings],
	)

	const onShownChange = useCallback(
		(view: SitePageRowView, shown: boolean) => {
			const row = rowByKey.get(view.key)
			if (!row) return
			if (shown && row.target) {
				void write(row.key, showIntent(row.target.author, row.target.d), `Shown at /${row.target.d}`)
			} else if (!shown && row.path) {
				void write(row.key, hideIntent(row.path.slice(1)), `Removed from ${row.path}`)
			}
		},
		[rowByKey, write],
	)

	if (isLoadingAdmin) return <SettingsLoadingSkeleton />

	if (!amIAdmin) {
		return <SettingsAccessDenied header={HEADER} message="Only an admin can author this instance's pages." />
	}

	const dropped = pages.data?.dropped ?? 0

	return (
		<div>
			<SettingsPageHeader {...HEADER} />
			<div className="space-y-4 p-4 lg:p-8">
				<SettingsMobileHeader {...HEADER} />

				<SitePagesToolbar
					query={query}
					onQueryChange={setQuery}
					filter={filter}
					onFilterChange={setFilter}
					counts={countSitePages(rows)}
					onNewPage={() => {
						const field = document.getElementById('new-page-name')
						field?.scrollIntoView({ behavior: 'smooth', block: 'center' })
						field?.focus()
					}}
				/>

				<SiteMenuPreview labels={menuLabels} />

				{/* A failed relay read still lists the built-in pages and Home: they
				    do not come from the relay, so the site never looks empty. */}
				{pages.isError && (
					<PagesError
						message={pages.error instanceof Error ? pages.error.message : String(pages.error)}
						onRetry={() => void pages.refetch()}
					/>
				)}
				{pages.isLoading || table.isLoading ? (
					<PagesLoading />
				) : (
					<SitePagesTable
						rows={visible}
						pendingKey={pendingKey ?? (siteMenu.busy ? `built-in:${siteMenu.busy}` : null)}
						onMenuChange={onMenuChange}
						onMenuLabelSave={onMenuLabelSave}
						onShownChange={onShownChange}
						onEdit={(row) => openPage(rowByKey.get(row.key)?.target?.d ?? 'home')}
						footer={dropped > 0 ? `${dropped} older ${dropped === 1 ? 'page is' : 'pages are'} not listed.` : null}
					/>
				)}

				<NewPageForm value={name} error={nameError} notice={notice} pending={false} onChange={setName} onSubmit={create} />

				<p className="text-text-mid text-xs">
					Account pages (Wallet, Messages, Purchases…) are always there for signed-in people. A page&rsquo;s name is its address and cannot
					be changed later.
				</p>
			</div>
		</div>
	)
}

/** `/admin/pages/$d` — the same editor, at this page's address. */
export function PageEditorPage({ d }: { d: string }) {
	useDashboardTitle(`Page: ${d}`)

	const { data: config } = useConfigQuery()
	const { amIAdmin, isLoading: isLoadingAdmin, currentUserPubkey } = useAmIAdmin(config?.appPublicKey)

	// A `d` typed straight into the URL is not necessarily an address this app can
	// publish at. Say so instead of handing an unpublishable address to the editor.
	const nameError = validatePageName(d)
	if (nameError) {
		return (
			<div className="p-4 lg:p-8">
				<ErrorState title="That is not a page address" message={nameError} />
			</div>
		)
	}

	if (isLoadingAdmin) return <SettingsLoadingSkeleton />

	if (!amIAdmin) {
		return <SettingsAccessDenied header={HEADER} message="Only an admin can author this instance's pages." />
	}

	if (!currentUserPubkey) return <LoadingState className="p-8" label="Loading your account…" />

	return <StorefrontBuilder pubkey={currentUserPubkey} dTag={d} />
}
