/**
 * Security Audit as a Plebeian plugin (ADR-0060).
 *
 * Optional: an instance without it loses nothing. The audit itself is the
 * Python script beside this file, run by a systemd timer as root; the server
 * runtime serves its report to admins, the client runtime draws it on
 * /admin/security. Kept self-contained so it can later move into a napplet.
 */

import { z } from 'zod'
import { defineExtension } from '@sdk/core/extensions'

export const SECURITY_AUDIT_VERSION = '1.5.0'

export const SecurityAuditPublicConfigSchema = z
	.object({
		/** Shown on the Security page; the timer itself is set in systemd. */
		schedule: z.string().min(1).default('Weekly, Monday 06:00'),
		/** The group a future release will share threats through. Off until that ships. */
		threatGroup: z.literal(false).default(false),
	})
	.strict()

export type SecurityAuditPublicConfig = z.infer<typeof SecurityAuditPublicConfigSchema>

export const securityAuditExtension = defineExtension<SecurityAuditPublicConfig>({
	manifest: {
		id: 'plebeian.security-audit',
		version: SECURITY_AUDIT_VERSION,
		displayName: 'Security Audit',
		capabilities: ['security:audit', 'admin:page'],
		runtimes: ['server', 'client'],
		publicConfig: SecurityAuditPublicConfigSchema,
	},
})
