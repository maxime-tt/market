import { Relay } from 'nostr-tools'
import type { NostrEventLike } from '@sdk/core'
import {
	determineStage,
	getAppPublicKeyOrThrow,
	getAppSettings,
	getInstanceConfig,
	resolveCvmServerPubkey,
	isEventHandlerReady,
	NIP46_RELAY_URL,
	RELAY_URL,
	setAppSettings,
} from '../runtime'
import { getEventHandler } from '../EventHandler'
import type { PublicAppConfigWithAuctionSearch } from '@platform/auctionSearchConfig'
import type { PublicAppConfigWithBrowseSearch } from '@platform/browseSearchConfig'
import { PUBLIC_CONFIG_SCHEMA_VERSION } from '@sdk/core/publicConfig'
import { AppSettingsSchema } from '@sdk/config/schemas/app'
import { resolveBrowseSearchSettings } from './browseSearch'
import { resolveAuctionSearchSettings } from './auctionSearch'
import { buildRelayHealthRoutes, loadRelayHealthReport, resolvePublicRelays } from './relayHealth'
import type { BunRoutes } from './types'

interface BootstrapSetupRequest {
	settings: unknown
	admins: unknown
	editors: unknown
}

function isHexPubkey(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value)
}

/**
 * The body of `/api/config`. Also embedded in server-rendered pages
 * (ADR-0048), so their render and the browser's first render use the same
 * config.
 */
export function buildPublicConfig(): PublicAppConfigWithBrowseSearch & PublicAppConfigWithAuctionSearch {
	const appSettings = getAppSettings()
	const stage = determineStage()
	const instance = getInstanceConfig()
	const config: PublicAppConfigWithBrowseSearch & PublicAppConfigWithAuctionSearch = {
		schemaVersion: PUBLIC_CONFIG_SCHEMA_VERSION,
		...instance,
		// The owner may let the relay monitor pick these (ADR-0035).
		publicRelays: resolvePublicRelays(instance.publicRelays, appSettings, loadRelayHealthReport()).relays,
		appRelay: RELAY_URL as string,
		stage,
		nip46Relay: NIP46_RELAY_URL,
		appSettings,
		appPublicKey: getAppPublicKeyOrThrow(),
		cvmServerPubkey: resolveCvmServerPubkey(),
		needsSetup: !appSettings,
		serverReady: isEventHandlerReady(),
		appRelayWritesOnly: process.env.APP_RELAY_WRITES_ONLY === 'true',
		externalZapRelaysEnabled: stage === 'production' || (stage === 'development' && process.env.LOCAL_RELAY_ONLY !== 'true'),
		// Read from the SERVER's environment: the client cannot see the server's
		// loopback, so the host resolves the provider and the base it must post to.
		// Unset resolves to `local` — the pre-existing behaviour.
		browseSearch: resolveBrowseSearchSettings(),
		// The lots index has its OWN switch: either feature can be deployed
		// without the other. Unset also resolves to `local` — no route, no dial.
		auctionsSearch: resolveAuctionSearchSettings(),
		// Bumping it makes every browser drop its saved relay events once (ADR-0031).
		eventCacheEpoch: process.env.EVENT_CACHE_EPOCH?.trim() || undefined,
	}
	return config
}

export const configRoutes: BunRoutes = {
	...buildRelayHealthRoutes({ manualRelays: () => getInstanceConfig().publicRelays, appSettings: () => getAppSettings() }),
	'/api/config': {
		GET: () => Response.json(buildPublicConfig()),
	},
	'/api/setup': {
		POST: async (request) => {
			if (!isEventHandlerReady()) return Response.json({ error: 'Server is still initializing' }, { status: 503 })

			const handler = getEventHandler()
			if (!handler.isBootstrapMode()) return Response.json({ error: 'Initial setup is no longer available' }, { status: 403 })

			let payload: BootstrapSetupRequest
			try {
				payload = (await request.json()) as BootstrapSetupRequest
			} catch {
				return Response.json({ error: 'Invalid JSON request body' }, { status: 400 })
			}

			const settingsResult = AppSettingsSchema.safeParse(payload.settings)
			if (!settingsResult.success || !isHexPubkey(settingsResult.data.ownerPk)) {
				return Response.json({ error: 'Invalid app settings or owner public key' }, { status: 400 })
			}

			if (
				!Array.isArray(payload.admins) ||
				!payload.admins.every(isHexPubkey) ||
				!Array.isArray(payload.editors) ||
				!payload.editors.every(isHexPubkey)
			) {
				return Response.json({ error: 'Invalid admin or editor public key' }, { status: 400 })
			}

			const appPubkey = getAppPublicKeyOrThrow()
			const timestamp = Math.floor(Date.now() / 1000)
			const settings = { ...settingsResult.data, handlerId: getInstanceConfig().handlerId }
			const eventTemplates = [
				{ kind: 30000, created_at: timestamp, tags: [['d', 'admins'], ...payload.admins.map((pubkey) => ['p', pubkey])], content: '' },
				{ kind: 30000, created_at: timestamp, tags: [['d', 'editors'], ...payload.editors.map((pubkey) => ['p', pubkey])], content: '' },
				{
					kind: 31990,
					created_at: timestamp,
					tags: [['d', settings.handlerId]],
					content: JSON.stringify(settings),
				},
			]

			const signedEvents = eventTemplates.map((template) => {
				const processed = handler.processEvent({ ...template, pubkey: appPubkey } as unknown as NostrEventLike)
				if (!processed.signedEvent) throw new Error(processed.validationResult.reason || 'Setup event was rejected')
				return processed.signedEvent
			})

			try {
				const relay = await Relay.connect(RELAY_URL as string)
				for (const event of signedEvents) await relay.publish(event as Parameters<typeof relay.publish>[0])
				relay.close()
				setAppSettings(settings)
				return Response.json({ ok: true })
			} catch (error) {
				return Response.json({ error: error instanceof Error ? error.message : 'Failed to publish setup events' }, { status: 502 })
			}
		},
	},
}
