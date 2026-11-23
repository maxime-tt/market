/**
 * The wallet's durable operation history, read from this device's localStorage store.
 *
 * This is local device history, not a relay-backed ledger: the records are the same
 * `LocalWalletOperationStore` rows the Coco wallet host writes while a command runs. The section is
 * presentational — it reads the store once on mount and renders the records; it never drives a command.
 */
import { useEffect, useState } from 'react'
import { getMintHostname } from '@sdk/commerce/payments/display'
import type { WalletOperationRecord } from '@sdk/core/cashu-wrapper'
import { currentCashuAccount } from '@platform/web/wallet/cocoWalletEngine'
import { LocalWalletOperationStore } from '@platform/web/wallet/cocoWalletStores'

export function WalletTransactionsSection() {
	const [records, setRecords] = useState<readonly WalletOperationRecord[]>([])
	const [isLoading, setIsLoading] = useState(true)

	useEffect(() => {
		let cancelled = false
		const load = async () => {
			const account = currentCashuAccount()
			const store = new LocalWalletOperationStore()
			const listed = await store.list(account ?? undefined)
			if (cancelled) return
			setRecords(listed)
			setIsLoading(false)
		}
		void load()
		return () => {
			cancelled = true
		}
	}, [])

	return (
		<div data-testid="wallet-transactions">
			<h2 className="text-lg font-semibold">Transactions</h2>
			<p className="mt-1 text-sm text-muted-foreground">Local device history — recorded on this device only.</p>

			{isLoading ? (
				<p className="mt-4 text-sm text-muted-foreground">Loading transactions…</p>
			) : records.length === 0 ? (
				<p className="mt-4 text-sm text-muted-foreground">No transactions recorded on this device yet.</p>
			) : (
				<ul className="mt-4 divide-y divide-border-default rounded-lg border border-border-default">
					{records.map((record) => (
						<li key={record.commandId} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
							<div className="flex flex-col">
								<span className="font-medium">{record.operationKind}</span>
								<span className="text-xs text-muted-foreground">
									{getMintHostname(record.money.mintUrl)} · {new Date(record.createdAt).toLocaleString()}
								</span>
							</div>
							<div className="flex items-center gap-3">
								<span className="font-semibold">
									{record.money.amount.toLocaleString()} {record.money.unit}
								</span>
								<span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{record.state}</span>
							</div>
						</li>
					))}
				</ul>
			)}
		</div>
	)
}
