import type { ReactNode } from 'react'
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react'
import { getMintHostname } from '@sdk/commerce/payments/display'
import { cn } from '../utils/cn'

/**
 * One row of the wallet's transaction history, as the view needs it. The host
 * (`platform/web/wallet/walletHistory.ts`) projects the engine's `HistoryEntry`
 * into this shape; the view never reads the engine.
 */
export interface WalletTransactionRow {
	id: string
	/** The engine's four operation families. */
	type: 'mint' | 'melt' | 'send' | 'receive'
	/** Whether the money moved into or out of the wallet. */
	direction: 'in' | 'out'
	amount: number
	unit: string
	mintUrl: string
	/** The operation's lifecycle state, verbatim — never collapsed to a boolean. */
	state: string
	/** Unix milliseconds. */
	createdAt: number
	error?: string
}

/** What each operation family is called on the surface. */
const TYPE_LABELS: Record<WalletTransactionRow['type'], string> = {
	mint: 'Deposit',
	melt: 'Lightning payment',
	send: 'Sent ecash',
	receive: 'Received ecash',
}

export interface WalletTransactionHistoryViewProps {
	rows: readonly WalletTransactionRow[]
	isLoading: boolean
	/** Shown when `rows` is empty and the read has settled. */
	emptyText?: string
	/** Render at most this many rows (the glance depth); omit for all of them. */
	maxRows?: number
	/** The glance's exit to the screen (ADR-0049 §8), rendered under the list. */
	seeAll?: ReactNode
	className?: string
}

/**
 * The wallet's transaction history, props-only (ADR-0049 §8: one view at two
 * depths). The account menu's wallet panel renders it as a glance (`maxRows` +
 * `seeAll`); the `/wallet` screen renders it in full. Rows are expected
 * newest-first; the view does not sort.
 */
export function WalletTransactionHistoryView({
	rows,
	isLoading,
	emptyText,
	maxRows,
	seeAll,
	className,
}: WalletTransactionHistoryViewProps) {
	const visible = typeof maxRows === 'number' ? rows.slice(0, maxRows) : rows

	return (
		<div data-testid="wallet-history" className={cn(className)}>
			{isLoading ? (
				<p className="text-sm text-muted-foreground">Loading transactions…</p>
			) : visible.length === 0 ? (
				<p data-testid="wallet-history-empty" className="text-sm text-muted-foreground">
					{emptyText ?? 'No transactions yet.'}
				</p>
			) : (
				<ul className="divide-y divide-border-default rounded-lg border border-border-default">
					{visible.map((row) => (
						<li
							key={row.id}
							data-testid="wallet-history-row"
							className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
						>
							<div className="flex items-center gap-3">
								{row.direction === 'in' ? (
									<ArrowDownLeft aria-hidden="true" className="size-4 shrink-0 text-green-600" />
								) : (
									<ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
								)}
								<div className="flex flex-col">
									<span className="font-medium" data-testid="wallet-history-type">
										{TYPE_LABELS[row.type]}
									</span>
									<span className="text-xs text-muted-foreground">
										{getMintHostname(row.mintUrl)} · {new Date(row.createdAt).toLocaleString()}
									</span>
									{row.error ? <span className="text-xs text-destructive">{row.error}</span> : null}
								</div>
							</div>
							<div className="flex items-center gap-3">
								<span className="font-semibold" data-testid="wallet-history-amount">
									{row.direction === 'in' ? '+' : '−'}
									{row.amount.toLocaleString()} {row.unit}
								</span>
								<span data-testid="wallet-history-state" className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
									{row.state}
								</span>
							</div>
						</li>
					))}
				</ul>
			)}
			{seeAll}
		</div>
	)
}
