import { NotificationsScreen } from '@platform/web/notifications/NotificationsScreen'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/notifications` — the notifications screen (ADR-0049 §8). The body lives in
 * `NotificationsScreen`; the seller `/dashboard/home/notifications` twin renders the
 * same screen.
 */
export const Route = createFileRoute('/notifications')({
	component: NotificationsScreen,
})
