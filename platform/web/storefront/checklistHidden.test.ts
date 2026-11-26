import { describe, expect, test } from 'bun:test'
import { isChecklistHidden, setChecklistHidden } from './checklistHidden'

function memoryStorage() {
	const map = new Map<string, string>()
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k),
	}
}

describe('getting-started checklist memory (ADR-0057)', () => {
	test('hidden per pubkey, and can be shown again', () => {
		const storage = memoryStorage()
		expect(isChecklistHidden('a', storage)).toBe(false)
		setChecklistHidden('a', true, storage)
		expect(isChecklistHidden('a', storage)).toBe(true)
		expect(isChecklistHidden('b', storage)).toBe(false)
		setChecklistHidden('a', false, storage)
		expect(isChecklistHidden('a', storage)).toBe(false)
	})

	test('a storage that throws counts as not hidden', () => {
		const broken = {
			getItem: () => {
				throw new Error('denied')
			},
			setItem: () => {
				throw new Error('denied')
			},
			removeItem: () => {
				throw new Error('denied')
			},
		}
		expect(isChecklistHidden('a', broken)).toBe(false)
		expect(() => setChecklistHidden('a', true, broken)).not.toThrow()
	})
})
