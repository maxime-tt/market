import { NotificationsScreen } from '@platform/web/notifications/NotificationsScreen'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_dashboard-layout/dashboard/notifications')({
	component: NotificationsScreen,
})
