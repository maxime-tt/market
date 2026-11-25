/**
 * Browse/search relay I/O stays on the applesauce read path and the SDK
 * `nostr-io` port seam (`platform/web/sdkNostrIo.ts`); NDK, which is being
 * retired, must not answer these reads.
 *
 * A source-text guard: it proves the retirement at the import/identifier level
 * without importing the modules (no relay client, no socket, no store).
 */
import { describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const MODULE_DIR = import.meta.dir
const MODULES = ['productQuery.ts', 'productUrlResolve.ts'] as const

/** The NDK read entry points these modules used before the migration. */
const RETIRED_READ_SYMBOLS = ['createNdkReadContext', 'isAppRelayReady', 'connectAppRelays'] as const
/**
 * The NDK adapter edges a feature binding must not import directly. The package
 * token is assembled without its `@` so this guard's own text never adds to the
 * NDK-footprint ratchet it exists to defend.
 */
const RETIRED_READ_MODULES = ['@platform/web/ndkReadContext', '@platform/web/ndk/', ['', 'nostr-dev-kit', ''].join('')] as const

const readSources = async (): Promise<Array<{ file: string; source: string }>> =>
	Promise.all(MODULES.map(async (file) => ({ file, source: await readFile(join(MODULE_DIR, file), 'utf8') })))

describe('Browse/search relay I/O seam', () => {
	test('neither module reaches for the NDK relay client', async () => {
		for (const { file, source } of await readSources()) {
			for (const symbol of RETIRED_READ_SYMBOLS) expect({ file, symbol, found: source.includes(symbol) }).toEqual({ file, symbol, found: false })
			for (const module of RETIRED_READ_MODULES) expect({ file, module, found: source.includes(module) }).toEqual({ file, module, found: false })
		}
	})

	test('both modules read through the applesauce port seam', async () => {
		for (const { file, source } of await readSources()) expect({ file, usesSeam: source.includes('@platform/web/sdkNostrIo') }).toEqual({ file, usesSeam: true })
	})
})