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
	/**
	 * WHICH CHAIN GENERATION THIS INSTANCE SERVES (see `selectNewestArenaParams`).
	 *
	 * Every `arena init` rotates the terms, so a relay accumulates a reading per
	 * generation. A reader that ranked by anchored HEIGHT alone could pick a
	 * RETIRED chain — a dead generation usually has the tallest anchor precisely
	 * because it ran longest (measured 2026-12-04: a retired chain at 34600
	 * against the live chain's 5100) — and then lock a bid to a group key this
	 * instance's validators do not hold.
	 *
	 * The value is the `params_version` the chain publishes inside its kind-1448
	 * terms: the sha256 of the committed params, which two readings of the same
	 * chain state share.
	 *
	 *   - SET: the terms read is PINNED to this generation. A reading that does
	 *     not carry it is ignored, and if none matches the read REFUSES rather
	 *     than falling back — a bid locked to a foreign chain's key is worse than
	 *     a bid not placed.
	 *   - UNSET: the read follows the chain by LINEAGE — the newest generation
	 *     whose `prev_params_version` is the generation this instance holds
	 *     (`arenaParamsHeldVersion` below), never "the most recently published".
	 *     With nothing held (a cold start) the read refuses to auto-follow a
	 *     linked chain and asks for a pin seed.
	 */
	arenaParamsVersion: z
		.string()
		.regex(/^[0-9a-f]{64}$/)
		.optional(),
	/**
	 * THE GENERATION THIS INSTANCE IS FOLLOWING — the app's own record, beside the
	 * operator's pin above.
	 *
	 * `params_version` of the last generation the read verified by **lineage**
	 * (`selectNewestArenaParams`, Item 7): the next generation it will adopt is the
	 * one whose `prev_params_version` equals this value. It is the datum the
	 * anti-takeover rule needs, and the reason a cold start can be told apart from
	 * a repoint.
	 *
	 * Persisted in the same app-settings document as the pin (published as the
	 * instance's kind-31990 and resolved server-side), so it travels the same
	 * route; `getArenaParamsHeldVersion` reads it. This field is the SEED every
	 * browser receives. A generation is ADOPTED by a reading client, which cannot
	 * republish the owner's document, so the adopted generation is also recorded
	 * by that device (`setArenaParamsHeldVersion`, device storage) and the
	 * device's own newer record answers first. A device with neither is a cold start.
	 *
	 *   - SET: the read adopts only a generation that links to it.
	 *   - UNSET: a cold start. A chain that has links is refused
	 *     (`arena.params.unseeded`) until an operator pins once — the pin holds
	 *     the site on one generation while lineage can be established — and a
	 *     chain from before lineage (no `prev` anywhere) is still followed by
	 *     recency.
	 */
	arenaParamsHeldVersion: z
		.string()
		.regex(/^[0-9a-f]{64}$/)
		.optional(),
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
