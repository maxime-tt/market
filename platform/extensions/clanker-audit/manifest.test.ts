import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseExtensionConfig } from '@sdk/core/extensions'
import { CLANKER_AUDIT_VERSION, clankerAuditExtension } from './manifest'

describe('clanker audit manifest', () => {
	test('matches the script version', () => {
		const script = readFileSync(join(import.meta.dir, 'clanker_audit.py'), 'utf8')
		expect(script).toContain(`VERSION = "${CLANKER_AUDIT_VERSION}"`)
	})
	test('defaults its public config and keeps the threat group off', () => {
		const parsed = parseExtensionConfig(clankerAuditExtension.manifest, { publicConfig: {} })
		expect(parsed.ok).toBe(true)
		if (parsed.ok) expect(parsed.value.publicConfig).toEqual({ schedule: 'Weekly, Monday 06:00', threatGroup: false })
		expect(parseExtensionConfig(clankerAuditExtension.manifest, { publicConfig: { threatGroup: true } }).ok).toBe(false)
	})
})
