import { hashToCurve } from '@cashu/crypto/modules/common'
const d = JSON.parse(await Bun.file('/tmp/audit/mybids.json').text())
for (const e of d.events) {
  const c = JSON.parse(e.content)
  const Ys = c.proofs.map((p: any) => hashToCurve(new TextEncoder().encode(p.secret)).toHex(true))
  const r = await fetch('https://reckless.plebeian.app/mint/v1/checkstate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ Ys }) })
  const j: any = await r.json()
  console.log(c.auction_id, e.created_at, JSON.stringify(j.states?.map((s: any) => s.state) ?? j))
}
