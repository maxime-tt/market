/**
 * The Pages screen's menu switch for built-in pages (ADR-0061).
 *
 * Switching a built-in page into or out of the top menu rewrites the site's
 * app settings (the kind-31990 event the Relays, Workshop and Miscellaneous
 * pages also write), the same way `useSitePlugins` does: the whole current
 * settings object with one field changed, signed by the admin, checked again
 * by the server. Nostr writes `showNostrLink`, its long-standing switch.
 */

import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { configKeys } from '@sdk/core/query/queryKeyFactory'
import { setBuiltInInMenu } from '@sdk/config/siteMenu'
import { submitAppSettings } from '@platform/web/app-settings/appSettingsSubmit'
import { useConfigQuery } from '@platform/web/config/publicConfigQuery'
import { signNostrEvent } from '@platform/web/ndkPublishContext'
import { createHandlerInfoEventData } from '@platform/web/nip89'
import type { BuiltInMenuKey } from './sitePages'

export interface SiteMenu {
	/** The built-in page being saved right now (`products`, `nostr`, …), if any. */
	busy: string | null
	/** Put a built-in page in the top menu, or take it out. Rejects with a readable message. */
	setInMenu: (key: BuiltInMenuKey, inMenu: boolean) => Promise<void>
}

export function useSiteMenu(): SiteMenu {
	const { data: config } = useConfigQuery()
	const queryClient = useQueryClient()
	const [busy, setBusy] = useState<string | null>(null)

	const setInMenu = async (key: BuiltInMenuKey, inMenu: boolean) => {
		if (!config?.appSettings || !config.appRelay) throw new Error('Site settings are still loading')
		const id = key.kind === 'nostr' ? 'nostr' : key.name
		setBusy(id)
		try {
			const settings = {
				...config.appSettings,
				handlerId: config.handlerId,
				...(key.kind === 'nostr' ? { showNostrLink: inMenu } : { menuBuiltIns: setBuiltInInMenu(config.appSettings, key.name, inMenu) }),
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

	return { busy, setInMenu }
}
