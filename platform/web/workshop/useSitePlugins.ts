/**
 * The Workshop's link to this site's settings (ADR-0060): which plugins the
 * site has added, whether the viewer may change that, and the Add / Remove
 * action itself.
 *
 * Adding a plugin writes its id into the site's app settings (the kind-31990
 * event the Relays and Miscellaneous pages also write), so the change is
 * signed, survives redeploys and reaches the server, which then mounts the
 * plugin's routes. Only the owner and admins can do it; the server checks the
 * signature again.
 */

import { addedPluginIds, setPluginAdded } from '@sdk/config/plugins'
import { configKeys } from '@sdk/core/query/queryKeyFactory'
import { useUserRole } from '@platform/web/app-settings/appSettingsQuery'
import { submitAppSettings } from '@platform/web/app-settings/appSettingsSubmit'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import { createHandlerInfoEventData } from '@platform/web/nip89'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

export interface SitePlugins {
	/** Plugin ids this site has added. */
	added: ReadonlySet<string>
	/** The viewer is this site's owner or an admin. */
	canManage: boolean
	/** The viewer is signed in at all. */
	signedIn: boolean
	/** Role or config still loading. */
	loading: boolean
	/** The plugin id being saved right now, if any. */
	busy: string | null
	/** Add (`true`) or remove (`false`) a plugin. Rejects with a readable message. */
	setAdded: (id: string, added: boolean, version?: string) => Promise<void>
}

export function useSitePlugins(): SitePlugins {
	const { data: config, isLoading: configLoading } = useConfigQuery()
	const { amIAdmin, amIOwner, isLoading: roleLoading, currentUserPubkey } = useUserRole(config?.appPublicKey)
	const queryClient = useQueryClient()
	const [busy, setBusy] = useState<string | null>(null)

	const setAdded = async (id: string, added: boolean, version?: string) => {
		if (!config?.appSettings || !config.appRelay) throw new Error('Site settings are still loading')
		if (!amIAdmin && !amIOwner) throw new Error('Only the owner and admins can add plugins')
		setBusy(id)
		try {
			const settings = {
				...config.appSettings,
				handlerId: config.handlerId,
				plugins: setPluginAdded(config.appSettings.plugins, id, added, { version }),
			}
			const event = createHandlerInfoEventData(
				config.appSettings.ownerPk,
				settings,
				config.appRelay,
				config.handlerId,
				config.appSettings.siteUrl,
			)
			await submitAppSettings(await signNostrEvent(event))
			// The server re-reads its settings from the event it just accepted.
			await new Promise((resolve) => setTimeout(resolve, 800))
			await queryClient.invalidateQueries({ queryKey: configKeys.all })
		} finally {
			setBusy(null)
		}
	}

	return {
		added: addedPluginIds(config?.appSettings),
		canManage: amIAdmin || amIOwner,
		signedIn: !!currentUserPubkey,
		loading: configLoading || roleLoading,
		busy,
		setAdded,
	}
}
