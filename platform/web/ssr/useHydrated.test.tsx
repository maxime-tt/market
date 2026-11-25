import { describe, expect, test } from 'bun:test'
import { renderToString } from 'react-dom/server'
import { useHydrated } from './useHydrated'

function Probe() {
	return <span>{useHydrated() ? 'hydrated' : 'server'}</span>
}

describe('useHydrated', () => {
	test('the server render reads false, so a hydrating client renders what the server sent', () => {
		expect(renderToString(<Probe />)).toBe('<span>server</span>')
	})
})
