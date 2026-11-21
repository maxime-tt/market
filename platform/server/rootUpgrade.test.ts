import { afterEach, expect, test } from 'bun:test'
import { serve, type Server } from 'bun'
import { withWebSocketUpgrade } from './buildServer'

let server: Server<undefined> | null = null
afterEach(() => {
	server?.stop(true)
	server = null
})

function start() {
	server = serve<undefined, never>({
		port: 0,
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		routes: { '/': { GET: withWebSocketUpgrade(() => new Response('home page')) } } as any,
		fetch: () => new Response('not found', { status: 404 }),
		websocket: {
			message: (ws, message) => {
				ws.send(`echo ${message}`)
			},
		},
	})
	return server
}

test('a WebSocket to the site root upgrades instead of getting the home page', async () => {
	const { port } = start()
	const ws = new WebSocket(`ws://127.0.0.1:${port}/`)
	const reply = await new Promise<string>((resolve, reject) => {
		ws.onopen = () => ws.send('hi')
		ws.onmessage = (event) => resolve(String(event.data))
		ws.onerror = () => reject(new Error('upgrade refused'))
	})
	ws.close()
	expect(reply).toBe('echo hi')
})

test('a normal GET to the site root still gets the page', async () => {
	const { port } = start()
	const response = await fetch(`http://127.0.0.1:${port}/`)
	expect(await response.text()).toBe('home page')
})
