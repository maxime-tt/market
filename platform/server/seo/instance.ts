/**
 * platform/server/seo/instance.ts — server-controlled facts the SEO pages use
 * (ADR-0048): the public origin, the instance name and the public relays.
 * None of them comes from the request.
 */
import { resolveServerOrigins, type ServerOriginsEnv } from '@sdk/commerce/products/ogTags'
import { resolveExplicitRelays } from '@sdk/core/relay-policy'
import { PORT, RELAY_URL, determineStage, getAppSettings, getInstanceConfig } from '../runtime'
import { loadRelayHealthReport, resolvePublicRelays } from '../http/relayHealth'

/** Shell and public origins from `APP_SHELL_ORIGIN` / `APP_PUBLIC_ORIGIN`, else loopback. */
export function serverOrigins(): { shellOrigin: string; publicOrigin: string } {
	return resolveServerOrigins(
		{ APP_SHELL_ORIGIN: process.env.APP_SHELL_ORIGIN, APP_PUBLIC_ORIGIN: process.env.APP_PUBLIC_ORIGIN } satisfies ServerOriginsEnv,
		PORT,
	)
}

/** The instance name the client shows (platform/web/config/instanceName.ts). */
export function instanceName(): string {
	const settings = getAppSettings() as { displayName?: string | null; name?: string | null } | null | undefined
	return settings?.displayName?.trim() || settings?.name?.trim() || 'Plebeian Market'
}

/**
 * The public relays a browser on this instance reads, besides the app relay:
 * the `/api/config` list run through the browser's own read policy
 * (`resolveExplicitRelays`), so a `development` instance reads the app relay
 * only, as its browsers do. Empty when config is not loaded yet.
 */
export function publicRelays(): readonly string[] {
	try {
		const configured = resolvePublicRelays(getInstanceConfig().publicRelays, getAppSettings(), loadRelayHealthReport()).relays
		return browserPublicRelays(determineStage(), RELAY_URL, configured)
	} catch {
		return []
	}
}

/** The browser's read set for a stage, minus the app relay (asked separately). */
export function browserPublicRelays(
	stage: Parameters<typeof resolveExplicitRelays>[0]['stage'],
	appRelay: string | undefined,
	configured: readonly string[],
): string[] {
	return resolveExplicitRelays({ stage, mainRelay: appRelay, publicRelays: [...configured] }).filter((url) => url !== appRelay)
}
