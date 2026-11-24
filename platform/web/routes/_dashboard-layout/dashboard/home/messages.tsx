import { ConsoleMessagesScreen } from '@platform/web/messages/MessagesScreen'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/dashboard/home/messages` — the seller console's messages list (ADR-0049 §5).
 * Same screen as browse `/messages`; `ConsoleChrome` already handles the
 * signed-out gate, so this route only mounts the shared screen.
 */
export const Route = createFileRoute('/_dashboard-layout/dashboard/home/messages')({
	component: ConsoleMessagesScreen,
})
