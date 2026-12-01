import { describe, expect, test } from 'bun:test'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

const SDK_ROOT = resolve(import.meta.dir)
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts'])
const TEST_FILE = /(?:\.test|\.spec)\.(?:ts|tsx|mts|cts)$/
const IMPORT_SPECIFIER = /\bfrom\s*['"]([^'"]+)['"]|\bimport\s*(?:\(\s*)?['"]([^'"]+)['"]/g
const FORBIDDEN_MODULES = /^(?:react|react-dom|@tanstack\/|@\/|@ui\/|@platform\/)/
// sdk/ is framework- and client-free: a relay-client package import here would put a concrete
// transport type back into the read/publish contracts (D1 seam `d1-neutral-seam`).
const FORBIDDEN_PACKAGES = /^@nostr-dev-kit\//

// The four relay-read modules are a deliberately unwired, read-only legacy NIP-60 importer
// (kind-17375 wallet events), retained for a future one-way "import legacy wallet" feature
// (see `platform/web/wallet/walletOps.ts`). NIP-60 is not a wallet authority: only the wallet
// barrel and the importer's own files may reference them, and no other production module may
// import them.
const LEGACY_IMPORTER_DIR = join(SDK_ROOT, 'commerce', 'payments', 'wallet')
const LEGACY_IMPORTER_MODULES = ['nip60WalletEvent', 'nip60WalletEventSource', 'walletKeyMigration', 'walletEventReader'] as const
const LEGACY_IMPORTER_PATHS = new Set(LEGACY_IMPORTER_MODULES.map((name) => join(LEGACY_IMPORTER_DIR, name)))

async function listSourceFiles(directory: string): Promise<string[]> {
	const entries = await readdir(directory, { withFileTypes: true })
	const nested = await Promise.all(
		entries.map(async (entry) => {
			const fullPath = join(directory, entry.name)
			if (entry.isDirectory()) return listSourceFiles(fullPath)
			const extension = entry.name.slice(entry.name.lastIndexOf('.'))
			return SOURCE_EXTENSIONS.has(extension) && !TEST_FILE.test(entry.name) ? [fullPath] : []
		}),
	)
	return nested.flat()
}

describe('SDK dependency boundary', () => {
	test('production SDK modules do not depend on UI, Platform, React, or TanStack React', async () => {
		const files = await listSourceFiles(SDK_ROOT)
		const violations: string[] = []

		for (const file of files) {
			const source = await readFile(file, 'utf8')
			for (const match of source.matchAll(IMPORT_SPECIFIER)) {
				const specifier = match[1] ?? match[2]
				if (!specifier) continue
				if (FORBIDDEN_MODULES.test(specifier)) {
					violations.push(`${relative(SDK_ROOT, file)} imports ${specifier}`)
					continue
				}
				if (specifier.startsWith('.')) {
					const importedPath = resolve(file, '..', specifier)
					const rel = relative(SDK_ROOT, importedPath)
					if (rel === '..' || rel.startsWith(`..${sep}`)) {
						violations.push(`${relative(SDK_ROOT, file)} escapes sdk/: ${specifier}`)
					}
				}
			}
		}

		expect(violations).toEqual([])
	})

	test('production SDK modules do not import relay-client packages', async () => {
		const files = await listSourceFiles(SDK_ROOT)
		const violations: string[] = []

		for (const file of files) {
			const source = await readFile(file, 'utf8')
			for (const match of source.matchAll(IMPORT_SPECIFIER)) {
				const specifier = match[1] ?? match[2]
				if (specifier && FORBIDDEN_PACKAGES.test(specifier)) {
					violations.push(`${relative(SDK_ROOT, file)} imports ${specifier}`)
				}
			}
		}

		expect(violations).toEqual([])
	})

	test('only the barrel and the legacy importer files themselves reference the retained NIP-60 read modules', async () => {
		const files = await listSourceFiles(SDK_ROOT)
		const allowed = new Set<string>([
			...LEGACY_IMPORTER_MODULES.map((name) => join(LEGACY_IMPORTER_DIR, `${name}.ts`)),
			join(LEGACY_IMPORTER_DIR, 'index.ts'),
		])
		const violations: string[] = []

		for (const file of files) {
			if (allowed.has(file)) continue
			const source = await readFile(file, 'utf8')
			for (const match of source.matchAll(IMPORT_SPECIFIER)) {
				const specifier = match[1] ?? match[2]
				if (!specifier) continue
				if (!specifier.startsWith('@sdk/') && !specifier.startsWith('.')) continue
				const target = specifier.startsWith('@sdk/')
					? resolve(SDK_ROOT, specifier.slice('@sdk/'.length))
					: resolve(file, '..', specifier)
				if (LEGACY_IMPORTER_PATHS.has(target.replace(/\.(?:ts|tsx|mts|cts)$/, ''))) {
					violations.push(`${relative(SDK_ROOT, file)} imports ${specifier}`)
				}
			}
		}

		expect(violations).toEqual([])
	})
})
