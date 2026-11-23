/**
 * The full-screen wallet body (ADR-0049 §8: one view at two depths).
 *
 * The same `CocoWalletPanelHost` the account menu mounts in its popover, at screen depth, so balance,
 * mints, cashu tokens and every send/receive/deposit action come from one implementation. Below it are
 * the device's durable operation history and the NWC connection manager that used to live on the
 * deleted `/dashboard/account/making-payments` screen.
 */
import { PageHeader } from '@ui/layout/page-header'
import { CocoWalletPanelHost } from '@platform/web/wallet/CocoWalletPanelHost'
import { NwcWalletsView } from '@platform/web/wallet/NwcWalletsView'
import { WalletTransactionsSection } from '@platform/web/wallet/WalletTransactionsSection'

export function WalletScreen() {
	return (
		<div>
			<PageHeader>
				<div>
					<h1 className="text-2xl font-bold">Wallet</h1>
					<p className="text-sm text-muted-foreground">Your Cashu wallet, transaction history and NWC connections.</p>
				</div>
			</PageHeader>
			<div className="space-y-10 p-4 lg:p-8">
				<section>
					<h2 className="mb-4 text-lg font-semibold">Cashu wallet</h2>
					<CocoWalletPanelHost />
				</section>
				<section>
					<WalletTransactionsSection />
				</section>
				<section>
					<h2 className="mb-4 text-lg font-semibold">NWC connections</h2>
					<NwcWalletsView />
				</section>
			</div>
		</div>
	)
}
