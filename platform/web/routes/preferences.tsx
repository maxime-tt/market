import { PreferencesView } from '@platform/web/preferences/PreferencesView'
import { createFileRoute } from '@tanstack/react-router'

/**
 * `/preferences` — the buyer's preferences screen (ADR-0049 §6). The body lives
 * in `PreferencesView`; the seller `/dashboard/other/preferences` twin renders the
 * same screen.
 */
export const Route = createFileRoute('/preferences')({
	component: PreferencesView,
})
