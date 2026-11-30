import { z } from 'zod'
import { isSafeHref } from '@sdk/commerce/storefront/storefrontPage'

export const WebUrlSchema = z
	.string()
	.url()
	.refine((value) => ['http:', 'https:'].includes(new URL(value).protocol), 'Must use HTTP or HTTPS')
export const RelayUrlSchema = z
	.string()
	.url()
	.refine((value) => ['ws:', 'wss:'].includes(new URL(value).protocol), 'Must use WS or WSS')

/**
 * An instance's own image reference — the app-settings `picture` and `banner`.
 *
 * These are not arbitrary web URLs. A self-hosted instance must be able to point
 * at its own bundled art (`/images/logo.svg`, served by the app) instead of a
 * third-party marketplace's logo, so the rule is the storefront's own media gate
 * (`isSafeHref`), not a second one: an absolute `https:` URL or an in-app
 * absolute path. `javascript:`, `data:`, `blob:`, bare `http:` and
 * protocol-relative `//host` are all refused.
 */
export const InstanceImageUrlSchema = z
	.string()
	.refine(isSafeHref, { message: 'Must be an https:// URL or an in-app path starting with /' })

export const SocialLinksSchema = z.object({
	twitter: WebUrlSchema.optional(),
	newsletter: WebUrlSchema.optional(),
	telegram: WebUrlSchema.optional(),
	github: WebUrlSchema.optional(),
	nostr: WebUrlSchema.optional(),
})

/** How the instance picks its public read relays (ADR-0035). Absent means `manual`. */
export const RelaySelectionSchema = z.object({
	mode: z.enum(['manual', 'top', 'uptime']),
	topN: z.number().int().min(1).max(6),
	minUptime: z.number().min(50).max(100),
	pinned: z.array(RelayUrlSchema).max(6),
	banned: z.array(RelayUrlSchema).max(100),
})

/**
 * A Workshop plugin this site has added (ADR-0060). The id is the plugin's
 * manifest id (`plebeian.security-audit`). Absent from the list means not added.
 */
export const PluginSettingSchema = z.object({
	id: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,62}$/),
	enabled: z.boolean(),
	addedAt: z.number().int().nonnegative().optional(),
	version: z.string().max(32).optional(),
})

export const AppSettingsSchema = z.object({
	name: z.string(),
	displayName: z.string(),
	picture: InstanceImageUrlSchema,
	banner: InstanceImageUrlSchema,
	ownerPk: z.string(),
	allowRegister: z.boolean(),
	defaultCurrency: z.string(),
	contactEmail: z
		.string()
		.optional()
		.transform((val) => val || undefined),
	blossom_server: z.string().url().optional(),
	nip96_server: z.string().url().optional(),
	showNostrLink: z.boolean().optional().default(false),
	handlerId: z.string().min(1).optional(),
	siteUrl: WebUrlSchema.optional(),
	publicRelays: z.array(RelayUrlSchema).optional(),
	trustedMints: z.array(WebUrlSchema).optional(),
	bugRelay: RelayUrlSchema.optional(),
	termsUrl: WebUrlSchema.optional(),
	socialLinks: SocialLinksSchema.optional(),
	supportContact: z.string().min(1).optional(),
	relaySelection: RelaySelectionSchema.optional(),
	plugins: z.array(PluginSettingSchema).max(50).optional(),
	/**
	 * Tip Jar (ADR-0062): the dedicated tip wallet's Nostr key. Tips are zaps
	 * to this key's Lightning address; it, with the owner, signs the spend
	 * ledger. Kept apart from every auction and shop wallet.
	 */
	tipJar: z
		.object({
			pubkey: z.string().regex(/^[0-9a-f]{64}$/),
			/** Lifetime sats for FUELLED_BY.md and code-comment credit (default 10,000). */
			creditThresholdSats: z.number().int().min(21).max(100_000_000).optional(),
		})
		.optional(),
	/**
	 * Built-in pages in the top menu, in order (ADR-0061, `sdk/config/siteMenu.ts`).
	 * Plain names rather than an enum, so a name a newer build adds never makes
	 * an older build reject the whole settings event; unknown names are skipped.
	 */
	menuBuiltIns: z
		.array(z.string().regex(/^[a-z0-9-]{1,30}$/))
		.max(20)
		.optional(),
})

export const ExtendedSettingsSchema = z.object({
	extended_field: z.string().optional(),
})

export type AppSettings = z.infer<typeof AppSettingsSchema>
export type PluginSetting = z.infer<typeof PluginSettingSchema>
export type SocialLinks = z.infer<typeof SocialLinksSchema>
export type ExtendedSettings = z.infer<typeof ExtendedSettingsSchema>
