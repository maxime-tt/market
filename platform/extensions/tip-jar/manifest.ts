/**
 * Tip Jar as a Plebeian plugin (ADR-0061).
 *
 * Optional: a site without it has no /tip page. The protocol lives in
 * `sdk/core/tip/`; the server runtime hands out onchain addresses
 * (`platform/server/http/tipJar.ts`), the client runtime draws /tip and
 * /admin/tip-jar.
 */

import { z } from 'zod'
import { defineExtension } from '@sdk/core/extensions'
import { TIP_JAR_PLUGIN_ID } from '@sdk/core/tip/tipJar'

export const TIP_JAR_VERSION = '0.1.0'

export const TipJarPublicConfigSchema = z.object({}).strict()

export type TipJarPublicConfig = z.infer<typeof TipJarPublicConfigSchema>

export const tipJarExtension = defineExtension<TipJarPublicConfig>({
	manifest: {
		id: TIP_JAR_PLUGIN_ID,
		version: TIP_JAR_VERSION,
		displayName: 'Tip Jar',
		capabilities: ['admin:page', 'public:page', 'payments:receive'],
		runtimes: ['server', 'client'],
		publicConfig: TipJarPublicConfigSchema,
	},
})
