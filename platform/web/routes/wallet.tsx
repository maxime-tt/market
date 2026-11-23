/**
 * `/wallet` — the full-screen wallet (ADR-0049 §8: one view at two depths).
 *
 * The body lives in `WalletScreen`; the route only assembles it.
 */
import { createFileRoute } from '@tanstack/react-router'
import { WalletScreen } from '@platform/web/wallet/WalletScreen'

export const Route = createFileRoute('/wallet')({
	component: WalletScreen,
})
