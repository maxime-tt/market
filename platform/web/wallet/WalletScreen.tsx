/**
 * The full-screen wallet body (ADR-0049 §8: one view at two depths).
 *
 * The same `CocoWalletPanelHost` the account menu mounts in its popover, at screen depth, so balance,
 * mints, cashu tokens and every send/receive/deposit action come from one implementation. Below it are
 * the device's durable operation history and the NWC connection manager that used to live on the
 * deleted `/dashboard/account/making-payments` screen.
 */
import { useNavigate } from '@tanstack/react-router'
import { PageHeader } from '@ui/layout/page-header'
import { BackButton } from '@ui/nav/back-button'
import { CocoWalletPanelHost } from '@platform/web/wallet/CocoWalletPanelHost'
import { NwcWalletsView } from '@platform/web/wallet/NwcWalletsView'
import { WalletTransactionsSection } from '@platform/web/wallet/WalletTransactionsSection'

export function WalletScreen() {
	const navigate = useNavigate()

	return (
		<div>
			<PageHeader>
				<div className="flex items-center gap-3">
					<BackButton
						ariaLabel="Back to home"
						variant="icon"
						onClick={() => navigate({ to: '/' })}
						// The icon variant is arrow-only but positions itself for the mobile
						// dashboard header; neutralise that so it sits in this flex row.
						className="static h-8 w-8 shrink-0 translate-y-0 text-text-mid transition-colors hover:text-text-high"
					/>
					<div>
						<h1 className="text-2xl font-bold">Wallet</h1>
						<p className="text-sm text-muted-foreground">Your Cashu wallet, transaction history and NWC connections.</p>
					</div>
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
