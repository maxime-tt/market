import { getRouteApi } from '@tanstack/react-router'
import { ConversationDetail } from './ConversationDetail'

/**
 * The two addresses of one conversation screen (ADR-0049 §5): browse
 * `/messages/$pubkey` and its seller-console twin `/dashboard/home/messages/$pubkey`.
 *
 * The param read lives here rather than in the route files, because a route
 * file may not declare a component (ADR-0007's assembler boundary,
 * `scripts/check-ui-assembler.sh`). `getRouteApi` keeps the route id typed
 * against the generated tree, so a renamed route is a compile error rather than
 * a runtime one.
 */
const browseDetail = getRouteApi('/messages/$pubkey')
const consoleDetail = getRouteApi('/dashboard/home/messages/$pubkey')

export function BrowseConversationDetailRoute() {
	const { pubkey } = browseDetail.useParams()
	return <ConversationDetail pubkey={pubkey} />
}

export function ConsoleConversationDetailRoute() {
	const { pubkey } = consoleDetail.useParams()
	return <ConversationDetail pubkey={pubkey} />
}
