/**
 * `turn.ts` — the credential half of the seller's TURN path.
 *
 * The HMAC vectors here were produced independently, with OpenSSL:
 *
 *     printf '%s' '1700000000:alice' | openssl dgst -sha1 -hmac 'testsecret' -binary | openssl base64 -A
 *
 * Pinning them means a change to the digest, the encoding or the username
 * layout fails here rather than as an unexplained ICE failure in a browser.
 *
 * The failure cases matter as much as the success case: a missing, empty or
 * unreadable secret must yield nothing at all. A deployment that hands out
 * credentials signed with the wrong secret looks like a broken network, which
 * is far harder to diagnose than no TURN configuration.
 */

import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	TURN_CREDENTIAL_TTL_SECONDS,
	mintTurnCredentials,
	readTurnSecret,
	sellerTurnCredentials,
	turnConfigFromEnv,
	type TurnConfig,
} from './turn'

const dirs: string[] = []

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A secret file the current user owns, exactly as the service has it. */
function secretFile(contents: string): string {
	const dir = mkdtempSync(join(tmpdir(), 'turn-'))
	dirs.push(dir)
	const path = join(dir, 'turn.secret')
	writeFileSync(path, contents, { mode: 0o600 })
	return path
}

const config = (secretFile: string, urls = ['turn:turn.example.org:3478?transport=udp']): TurnConfig => ({
	urls,
	secretFile,
})

describe('turn > mintTurnCredentials', () => {
	test('matches the OpenSSL vector for the username layout and HMAC', () => {
		const credentials = mintTurnCredentials(config('/unused'), 'testsecret', {
			name: 'alice',
			ttlSeconds: 1000,
			now: 1699999000,
		})
		expect(credentials.username).toBe('1700000000:alice')
		expect(credentials.credential).toBe('xZKofrfxA71u/OUNpsn3mAi1q24=')
	})

	test('matches a second vector, so the first is not a coincidence of one secret', () => {
		const credentials = mintTurnCredentials(config('/unused'), 's3cr3t-value', {
			name: 'bob',
			ttlSeconds: 1000,
			now: 1699999000,
		})
		expect(credentials.username).toBe('1700000000:bob')
		expect(credentials.credential).toBe('qLaPKYaofgZyH9475mi4bozFNfM=')
	})

	test('the expiry embedded in the username is now + ttl, and defaults to the module TTL', () => {
		const at = 1_700_000_000
		const short = mintTurnCredentials(config('/unused'), 's', { name: 'x', ttlSeconds: 60, now: at })
		expect(short.username.split(':')[0]).toBe(String(at + 60))
		const defaulted = mintTurnCredentials(config('/unused'), 's', { name: 'x', now: at })
		expect(defaulted.username.split(':')[0]).toBe(String(at + TURN_CREDENTIAL_TTL_SECONDS))
	})

	test('the default TTL is an hour — long enough for a stream, short enough to expire', () => {
		expect(TURN_CREDENTIAL_TTL_SECONDS).toBe(3600)
	})

	test('carries the configured URLs through unchanged', () => {
		const urls = ['turn:t.example.org:3478?transport=udp', 'turns:t.example.org:5349?transport=tcp']
		const credentials = mintTurnCredentials(config('/unused', urls), 's', { name: 'x', now: 1 })
		expect(credentials.urls).toEqual(urls)
	})

	test('two mints a second apart differ: the credential is not a constant', () => {
		const first = mintTurnCredentials(config('/unused'), 's', { name: 'x', now: 1_700_000_000 })
		const second = mintTurnCredentials(config('/unused'), 's', { name: 'x', now: 1_700_000_001 })
		expect(first.credential).not.toBe(second.credential)
	})
})

describe('turn > readTurnSecret', () => {
	test('reads a value, tolerating the trailing newline a text editor leaves', () => {
		expect(readTurnSecret(config(secretFile('abc123\n')))).toBe('abc123')
	})

	test('a file of only whitespace is not a secret', () => {
		expect(readTurnSecret(config(secretFile('   \n\t\n')))).toBeNull()
	})

	test('a missing file yields null rather than throwing', () => {
		expect(readTurnSecret(config('/nonexistent/turn.secret'))).toBeNull()
	})
})

describe('turn > sellerTurnCredentials', () => {
	test('mints from a real file', () => {
		const credentials = sellerTurnCredentials(config(secretFile('testsecret\n')), {
			name: 'seller',
			ttlSeconds: 1000,
			now: 1699999000,
		})
		expect(credentials?.username).toBe('1700000000:seller')
		expect(credentials?.credential).toBe('Z0CX6U7BqRNMc4K6n63PbkpJ9KA=')
	})

	test('no configuration means no credential — never a fallback', () => {
		expect(sellerTurnCredentials(null, { name: 'seller' })).toBeNull()
	})

	test('an unreadable secret file means no credential', () => {
		expect(sellerTurnCredentials(config('/nonexistent/turn.secret'), { name: 'seller' })).toBeNull()
	})
})

describe('turn > turnConfigFromEnv', () => {
	test('absent or partial configuration is off', () => {
		expect(turnConfigFromEnv({})).toBeNull()
		expect(turnConfigFromEnv({ TURN_URLS: 'turn:h:3478' })).toBeNull()
		expect(turnConfigFromEnv({ TURN_SECRET_FILE: '/s' })).toBeNull()
	})

	test('parses a comma list, trims it and drops empty entries', () => {
		const parsed = turnConfigFromEnv({
			TURN_URLS: ' turn:a:3478?transport=udp , ,turn:b:3478?transport=tcp ',
			TURN_SECRET_FILE: ' /etc/plebeian/turn.secret ',
		})
		expect(parsed).toEqual({
			urls: ['turn:a:3478?transport=udp', 'turn:b:3478?transport=tcp'],
			secretFile: '/etc/plebeian/turn.secret',
		})
	})
})
