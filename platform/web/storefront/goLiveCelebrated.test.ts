import { describe, expect, test } from 'bun:test'
import { hasCelebratedGoLive, markCelebratedGoLive } from './goLiveCelebrated'

function memoryStorage() {
	const map = new Map<string, string>()
	return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) }
}

describe('go-live celebration memory (ADR-0056)', () => {
	test('celebrates once per pubkey', () => {
		const storage = memoryStorage()
		expect(hasCelebratedGoLive('a', storage)).toBe(false)
		markCelebratedGoLive('a', storage)
		expect(hasCelebratedGoLive('a', storage)).toBe(true)
		expect(hasCelebratedGoLive('b', storage)).toBe(false)
	})

	test('a storage that throws counts as celebrated, so nobody is nagged', () => {
		const broken = {
			getItem: () => {
				throw new Error('denied')
			},
			setItem: () => {
				throw new Error('denied')
			},
		}
		expect(hasCelebratedGoLive('a', broken)).toBe(true)
		expect(() => markCelebratedGoLive('a', broken)).not.toThrow()
	})
})
