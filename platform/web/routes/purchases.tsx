import { OrderDataTable } from '@platform/web/orders/OrderDataTable'
import { arenaPurchaseColumns } from '@platform/web/orders/arenaPurchaseColumns'
import { arenaPurchaseRows } from '@platform/web/orders/arenaPurchases'
import { purchaseColumns } from '@platform/web/orders/orderColumns'
import { useArenaSurfacesRead } from '@platform/web/auctions/relay/auctionSurfacesRead'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/primitives/select'
import { readMarks } from '@platform/web/notifications'
import { useOrdersByBuyer } from '@platform/web/orders/ordersQuery'
import { filterAndSortOrderListings } from '@sdk/commerce/orders'
import { authStore } from '@platform/web/readContext'
import { createFileRoute } from '@tanstack/react-router'
import { useStore } from '@tanstack/react-store'
import { useEffect, useMemo, useState } from 'react'
import { PageHeader } from '@ui/layout/page-header'

export const Route = createFileRoute('/purchases')({
	component: YourPurchasesComponent,
})

function YourPurchasesComponent() {
	const { user } = useStore(authStore)
	const [statusFilter, setStatusFilter] = useState<string>('any')
	const [orderBy, setOrderBy] = useState<string>('newest')
	const { data: purchases, isLoading } = useOrdersByBuyer(user?.pubkey || '')
	// Auction wins are purchases too (owner ruling): projected from the arena read,
	// because an arena win has no order event and none is fabricated for it. The
	// read is **live**: a win is settled on-chain after the page may already be
	// open (the verdict and its receipt arrive later), and the lots index carries
	// no per-user win, so this surface stays on relays and keeps listening.
	const arenaRead = useArenaSurfacesRead({ live: true })
	const arenaWins = useMemo(
		() => arenaPurchaseRows(arenaRead.snapshot?.auctions ?? [], user?.pubkey ?? ''),
		[arenaRead.snapshot, user?.pubkey],
	)

	// Mark all purchase updates as seen when the page is viewed
	useEffect(() => {
		readMarks.markPurchasesSeen()
	}, [])

	const filteredPurchases = useMemo(
		() => filterAndSortOrderListings(purchases ?? [], statusFilter, orderBy),
		[purchases, statusFilter, orderBy],
	)

	return (
		<div className="h-full space-y-10">
			<PageHeader className="gap-4">
				<div>
					<h1 className="text-2xl font-bold">Your Purchases</h1>
					<p className="text-sm text-muted-foreground">Your orders and auction wins, read from your relays.</p>
				</div>
			</PageHeader>
			<div className="space-y-10 p-4 lg:p-8">
				{arenaWins.length > 0 && (
					<OrderDataTable
						heading={<h2 className="text-xl font-bold">Auction wins</h2>}
						data={arenaWins}
						columns={arenaPurchaseColumns}
						isLoading={arenaRead.status === 'loading'}
						emptyMessage="No auction wins read."
						showSearch={false}
						showOrderBy={false}
					/>
				)}
				<OrderDataTable
					data={filteredPurchases}
					columns={purchaseColumns(user?.pubkey)}
					isLoading={isLoading}
					filterColumn="status"
					showStatusFilter={true}
					onStatusFilterChange={setStatusFilter}
					statusFilter={statusFilter}
					showSearch={false}
					showOrderBy={true}
					onOrderByChange={setOrderBy}
					orderBy={orderBy}
					emptyMessage="You haven't purchased anything yet."
				/>
			</div>
		</div>
	)
}
