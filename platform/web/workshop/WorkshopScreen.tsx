import { useNavigate, useSearch } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
	buildListingEvent,
	parseListingEvents,
	WORKSHOP_LISTING_KIND,
	WORKSHOP_LISTING_TAG,
	type WorkshopManifest,
} from '@platform/extensions/workshop/catalog'
import { publishNostrEvent, signNostrEvent } from '@platform/web/ndkPublishContext'
import { getReadContext } from '@platform/web/readContext'
import { useSitePlugins } from '@platform/web/workshop/useSitePlugins'
import { WorkshopPage } from '@platform/web/workshop/WorkshopPage'

export interface WorkshopSearch {
	item?: string
	view?: 'mine'
}

const LISTINGS_KEY = ['workshop', 'listings'] as const

/** `?item=<id>` opens one listing, `?view=mine` the plugins on this shop. */
export function validateWorkshopSearch(search: Record<string, unknown>): WorkshopSearch {
	return {
		item: typeof search.item === 'string' ? search.item : undefined,
		view: search.view === 'mine' ? 'mine' : undefined,
	}
}

/**
 * `/workshop` — the plugin and app marketplace (ADR-0060), and the Workshop
 * catalogue block of the Workshop built-in page (ADR-0062). Built-in plugins come
 * from the catalog; community listings are signed Nostr events read from relays.
 */
export function WorkshopScreen() {
	// Read and write the search of whichever page the screen is on: `/workshop`,
	// or any page that holds the Workshop catalogue block (ADR-0062).
	const search = validateWorkshopSearch(useSearch({ strict: false }) as Record<string, unknown>)
	const navigate = useNavigate()
	const site = useSitePlugins()
	const queryClient = useQueryClient()
	// A bounded read: the listing set is small, and the page re-reads on publish.
	const { data: community = [] } = useQuery({
		queryKey: LISTINGS_KEY,
		queryFn: async () =>
			parseListingEvents(await getReadContext().fetch([{ kinds: [WORKSHOP_LISTING_KIND], '#t': [WORKSHOP_LISTING_TAG], limit: 300 }])),
		staleTime: 60_000,
	})

	const publish = async (manifest: WorkshopManifest) => {
		const signed = await signNostrEvent(buildListingEvent(manifest))
		await publishNostrEvent(signed)
		await queryClient.invalidateQueries({ queryKey: LISTINGS_KEY })
	}

	return (
		<WorkshopPage
			item={search.item}
			view={search.view}
			onNavigate={(next) => void navigate({ to: '.', search: next as never })}
			site={site}
			community={community}
			onPublish={site.signedIn ? publish : undefined}
		/>
	)
}
