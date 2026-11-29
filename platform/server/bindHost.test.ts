import { describe, expect, test } from 'bun:test'
import { bindHostFromEnv } from './bindHost'

describe('bindHostFromEnv', () => {
	test('unset or blank keeps the default bind (all interfaces)', () => {
		expect(bindHostFromEnv(undefined)).toBeUndefined()
		expect(bindHostFromEnv('')).toBeUndefined()
		expect(bindHostFromEnv('   ')).toBeUndefined()
	})

	test('uses the given address', () => {
		expect(bindHostFromEnv('127.0.0.1')).toBe('127.0.0.1')
		expect(bindHostFromEnv(' ::1 ')).toBe('::1')
	})

	test('a server bound to 127.0.0.1 answers on loopback', async () => {
		const server = Bun.serve({ port: 0, hostname: bindHostFromEnv('127.0.0.1'), fetch: () => new Response('ok') })
		try {
			expect(server.hostname).toBe('127.0.0.1')
			expect(await (await fetch(`http://127.0.0.1:${server.port}/`)).text()).toBe('ok')
		} finally {
			server.stop(true)
		}
	})
})
