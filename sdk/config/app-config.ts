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

/**
 * WHERE THE HELD GENERATION LIVES.
 *
 * `AppSettings.arenaParamsHeldVersion` is the operator-published seed (it travels
 * in the owner-signed kind-31990 and reaches every browser through
 * `/api/config`). But a generation is ADOPTED by a reading client — this browser
 * — and a reader cannot republish the owner's settings document: it holds no
 * owner key, and a server that republished a client's claim would hand the
 * anti-takeover root to anyone who can reach it. So the adopted generation is
 * recorded on this device, beside the published seed, and read back on every
 * arena terms read.
 *
 * Fail-closed by construction: a record that cannot be written or read answers
 * the published seed (or `null`), and `null` is the cold start — the selector
 * then refuses a linked chain rather than adopting one by recency. It never
 * invents a generation.
 */
const ARENA_PARAMS_HELD_STORAGE_KEY = 'arena_params_held_version_v1'

/** The device's record, or `null` when it has none (or the storage is unavailable). */
function storedArenaParamsHeldVersion(): string | null {
	try {
		if (typeof localStorage === 'undefined') return null
		const raw = localStorage.getItem(ARENA_PARAMS_HELD_STORAGE_KEY)
		return raw !== null && ARENA_PARAMS_VERSION_PATTERN.test(raw) ? raw : null
	} catch {
		// Disabled storage is health, not a decision: fall back to the seed.
		return null
	}
}

/** Persist (or clear) the device's record. A failure is swallowed: the in-memory hold stands. */
function writeStoredArenaParamsHeldVersion(version: string | null): void {
	try {
		if (typeof localStorage === 'undefined') return
		if (version === null) localStorage.removeItem(ARENA_PARAMS_HELD_STORAGE_KEY)
		else localStorage.setItem(ARENA_PARAMS_HELD_STORAGE_KEY, version)
	} catch {
		// Quota/denied: the app-settings state above still answers this session,
		// and `setArenaParamsHeldVersion` retries the write on the next adoption.
	}
}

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
	 *
	 * This device's own adopted record answers first, then the published seed.
	 */
	getArenaParamsHeldVersion: (): string | null => {
		return storedArenaParamsHeldVersion() ?? configStore.get().config.appSettings?.arenaParamsHeldVersion ?? null
	},

	/**
	 * Record the generation an arena terms read just ADOPTED, so the next read
	 * follows from it (`selectNewestArenaParams`'s `heldVersion`). See
	 * {@link setArenaParamsHeldVersion}.
	 */
	setArenaParamsHeldVersion: (version: string | null): void => {
		const next = typeof version === 'string' ? version.trim() : null
		// Never persist a value that cannot be a generation id: the schema would
		// reject it, and a malformed hold would silently refuse every chain.
		if (next !== null && !ARENA_PARAMS_VERSION_PATTERN.test(next)) return
		// Idempotent against DURABLE state, not against the read: a write that
		// failed last time is retried on the next adoption instead of being
		// short-circuited by the in-memory value.
		if (next !== null && storedArenaParamsHeldVersion() === next) return
		configStore.set((state) => {
			const settings = state.config.appSettings
			// There is no settings document to amend before the config resolves;
			// the device record below still carries the hold.
			if (!settings) return state
			return {
				...state,
				config: { ...state.config, appSettings: { ...settings, arenaParamsHeldVersion: next ?? undefined } },
			}
		})
		writeStoredArenaParamsHeldVersion(next)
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
  * Read order: this device's own record of the generation it last adopted, then
  * the operator-published seed (`AppSettings.arenaParamsHeldVersion`, carried in
  * the owner-signed kind-31990). A device with neither is a cold start. The
  * adopted generation is recorded by {@link setArenaParamsHeldVersion}.
  * See `sdk/commerce/auctions/arena/arenaParams.ts`.
  */
export const getArenaParamsHeldVersion = (): string | null => configActions.getArenaParamsHeldVersion()

/**
 * Record the generation an arena terms read just adopted (`params_version`).
 *
 * Called by the production terms read (`createWebArenaParamsRead`) for a
 * selection that ADOPTED a generation — never for a refusal, a cold-start
 * refusal, or an empty read. Idempotent (a hold already durable is a no-op), and
 * it refuses a value that is not a 64-hex generation rather than persisting
 * garbage.
 *
 * The write is saved to this device first and amended into the resolved
 * app-settings state beside it; a failed write keeps the in-session hold and is
 * retried on the next adoption. See {@link configActions.setArenaParamsHeldVersion}.
 */
export const setArenaParamsHeldVersion = (version: string | null): void => configActions.setArenaParamsHeldVersion(version)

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
