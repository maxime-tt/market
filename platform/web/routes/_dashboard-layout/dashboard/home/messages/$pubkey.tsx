import { ConsoleConversationDetailRoute } from '@platform/web/messages/ConversationDetailRoute'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_dashboard-layout/dashboard/home/messages/$pubkey')({
	component: ConsoleConversationDetailRoute,
})
