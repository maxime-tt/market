import { BrowseConversationDetailRoute } from '@platform/web/messages/ConversationDetailRoute'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/messages/$pubkey')({
	component: BrowseConversationDetailRoute,
})
