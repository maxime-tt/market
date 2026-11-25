/**
 * The wallet's transaction history at screen depth (ADR-0049 §8).
 *
 * The rows are the coco engine's own history (`@platform/web/wallet/walletHistory.ts`): every
 * operation family — deposit (mint), lightning payment (melt), send and receive — read from the
 * engine's per-device IndexedDB repositories and re-read live on the engine's `history:updated`
 * event. This replaced the melt-only `LocalWalletOperationStore` read, which saw just the commands
 * the host wrapper ran and never updated after mount.
 */
import { WalletTransactionHistoryView } from '@ui/wallet/transaction-history-view'
import { useWalletHistory } from '@platform/web/wallet/walletHistory'

export function WalletTransactionsSection() {
	const { rows, isLoading, walletStatus } = useWalletHistory()

	return (
		<div data-testid="wallet-transactions">
			<h2 className="text-lg font-semibold">Transactions</h2>
			<p className="mt-1 text-sm text-muted-foreground">Local device history — recorded on this device only.</p>
			<WalletTransactionHistoryView
				className="mt-4"
				rows={rows}
				isLoading={isLoading}
				emptyText={
					walletStatus === 'error'
						? 'The wallet could not be initialized, so its history cannot be read.'
						: 'No transactions recorded on this device yet.'
				}
			/>
		</div>
	)
}
