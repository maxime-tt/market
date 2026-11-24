import { BrowseMessagesScreen } from '@platform/web/messages/MessagesScreen'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/messages` — the browse conversations list (ADR-0049 §5). The screen body
 * lives in `platform/web/messages/MessagesScreen.tsx`; the seller
 * `/dashboard/home/messages` twin renders the same list at the console address.
 */
export const Route = createFileRoute('/messages')({
	component: BrowseMessagesScreen,
})
