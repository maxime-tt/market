/**
 * Fake Auctions as a Plebeian plugin (ADR-0078).
 *
 * For test sites only. It runs fake-sats auctions of silly Bitcoin merch so
 * people can try bidding: the owner picks how many, which durations to mix and
 * over what time span, and the server publishes each lot when it is due. Lots
 * go to this site's own relay only, signed by a throwaway seller key the
 * plugin keeps on the server.
 */

import { z } from 'zod'
import { defineExtension } from '@sdk/core/extensions'

export const FAKE_AUCTIONS_PLUGIN_ID = 'plebeian.fake-auctions'
export const FAKE_AUCTIONS_VERSION = '0.1.0'

export const FakeAuctionsPublicConfigSchema = z.object({}).strict()

export type FakeAuctionsPublicConfig = z.infer<typeof FakeAuctionsPublicConfigSchema>

export const fakeAuctionsExtension = defineExtension<FakeAuctionsPublicConfig>({
	manifest: {
		id: FAKE_AUCTIONS_PLUGIN_ID,
		version: FAKE_AUCTIONS_VERSION,
		displayName: 'Fake Auctions',
		capabilities: ['admin:page', 'auctions:publish'],
		runtimes: ['server', 'client'],
		publicConfig: FakeAuctionsPublicConfigSchema,
	},
})
