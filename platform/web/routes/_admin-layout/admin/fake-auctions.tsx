import { FakeAuctionsScreen } from '@platform/web/workshop/FakeAuctionsScreen'
import { createFileRoute } from '@tanstack/react-router'

/** `/admin/fake-auctions` — the Fake Auctions plugin's page; its API 404s until the plugin is added (ADR-0078). */
export const Route = createFileRoute('/_admin-layout/admin/fake-auctions')({
	component: FakeAuctionsScreen,
})
