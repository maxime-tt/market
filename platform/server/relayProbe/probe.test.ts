import { expect, test } from 'bun:test'
import { probeRelay, probeRelays } from './probe'

type Script = 'eose' | 'closed' | 'silent' | 'error'

function fakeSocket(script: Script) {
	return class FakeSocket {
		readyState = 0
		onopen: (() => void) | null = null
		onmessage: ((message: { data: string }) => void) | null = null
		onerror: (() => void) | null = null
		onclose: (() => void) | null = null
		sent: string[] = []
		constructor(public url: string) {
			queueMicrotask(() => {
				if (script === 'error') return this.onerror?.()
				this.readyState = 1
				this.onopen?.()
			})
		}
		send(data: string) {
			this.sent.push(data)
			const [type] = JSON.parse(data)
			if (type !== 'REQ') return
			if (script === 'eose') queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(['EOSE', 'probe']) }))
			if (script === 'closed') queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(['CLOSED', 'probe', 'blocked: no REQs']) }))
		}
		close() {
			this.readyState = 3
		}
	} as unknown as typeof WebSocket
}

test('up when the EOSE arrives', async () => {
	const sample = await probeRelay('wss://a', { WebSocketImpl: fakeSocket('eose') })
	expect(sample).toMatchObject({ url: 'wss://a', ok: true })
	expect(sample.openMs).not.toBeNull()
	expect(sample.eoseMs).not.toBeNull()
})

test('down when the relay refuses, never answers or never opens', async () => {
	expect(await probeRelay('wss://a', { WebSocketImpl: fakeSocket('closed') })).toMatchObject({
		ok: false,
		error: 'refused: blocked: no REQs',
	})
	expect(await probeRelay('wss://a', { WebSocketImpl: fakeSocket('silent'), timeoutMs: 20 })).toMatchObject({
		ok: false,
		error: 'no EOSE in time',
	})
	expect(await probeRelay('wss://a', { WebSocketImpl: fakeSocket('error') })).toMatchObject({
		ok: false,
		openMs: null,
		error: 'cannot connect',
	})
})

test('probes a list and keeps its order', async () => {
	const samples = await probeRelays(['wss://1', 'wss://2', 'wss://3'], 2, { WebSocketImpl: fakeSocket('eose') })
	expect(samples.map((sample) => sample.url)).toEqual(['wss://1', 'wss://2', 'wss://3'])
})
