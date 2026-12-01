import { describe, expect, test } from 'bun:test'
import { LOT_SEED_SCRIPT_ID, injectLotSeed, serveAuctionLotPage } from './auctionLotSeed'

const SHELL = '<html><head><title>x</title></head><body><div id="root"></div></body></html>'
const fetchShell = async () => ({ ok: true, text: async () => SHELL })
const indexShell = new Response('INDEX')
const event = {
	id: 'a'.repeat(64),
	pubkey: 'b'.repeat(64),
	sig: 'c'.repeat(128),
	kind: 1440,
	created_at: 1,
	tags: [['d', 'lot-1']],
	content: '{}',
}

describe('auction lot seed (ADR-0069)', () => {
	test('writes the lot events into the shell head', async () => {
		const res = await serveAuctionLotPage('lot-1', null, indexShell, { fetchShell, readLot: async () => [event] })
		const html = await res.text()
		expect(html).toContain(`<script type="application/json" id="${LOT_SEED_SCRIPT_ID}">`)
		expect(html.indexOf(LOT_SEED_SCRIPT_ID)).toBeLessThan(html.indexOf('</head>'))
		const json = html.split(`id="${LOT_SEED_SCRIPT_ID}">`)[1]!.split('</script>')[0]!
		expect(JSON.parse(json)).toMatchObject({ v: 1, d: 'lot-1', seller: null, events: [event] })
	})

	test('the payload cannot close its script element', () => {
		const html = injectLotSeed(SHELL, {
			v: 1,
			d: 'x',
			seller: null,
			at: 1,
			events: [{ ...event, content: '</script><script>alert(1)</script>' }],
		})
		expect(html).not.toContain('</script><script>alert(1)')
	})

	test('no events, a failed read or a bad d serve the plain shell', async () => {
		expect(await (await serveAuctionLotPage('lot-1', null, indexShell, { fetchShell, readLot: async () => [] })).text()).toBe(SHELL)
		expect(await (await serveAuctionLotPage('lot-1', null, indexShell, { fetchShell, readLot: async () => null })).text()).toBe(SHELL)
		const throwing = async () => {
			throw new Error('relay down')
		}
		expect(await (await serveAuctionLotPage('lot-1', null, indexShell, { fetchShell, readLot: throwing })).text()).toBe(SHELL)
		let asked = false
		const res = await serveAuctionLotPage('<bad>', null, indexShell, {
			fetchShell,
			readLot: async () => {
				asked = true
				return [event]
			},
		})
		expect(res).toBe(indexShell)
		expect(asked).toBe(false)
		expect(await serveAuctionLotPage('lot-1', 'not-hex', indexShell, { fetchShell, readLot: async () => [event] })).toBe(indexShell)
	})

	test('a failed shell fetch serves the module shell', async () => {
		const res = await serveAuctionLotPage('lot-1', null, indexShell, {
			fetchShell: async () => ({ ok: false, text: async () => '' }),
			readLot: async () => [event],
		})
		expect(res).toBe(indexShell)
	})
})
