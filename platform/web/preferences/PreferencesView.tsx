import { Switch } from '@ui/primitives/switch'
import { Label } from '@ui/primitives/label'
import { PageHeader } from '@ui/layout/page-header'
import { RelayManagerHost } from '@platform/web/relays/RelayManagerHost'
import { uiActions, uiStore, type SupportedCurrency } from '@platform/web/app/uiStore'
import { CURRENCIES } from '@sdk/config/constants'
import { cn } from '@ui/utils/cn'
import { useStore } from '@tanstack/react-store'
import { AlertTriangle, Coins, Globe, Settings } from 'lucide-react'

/**
 * The buyer's one preferences screen (ADR-0049 §6).
 *
 * The old dashboard `preferences` and `network` screens merged into this one:
 * content preferences and the relay network are settings the buyer changes in
 * the same place. Both bodies are the existing components, unchanged — the
 * NSFW toggle and `RelayManagerHost` — arranged as sections, plus the display
 * currency, which writes through the same `uiActions.setCurrency` the account
 * menu's currency submenu uses (one mechanism).
 *
 * Shared by browse `/preferences` and the seller `/dashboard/other/preferences`
 * twin, so the currency control appears in both — that is correct.
 */
export function PreferencesView() {
	const { showNSFWContent, selectedCurrency } = useStore(uiStore)

	const handleNSFWToggle = (checked: boolean) => {
		if (checked) {
			uiActions.openNSFWConfirmation()
		} else {
			uiActions.disableNSFWContent()
		}
	}

	return (
		<div>
			<PageHeader>
				<div className="flex items-center gap-3">
					<Settings className="w-6 h-6 text-muted-foreground" />
					<div>
						<h1 className="text-2xl font-bold">Preferences</h1>
						<p className="text-muted-foreground text-sm">Manage your browsing preferences and relay connections</p>
					</div>
				</div>
			</PageHeader>
			<div className="p-4 lg:p-8">
				<div className="lg:hidden mb-6">
					<div className="flex items-center gap-3">
						<Settings className="w-6 h-6 text-muted-foreground" />
						<div>
							<h1 className="text-2xl font-bold">Preferences</h1>
							<p className="text-muted-foreground text-sm">Manage your browsing preferences and relay connections</p>
						</div>
					</div>
				</div>

				<div className="max-w-2xl space-y-8">
					{/* Content Settings Section */}
					<div className="space-y-4">
						<h2 className="text-lg font-semibold border-b pb-2">Content Settings</h2>

						{/* NSFW Toggle */}
						<div className="flex items-start justify-between p-4 border rounded-lg bg-amber-50/50 border-amber-200">
							<div className="space-y-1 pr-4">
								<div className="flex items-center gap-2">
									<AlertTriangle className="w-4 h-4 text-amber-600" />
									<Label htmlFor="nsfw-toggle" className="text-sm font-medium cursor-pointer">
										Show adult content
									</Label>
								</div>
								<p className="text-xs text-muted-foreground">
									Enable this to view products marked as containing adult or sensitive content, including NSFW material, alcohol, tobacco,
									weapons, and other age-restricted items.
								</p>
							</div>
							<Switch id="nsfw-toggle" checked={showNSFWContent} onCheckedChange={handleNSFWToggle} />
						</div>
					</div>

					{/* Currency Section */}
					<div className="space-y-4">
						<div className="flex items-center gap-2 border-b pb-2">
							<Coins className="w-5 h-5 text-muted-foreground" />
							<h2 className="text-lg font-semibold">Currency</h2>
						</div>
						<p className="text-xs text-muted-foreground">Choose the currency prices are displayed in.</p>
						<div role="radiogroup" aria-label="Display currency" className="flex flex-wrap gap-2">
							{CURRENCIES.map((currency) => {
								const isSelected = currency === selectedCurrency
								return (
									<button
										key={currency}
										type="button"
										role="radio"
										aria-checked={isSelected}
										data-testid={`preferences-currency-${currency}`}
										onClick={() => uiActions.setCurrency(currency as SupportedCurrency)}
										className={cn(
											'rounded-md border px-3 py-1.5 text-sm font-medium transition-colors',
											isSelected
												? 'bg-fill-ink text-on-fill-ink border-border-strong'
												: 'border-border-default text-text-mid hover:text-text-high',
										)}
									>
										{currency}
									</button>
								)
							})}
						</div>
					</div>

					{/* Network Section (merged from the old `/dashboard/account/network`) */}
					<div className="space-y-4">
						<div className="flex items-center gap-2 border-b pb-2">
							<Globe className="w-5 h-5 text-muted-foreground" />
							<h2 className="text-lg font-semibold">Network</h2>
						</div>
						<RelayManagerHost />
					</div>
				</div>
			</div>
		</div>
	)
}
