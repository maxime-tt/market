import { Button } from '@ui/wrappers/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/primitives/card'
import { Input } from '@ui/primitives/input'
import { Label } from '@ui/primitives/label'
import {
	SettingsAccessDenied,
	SettingsLoadingSkeleton,
	SettingsMobileHeader,
	SettingsPageHeader,
} from '@ui/settings/operator-settings-views'
import { getArenaParamsVersion, validateArenaParamsVersion } from '@sdk/config/app-config'
import { configKeys } from '@sdk/core/query/queryKeyFactory'
import { submitAppSettings } from '@platform/web/app-settings/appSettingsSubmit'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { useDashboardTitle } from '@platform/web/app/dashboardTitle'
import { createHandlerInfoEventData } from '@platform/web/nip89'
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Anchor } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

export const Route = createFileRoute('/_admin-layout/admin/chain')({
	component: ChainTermsComponent,
})

const header = {
	icon: Anchor,
	title: 'Chain',
	description: 'Which chain generation this site reads its escrow terms from',
}

/**
 * The chain-terms admin page (`/admin/chain`).
 *
 * Every `arena init` rotates the chain's escrow terms (the committee's FROST
 * group key, the mint, its keyset), and the chain publishes each generation as a
 * kind-1448 event. The relay therefore accumulates one reading per generation,
 * and a RETIRED generation usually carries the tallest anchor — it ran longest.
 * A reader that ranked by height alone could pick a dead chain's `group_key` and
 * lock a bid to a key this instance's validators do not hold.
 *
 * This page sets `arenaParamsVersion`, the `params_version` (sha256 of the
 * committed params) of the generation this instance serves. With it set, every
 * arena terms read is PINNED to that generation: a reading that does not carry
 * it is ignored, and if none matches the read refuses rather than falling back.
 * Left empty, the read follows the most recently published generation — correct
 * while one chain publishes, ambiguous once two do.
 *
 * The value is validated before saving (`validateArenaParamsVersion`): a
 * 64-character lowercase hex string, or empty. A typo is refused with a message
 * rather than saved, so it cannot silently mis-pin the site. The field's draft
 * is seeded from the resolved config so it shows the pin a fresh read uses.
 */
function ChainTermsComponent() {
	useDashboardTitle('Chain')
	const { data: config } = useConfigQuery()
	const { amIOwner, amIAdmin, isLoading: isRoleLoading } = useUserRole(config?.appPublicKey)
	const queryClient = useQueryClient()

	const saved = getArenaParamsVersion() ?? config?.appSettings?.arenaParamsVersion ?? ''
	const [draft, setDraft] = useState(saved)
	const [saving, setSaving] = useState(false)
	useEffect(() => setDraft(saved), [saved])
	const dirty = draft.trim() !== saved
	const canEdit = amIOwner

	if (isRoleLoading) return <SettingsLoadingSkeleton />
	if (!amIAdmin && !amIOwner) {
		return <SettingsAccessDenied header={header} message="Only the owner and admins can see the chain terms." />
	}

	const save = async () => {
		if (!config?.appSettings || !config.appRelay) {
			toast.error('Configuration not loaded')
			return
		}
		const validation = validateArenaParamsVersion(draft)
		if (!validation.ok) {
			toast.error(validation.error)
			return
		}
		setSaving(true)
		try {
			const settings = {
				...config.appSettings,
				handlerId: config.handlerId,
				arenaParamsVersion: validation.value,
			}
			const event = createHandlerInfoEventData(
				config.appSettings.ownerPk,
				settings,
				config.appRelay,
				config.handlerId,
				config.appSettings.siteUrl,
			)
			await submitAppSettings(await signNostrEvent(event))
			await new Promise((resolve) => setTimeout(resolve, 1000))
			await queryClient.invalidateQueries({ queryKey: configKeys.all })
			toast.success(validation.value ? 'Chain pin saved' : 'Chain pin cleared')
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not save the chain pin')
		} finally {
			setSaving(false)
		}
	}

	return (
		<div>
			<SettingsPageHeader {...header} />
			<div className="space-y-6 p-4 lg:p-8">
				<SettingsMobileHeader {...header} />

				<Card>
					<CardHeader>
						<CardTitle>Chain generation pin</CardTitle>
						<CardDescription>
							The escrow terms (committee key, mint, keyset) change on every chain restart. This site must read the terms of the
							chain its validators actually run.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="space-y-2">
							<Label htmlFor="arena-params-version">Params version</Label>
							<Input
								id="arena-params-version"
								data-testid="arena-params-version"
								value={draft}
								onChange={(event) => setDraft(event.target.value)}
								disabled={!canEdit}
								spellCheck={false}
								autoComplete="off"
								placeholder="64-character lowercase hex, or leave empty"
								className="font-mono"
							/>
							<p className="text-sm text-text-mid">
								Setting this <span className="font-medium">pins the site to one chain generation</span>: every escrow-terms read
								ignores any other generation&apos;s event, and refuses rather than falling back if this one is not on the relay.
								Leave it empty to follow the <span className="font-medium">most recently published</span> generation — correct while
								one chain publishes, ambiguous once two do.
							</p>
							{!canEdit && <p className="text-sm text-text-mid">Only the owner can change this.</p>}
						</div>
						{canEdit && (
							<div className="flex gap-2">
								<Button onClick={() => void save()} disabled={!dirty || saving}>
									{saving ? 'Saving…' : 'Save'}
								</Button>
								{dirty && (
									<Button variant="outline" onClick={() => setDraft(saved)} disabled={saving}>
										Undo changes
									</Button>
								)}
							</div>
						)}
					</CardContent>
				</Card>
			</div>
		</div>
	)
}
