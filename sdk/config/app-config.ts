/**
 * sdk/config/app-config.ts — the resolved public app-config state and the actions over it, on the generic
 * state primitive.
 *
 * The state moved here from `src/lib/stores/config.ts` and is one `createStateStore` instance; every action
 * reads or replaces it through `get`/`set`. The public surface the app already imports is unchanged —
 * `ConfigState`, `configStore`, `configActions` (every method) and `useConfig` keep the same semantics — so a
 * consumer sees no difference; only the mechanism underneath is now the shared primitive rather than a
 * hand-rolled `@tanstack/store` `Store`.
 *
 * This module holds no React and no `@tanstack/*`. Unlike the state modules rebuilt before it, `config` has
 * consumers that need a `@tanstack/store`-shaped object — several components read it with
 * `useStore(configStore, selector)` and several call `configStore.setState(...)` / read `configStore.state`
 * directly — so the `Store`-shaped adapter lives in `src/lib/stores/config.ts`, not here.
 *
 * This IS nostr-derived state: the config is the instance's nostr-published app-settings (kind 31990),
 * resolved server-side and fetched from `/api/config`, and consumers require cross-tree reactivity (the setup
 * redirect must react to a config change while the user stays on the route). Per the owner's ruling it
 * therefore gets a reactive binding, `platform/web/config/appConfigBinding.ts`.
 */
import { createStateStore } from '../core/state'
import type { StateStore } from '../core/state'
import type { PublicAppConfig } from './instance-config'
import type { Stage } from './constants'

export interface ConfigState {
	config: Partial<PublicAppConfig>
	isLoaded: boolean
}

const initialState: ConfigState = {
	config: {},
	isLoaded: false,
}

/**
 * The resolved app-config state, on the generic primitive. Exposed so a host can bridge it to its own
 * reactivity (`platform/web/config/appConfigBinding.ts`) or seed it; `src/lib/stores/config.ts` keeps the
 * `@tanstack/store`-shaped adapter consumers read with `useStore`. This module holds no React and no
 * `@tanstack/*`.
 */
export const configStore: StateStore<ConfigState> = createStateStore<ConfigState>({ initial: initialState })

export const configActions = {
	setConfig: (config: PublicAppConfig) => {
		configStore.set((state) => ({
			...state,
			config,
			isLoaded: true,
		}))
		return config
	},

	getAppRelay: () => {
		return configStore.get().config.appRelay
	},

	getStage: (): Stage => {
		return configStore.get().config.stage || 'development'
	},

	getAppPublicKey: () => {
		return configStore.get().config.appPublicKey
	},

	getAppSettings: () => {
		return configStore.get().config.appSettings
	},

	/**
	 * The admin's chain pin — the `params_version` of the chain generation this
	 * instance serves (`AppSettings.arenaParamsVersion`), or `null` when unset.
	 * See {@link getArenaParamsVersion}.
	 */
	getArenaParamsVersion: (): string | null => {
		return configStore.get().config.appSettings?.arenaParamsVersion ?? null
	},

	/**
	 * The generation this instance is FOLLOWING — the app's own record of the last
	 * generation it verified by lineage (`AppSettings.arenaParamsHeldVersion`),
	 * or `null` on a cold start. See {@link getArenaParamsHeldVersion}.
	 */
	getArenaParamsHeldVersion: (): string | null => {
		return configStore.get().config.appSettings?.arenaParamsHeldVersion ?? null
	},

	needsSetup: () => {
		return configStore.get().config.needsSetup
	},

	isConfigLoaded: () => {
		return configStore.get().isLoaded
	},
}

/**
 * Non-reactive accessor: the current app-config state merged with the actions. Kept for parity with the source
 * module; a component that must re-render on a config change uses the reactive binding in the platform layer
 * (`useAppConfigState`) instead.
 */
export const useConfig = () => {
	return {
		...configStore.get(),
		...configActions,
	}
}

/**
 * Non-reactive read of the admin's chain pin — the `params_version` of the chain
 * generation this instance serves (`AppSettings.arenaParamsVersion`).
 *
 * Returns the pinned value, or `null` when unset (absent, or an empty string).
 * Every arena terms read passes it to `selectNewestArenaParams` as
 * `expectVersion`: a pin that matches nothing makes the read REFUSE rather than
 * fall back to the tallest anchor, which is a retired generation's key.
 * See `sdk/commerce/auctions/arena/arenaParams.ts`.
 */
export const getArenaParamsVersion = (): string | null => configActions.getArenaParamsVersion()

/**
 * Non-reactive read of the generation this instance is FOLLOWING —
 * `AppSettings.arenaParamsHeldVersion`, the app's own record of the last
 * generation it verified by lineage (Item 7), or `null` on a cold start.
 *
 * This is the datum `selectNewestArenaParams` needs as `heldVersion`: a candidate
 * generation is adoptable only if its `prev_params_version` is this value. It sits
 * beside the pin (which seeds it when unset), not instead of it — the pin remains
 * the operator's override.
 *
 * An adopted generation is persisted by the app-settings publish path (kind 31990,
 * owner-signed) — the same path that saves the pin. This module only reads it.
 * See `sdk/commerce/auctions/arena/arenaParams.ts`.
 */
export const getArenaParamsHeldVersion = (): string | null => configActions.getArenaParamsHeldVersion()

/** A 64-character lowercase hex string — the shape of a chain `params_version`. */
const ARENA_PARAMS_VERSION_PATTERN = /^[0-9a-f]{64}$/

/** The outcome of validating the admin field: an accepted value, or a message to show. */
export type ArenaParamsVersionValidation = { ok: true; value: string | undefined } | { ok: false; error: string }

/**
 * Validate the admin's chain-pin field before it is saved.
 *
 * Accepts a 64-character lowercase hex `params_version`, or the empty string
 * (which means UNSET — follow the most recently published generation). Any
 * other value is refused WITH A MESSAGE so a typo cannot be saved to
 * app-settings and silently mis-pin the site. The same rule the schema applies
 * (`AppSettingsSchema.arenaParamsVersion`), with an operator-facing message.
 */
export function validateArenaParamsVersion(raw: string): ArenaParamsVersionValidation {
	const value = raw.trim()
	if (value === '') return { ok: true, value: undefined }
	if (!ARENA_PARAMS_VERSION_PATTERN.test(value)) {
		return {
			ok: false,
			error: 'Enter the 64-character lowercase hex params version, or leave it empty to follow the most recent generation.',
		}
	}
	return { ok: true, value }
}
