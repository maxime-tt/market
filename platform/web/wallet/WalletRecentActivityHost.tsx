/**
 * The wallet's recent activity at glance depth (ADR-0049 §8: a glance is a panel, an engagement is
 * a screen). The account menu's wallet popover mounts this under `CocoWalletPanelHost`; the same
 * rows, from the same `useWalletHistory` read the `/wallet` screen uses, capped to a handful, with
 * "See all" as the exit to the screen — one view at two depths, so the two cannot drift.
 */
import { Link } from '@tanstack/react-router'
import { WalletTransactionHistoryView } from '@ui/wallet/transaction-history-view'
import { useWalletHistory } from '@platform/web/wallet/walletHistory'

const GLANCE_ROWS = 5

export interface WalletRecentActivityHostProps {
	/** Called when "See all" navigates, so the mounting surface can close itself. */
	onNavigate?: () => void
}

export function WalletRecentActivityHost({ onNavigate }: WalletRecentActivityHostProps) {
	const { rows, isLoading } = useWalletHistory(GLANCE_ROWS)

	return (
		<div data-testid="wallet-recent-activity" className="mt-4">
			<div className="mb-2 flex items-center justify-between gap-2">
				<h3 className="text-sm font-semibold">Recent activity</h3>
				<Link
					to="/wallet"
					data-testid="wallet-history-see-all"
					onClick={onNavigate}
					className="text-sm font-medium underline-offset-4 hover:underline"
				>
					See all
				</Link>
			</div>
			<WalletTransactionHistoryView
				rows={rows}
				isLoading={isLoading}
				maxRows={GLANCE_ROWS}
				emptyText="No transactions on this device yet."
			/>
		</div>
	)
}
