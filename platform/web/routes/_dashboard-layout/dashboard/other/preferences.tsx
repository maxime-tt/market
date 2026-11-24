import { PreferencesView } from '@platform/web/preferences/PreferencesView'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/_dashboard-layout/dashboard/other/preferences')({
	component: PreferencesView,
})
