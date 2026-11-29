import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseExtensionConfig } from '@sdk/core/extensions'
import { SECURITY_AUDIT_VERSION, securityAuditExtension } from './manifest'

describe('security audit manifest', () => {
	test('matches the script version', () => {
		const script = readFileSync(join(import.meta.dir, 'security_audit.py'), 'utf8')
		expect(script).toContain(`VERSION = "${SECURITY_AUDIT_VERSION}"`)
	})
	test('defaults its public config and keeps the threat group off', () => {
		const parsed = parseExtensionConfig(securityAuditExtension.manifest, { publicConfig: {} })
		expect(parsed.ok).toBe(true)
		if (parsed.ok) expect(parsed.value.publicConfig).toEqual({ schedule: 'Weekly, Monday 06:00', threatGroup: false })
		expect(parseExtensionConfig(securityAuditExtension.manifest, { publicConfig: { threatGroup: true } }).ok).toBe(false)
	})
})
