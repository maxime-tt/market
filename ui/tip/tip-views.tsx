/**
 * Tip Jar — presentational views (ADR-0061).
 *
 * The public /tip page, a tipper's receipt (/tip/@name), one spend
 * (/tip/r/<id>) and the admin page. Every view is a pure function of props;
 * hosts live in `platform/web/tip/`. Styles are scoped to `.tipjar` in
 * tip-jar.css, ported from the approved mockup.
 */
import { Fragment, type ReactNode } from 'react'
import type { AllocatedSpend, StreamItem, Supporter, SupporterSort, TipRecord, TipStats } from '@sdk/core/tip/tipJar'
import { CREDIT_THRESHOLD_SATS, ONCHAIN_MIN_SATS, TIP_MIN_SATS, TIP_PRESETS } from '@sdk/core/tip/tipJar'
import { QRCode } from '../primitives/qr-code'
import { cn } from '../utils/cn'
import './tip-jar.css'

export interface TipPerson {
	pubkey: string
	/** `@name`, or a short npub. Never a first name. */
	handle: string
	picture?: string
}

export type PersonOf = (pubkey: string) => TipPerson

const fmt = (n: number) => Math.round(n).toLocaleString('en-GB')
const short = (n: number) => (n >= 1000 && n % 1000 === 0 ? `${n / 1000}k` : fmt(n))

export function ago(at: number, now: number): string {
	const s = Math.max(0, now - at)
	if (s < 60) return 'just now'
	if (s < 3600) return `${Math.floor(s / 60)}m`
	if (s < 86400) return `${Math.floor(s / 3600)}h`
	if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`
	return new Date(at * 1000).toISOString().slice(0, 10)
}

/** `PlebeianApp/Reckless#118` for a GitHub pull request link, else the host and path. */
export function prLabel(url: string): string {
	const gh = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url)
	if (gh) return `${gh[1]}#${gh[2]}`
	try {
		const u = new URL(url)
		return `${u.host}${u.pathname}`.replace(/\/$/, '')
	} catch {
		return url
	}
}

function hue(pubkey: string): string {
	return `g${parseInt(pubkey.slice(0, 2), 16) % 5}`
}

export function Pfp({ person, className }: { person: TipPerson | null; className?: string }) {
	if (person?.picture)
		return <img className={cn('pfp', className)} src={person.picture} alt="" loading="lazy" referrerPolicy="no-referrer" />
	return (
		<span aria-hidden className={cn('pfp', person ? hue(person.pubkey) : 'g4', className)}>
			{person ? person.handle.replace(/^@/, '').slice(0, 1).toUpperCase() : '?'}
		</span>
	)
}

function Backdrop() {
	return (
		<>
			<div className="bgfx" aria-hidden />
			<div className="bggrid" aria-hidden />
		</>
	)
}

function names(people: (TipPerson | null)[]): string {
	const named = people.filter((p): p is TipPerson => !!p).map((p) => p.handle)
	const anon = people.some((p) => !p)
	const list = anon ? [...named, 'anon'] : named
	if (list.length === 0) return 'the jar'
	if (list.length <= 3) return list.join(', ')
	return `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`
}

function spendPeople(spend: AllocatedSpend, personOf: PersonOf): (TipPerson | null)[] {
	const seen = new Set<string>()
	const out: (TipPerson | null)[] = []
	for (const part of spend.contributions) {
		const key = part.tipper ?? 'anon'
		if (seen.has(key)) continue
		seen.add(key)
		out.push(part.tipper ? personOf(part.tipper) : null)
	}
	return out
}

// ---------------------------------------------------------------------------
// Tip box
// ---------------------------------------------------------------------------

export type TipRail = 'lightning' | 'onchain'

export interface TipBoxProps {
	rail: TipRail
	onRail: (rail: TipRail) => void
	lightningAvailable: boolean
	onchainAvailable: boolean
	/** Selected preset, or null while the custom amount is in use. */
	preset: number | null
	onPreset: (sats: number) => void
	custom: string
	onCustom: (value: string) => void
	/** The amount the button will send, or null when none is valid. */
	amount: number | null
	message: string
	onMessage: (value: string) => void
	credit: boolean
	onCredit: (value: boolean) => void
	/** The signed-in person the tip will credit, if any. */
	me: TipPerson | null
	onSignIn?: () => void
	/** Lifetime sats for FUELLED_BY.md and code-comment credit. */
	creditThreshold?: number
	/** "about 2 fixes" line, when the site has an average yet. */
	buys: string | null
	busy: boolean
	error: string | null
	onTip: () => void
	/** The invoice step, drawn by the host (QR, wallet buttons). */
	payment: ReactNode
	onchain: { address: string; uri: string; amount: number | null } | null
	onReset: () => void
	thanks: string | null
}

export function TipBox(props: TipBoxProps) {
	const { rail, amount } = props
	const unavailable = rail === 'lightning' ? !props.lightningAvailable : !props.onchainAvailable
	const credited = props.credit && !!props.me
	return (
		<div className="tipbox">
			<div className="sticker" aria-hidden>
				your name
				<br />
				in the code
			</div>
			<div className="tipin">
				<div className="tabs" role="tablist" aria-label="How to tip">
					<button
						type="button"
						role="tab"
						aria-selected={rail === 'lightning'}
						disabled={!props.lightningAvailable}
						onClick={() => props.onRail('lightning')}
					>
						⚡ Lightning
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={rail === 'onchain'}
						disabled={!props.onchainAvailable}
						onClick={() => props.onRail('onchain')}
					>
						₿ Onchain
					</button>
				</div>

				{props.thanks ? (
					<div className="onchain" role="status">
						<h3 className="s" style={{ fontSize: 34, margin: 0 }}>
							Thank you.
						</h3>
						<p className="sub" style={{ margin: 0 }}>
							{props.thanks}
						</p>
						<button type="button" className="btn ghost" onClick={props.onReset}>
							Tip again
						</button>
					</div>
				) : props.payment ? (
					<div>
						{props.payment}
						<button type="button" className="btn ghost" style={{ marginTop: 12 }} onClick={props.onReset}>
							Back
						</button>
					</div>
				) : props.onchain ? (
					<div className="onchain">
						<span className="lbl">Send {props.onchain.amount ? `${fmt(props.onchain.amount)} sats` : 'any amount'} to</span>
						<a className="qr" href={props.onchain.uri} aria-label="Open in your Bitcoin wallet">
							<QRCode value={props.onchain.uri} size={200} showBorder={false} includeMargin={false} />
						</a>
						<span className="addr">{props.onchain.address}</span>
						<p className="fine" style={{ margin: 0 }}>
							This address is yours for this tip. It counts once it has one confirmation.
						</p>
						<button type="button" className="btn ghost" onClick={props.onReset}>
							Done
						</button>
					</div>
				) : (
					<>
						<span className="lbl" id="tipjar-amount">
							How many sats
						</span>
						<div className="amts" role="group" aria-labelledby="tipjar-amount">
							{TIP_PRESETS.map((p) => (
								<button
									type="button"
									key={p.sats}
									className="amt"
									aria-pressed={props.preset === p.sats}
									onClick={() => props.onPreset(p.sats)}
								>
									{short(p.sats)}
									<small>{p.label}</small>
								</button>
							))}
							<input
								className={cn('amt custom', props.preset === null && props.custom && 'on')}
								inputMode="numeric"
								aria-label="Custom amount in sats"
								placeholder="custom"
								value={props.custom}
								onChange={(e) => props.onCustom(e.target.value.replace(/[^0-9]/g, ''))}
							/>
						</div>
						{props.buys && amount ? (
							<div className="buys">
								{fmt(amount)} sats ≈ <b>{props.buys}</b> of AI build time, at this jar's average so far.
							</div>
						) : (
							<div className="buys">Every sat is matched to the fix or feature it paid for, oldest tips first.</div>
						)}

						<span className="lbl" id="tipjar-credit">
							Put your name on the code your sats pay for?
						</span>
						<div className="amts credit" role="group" aria-labelledby="tipjar-credit">
							<button
								type="button"
								className="amt"
								aria-pressed={credited}
								onClick={() => {
									props.onCredit(true)
									if (!props.me) props.onSignIn?.()
								}}
							>
								Yes
								<small>{props.me ? `as ${props.me.handle}` : 'sign in with Nostr'}</small>
							</button>
							<button type="button" className="amt" aria-pressed={!credited} onClick={() => props.onCredit(false)}>
								No
								<small>stay anonymous</small>
							</button>
						</div>
						<input
							className="field"
							maxLength={140}
							placeholder="What would you like built? (optional, shows once approved)"
							aria-label="Message"
							value={props.message}
							onChange={(e) => props.onMessage(e.target.value)}
						/>
						{rail === 'lightning' && props.message.trim() && (
							<p className="fine" style={{ textAlign: 'left', margin: 0 }}>
								Messages on Lightning tips are public on Nostr. This page shows them once approved.
							</p>
						)}
						<button type="button" className="btn" disabled={!amount || props.busy || unavailable} onClick={props.onTip}>
							{props.busy
								? 'Getting an invoice…'
								: rail === 'lightning'
									? `⚡ Zap ${amount ? fmt(amount) : ''} sats`
									: `₿ Get an address${amount ? ` for ${fmt(amount)} sats` : ''}`}
						</button>
						{props.error && (
							<div className="err" role="alert">
								{props.error}
							</div>
						)}
						<div className="fine">
							{rail === 'onchain'
								? `Onchain tips start at ${fmt(ONCHAIN_MIN_SATS)} sats. Lightning starts at ${TIP_MIN_SATS}.`
								: credited
									? `Your @handle goes in the commit for the code your sats pay for. From ${fmt(props.creditThreshold ?? CREDIT_THRESHOLD_SATS)} sats in total, also in FUELLED_BY.md and the code.`
									: `No account needed. From ${TIP_MIN_SATS} sats, every tip gets a receipt of where its sats went.`}
						</div>
					</>
				)}
			</div>
		</div>
	)
}

// ---------------------------------------------------------------------------
// Pieces of the page
// ---------------------------------------------------------------------------

export function TipStatsView({ stats }: { stats: TipStats }) {
	return (
		<div className="stats">
			<div className="stat p">
				<div className="n">{fmt(stats.tipped)}</div>
				<div className="l">sats tipped</div>
			</div>
			<div className="stat c">
				<div className="n">{fmt(stats.spent)}</div>
				<div className="l">spent on AI</div>
			</div>
			<div className="stat g">
				<div className="n">{fmt(stats.shipped)}</div>
				<div className="l">fixes &amp; features</div>
			</div>
			<div className="stat">
				<div className="n">{fmt(stats.named)}</div>
				<div className="l">plebs in the code</div>
			</div>
		</div>
	)
}

function tickerLine(item: StreamItem, personOf: PersonOf, now: number): ReactNode {
	if (item.type === 'tip') {
		const who = item.tip.tipper ? personOf(item.tip.tipper).handle : 'anon'
		return (
			<span key={item.key}>
				<em>
					{item.tip.rail === 'onchain' ? '₿' : '⚡'} {fmt(item.tip.sats)}
				</em>
				{item.tip.rail === 'onchain' ? ' onchain' : ''} from <b>{who}</b> · {ago(item.at, now)}
			</span>
		)
	}
	return (
		<span key={item.key} className="g">
			{item.type === 'shipped' ? '✓ shipped ' : '▸ '}
			{item.type === 'spent' ? `${fmt(item.spend.sats)} sats spent → ` : ''}
			{item.spend.title}
			{item.spend.pr ? <b> {prLabel(item.spend.pr).replace(/^.*#/, '#')}</b> : null}
		</span>
	)
}

export function TipTicker({ stream, personOf, now }: { stream: StreamItem[]; personOf: PersonOf; now: number }) {
	const items = stream.slice(0, 8)
	const lines = items.length
		? items.map((item) => tickerLine(item, personOf, now))
		: [
				<span key="first">
					<em>⚡ Be the first tip.</em> Your sats write the code, and your name goes in it.
				</span>,
			]
	return (
		<div className="ticker" aria-hidden>
			<div className="track">
				{lines}
				{lines.map((line, i) => (
					<span key={`again-${i}`}>{line}</span>
				))}
			</div>
		</div>
	)
}

/** Line icons for the three steps; drawn in the step's accent colour. */
const STEP_ICONS = {
	tip: (
		<svg viewBox="0 0 48 48" aria-hidden>
			<path d="M27 4 9 27h13l-3 17 20-25H26l1-15Z" />
		</svg>
	),
	clanker: (
		<svg viewBox="0 0 48 48" aria-hidden>
			<path d="M24 5v6" />
			<circle cx="24" cy="4.5" r="2" />
			<rect x="9" y="11" width="30" height="24" rx="7" />
			<circle cx="18" cy="23" r="3" />
			<circle cx="30" cy="23" r="3" />
			<path d="M19 30h10M4 20v8M44 20v8M16 35v6M32 35v6" />
		</svg>
	),
	code: (
		<svg viewBox="0 0 48 48" aria-hidden>
			<path d="m15 13-10 11 10 11M33 13l10 11-10 11M28 8l-8 32" />
		</svg>
	),
}

const STEPS: { key: keyof typeof STEP_ICONS; title: string; text: string; chip: string }[] = [
	{ key: 'tip', title: 'You tip', text: 'Zap from any Lightning wallet, from 21 sats. Or send onchain.', chip: '⚡ 10,000 sats' },
	{
		key: 'clanker',
		title: 'We pay the clankers',
		text: 'Your sats buy AI build time through Routstr, oldest tips first.',
		chip: '⌘ Routstr job · 4,200 sats',
	},
	{
		key: 'code',
		title: 'Your name appears in the code',
		text: 'Say yes and your @handle goes into the commit it paid for.',
		chip: '// ⚡ Fuelled by @you',
	},
]

export function TipFlow() {
	return (
		<ol className="flow3">
			{STEPS.map((step, i) => (
				<Fragment key={step.key}>
					{i > 0 && (
						<li className="link" aria-hidden>
							<span className="track">
								<i />
							</span>
						</li>
					)}
					<li className={cn('st', `st${i + 1}`)}>
						<div className="orb">{STEP_ICONS[step.key]}</div>
						<div className="no">0{i + 1}</div>
						<h3>{step.title}</h3>
						<p>{step.text}</p>
						<div className="chip mono">{step.chip}</div>
					</li>
				</Fragment>
			))}
		</ol>
	)
}

export function HallOfPlebs({
	supporters,
	sort,
	onSort,
	personOf,
	receiptHref,
	limit = 10,
}: {
	supporters: (Supporter & { shown: number })[]
	sort: SupporterSort
	onSort: (sort: SupporterSort) => void
	personOf: PersonOf
	receiptHref: (pubkey: string) => string
	limit?: number
}) {
	const top = supporters.slice(0, limit)
	const max = Math.max(1, ...top.map((s) => s.shown))
	return (
		<div className="panel">
			<div className="ph">
				<h3>Hall of plebs</h3>
				<div className="seg" role="group" aria-label="Sort supporters">
					{(
						[
							['biggest', 'Biggest'],
							['recent', 'Recent'],
							['month', 'This month'],
						] as const
					).map(([key, label]) => (
						<button type="button" key={key} aria-pressed={sort === key} onClick={() => onSort(key)}>
							{label}
						</button>
					))}
				</div>
			</div>
			{top.length === 0 ? (
				<div className="empty">{sort === 'month' ? 'No named tips this month yet.' : 'No named tips yet. Yours could be the first.'}</div>
			) : (
				top.map((s, i) => {
					const person = personOf(s.pubkey)
					return (
						<a className={cn('row', i < 3 && `r${i + 1}`)} key={s.pubkey} href={receiptHref(s.pubkey)}>
							<div className="rk">{i + 1}</div>
							<Pfp person={person} />
							<div className="nm">
								{person.handle}
								{s.shipped > 0 && (
									<span className="tag">
										{s.shipped} {s.shipped === 1 ? 'fix' : 'fixes'}
									</span>
								)}
								{s.lastMessage && <small>“{s.lastMessage}”</small>}
								<div className="bar">
									<i style={{ width: `${Math.max(4, (s.shown / max) * 100)}%` }} />
								</div>
							</div>
							<div className="sats">
								{fmt(s.shown)}
								<small>sats</small>
							</div>
						</a>
					)
				})
			)}
		</div>
	)
}

export type StreamFilter = 'all' | 'tip' | 'spent' | 'shipped'

export function LiveStream({
	stream,
	filter,
	onFilter,
	personOf,
	now,
	spendHref,
	pendingOnchain = 0,
}: {
	stream: StreamItem[]
	filter: StreamFilter
	onFilter: (filter: StreamFilter) => void
	personOf: PersonOf
	now: number
	spendHref: (id: string) => string
	pendingOnchain?: number
}) {
	const items = filter === 'all' ? stream : stream.filter((item) => item.type === filter)
	return (
		<div className="panel">
			<div className="ph">
				<h3>
					<span className="dot" aria-hidden />
					Live stream
				</h3>
				<div className="seg" role="group" aria-label="Filter the stream">
					{(
						[
							['all', 'All'],
							['tip', 'Tips'],
							['spent', 'Spent'],
							['shipped', 'Shipped'],
						] as const
					).map(([key, label]) => (
						<button type="button" key={key} aria-pressed={filter === key} onClick={() => onFilter(key)}>
							{label}
						</button>
					))}
				</div>
			</div>
			<div aria-live="polite">
				{pendingOnchain > 0 && (filter === 'all' || filter === 'tip') && (
					<div className="ev in">
						<div className="evi">₿</div>
						<div>
							<p>
								<b>{fmt(pendingOnchain)} sats</b> onchain waiting for a confirmation
							</p>
						</div>
						<div className="tm">mempool</div>
					</div>
				)}
				{items.length === 0 && <div className="empty">Nothing here yet.</div>}
				{items.map((item) => {
					if (item.type === 'tip') {
						const who = item.tip.tipper ? personOf(item.tip.tipper).handle : 'anon'
						return (
							<div className={cn('ev in', now - item.at < 120 && 'fresh')} key={item.key}>
								<div className="evi">{item.tip.rail === 'onchain' ? '₿' : '⚡'}</div>
								<div>
									<p>
										<b>{who}</b> {item.tip.rail === 'onchain' ? 'sent' : 'zapped'} <b>{fmt(item.tip.sats)} sats</b>
										{item.tip.rail === 'onchain' ? ' onchain' : ''}
									</p>
									{item.message && <p>“{item.message}”</p>}
								</div>
								<div className="tm">{ago(item.at, now)}</div>
							</div>
						)
					}
					const people = names(spendPeople(item.spend, personOf))
					if (item.type === 'shipped') {
						return (
							<div className="ev ship" key={item.key}>
								<div className="evi">✓</div>
								<div>
									<p>
										Shipped <b>{item.spend.title}</b>
									</p>
									<p>
										Paid by {people} · {fmt(item.spend.sats - item.spend.unfunded)} sats
									</p>
									{item.spend.pr ? (
										<a className="pr" href={item.spend.pr} target="_blank" rel="noreferrer noopener">
											{prLabel(item.spend.pr)}
										</a>
									) : (
										<a className="pr" href={spendHref(item.spend.id)}>
											details
										</a>
									)}
								</div>
								<div className="tm">{ago(item.at, now)}</div>
							</div>
						)
					}
					return (
						<div className="ev out" key={item.key}>
							<div className="evi">⌘</div>
							<div>
								<p>
									Routstr job ·{' '}
									<a href={spendHref(item.spend.id)}>
										<b>{item.spend.title}</b>
									</a>
								</p>
								<p>
									{fmt(item.spend.sats)} sats of AI time · from {people}
									{item.spend.unfunded > 0 ? ` · ${fmt(item.spend.unfunded)} not covered by tips` : ''}
								</p>
							</div>
							<div className="tm">{ago(item.at, now)}</div>
						</div>
					)
				})}
			</div>
		</div>
	)
}

/** The colour class for the nth slice of a receipt meter. */
const slice = (i: number) => `c${i % 5}`

export interface ReceiptPart {
	spend: AllocatedSpend
	sats: number
}

export function ReceiptCard({
	person,
	total,
	spent,
	waiting,
	parts,
	spendHref,
	sample,
}: {
	person: TipPerson | null
	total: number
	spent: number
	waiting: number
	parts: ReceiptPart[]
	spendHref?: (id: string) => string
	/** True for the illustration on the main page, before anyone has a real receipt. */
	sample?: boolean
}) {
	const things = parts.length
	const pct = (n: number) => `${total ? (n / total) * 100 : 0}%`
	return (
		<div className="rcard">
			<div className="who">
				<Pfp person={person} />
				<div>
					<b style={{ fontSize: 18 }}>{person ? person.handle : 'you'}</b>
					{sample && (
						<div className="fine" style={{ margin: 0, textAlign: 'left' }}>
							example receipt
						</div>
					)}
				</div>
			</div>
			<h3>
				{things === 0 ? (
					<>
						Your <em>{fmt(total)} sats</em> are next in the queue.
					</>
				) : (
					<>
						Your <em>{fmt(total)} sats</em> built {things} {things === 1 ? 'thing' : 'things'}.
					</>
				)}
			</h3>
			<div className="meter">
				<div className="mrow">
					<span>Spent {fmt(spent)}</span>
					<span>Waiting {fmt(waiting)}</span>
				</div>
				<div className="mbar">
					{parts.map((part, i) => (
						<i key={part.spend.id} className={slice(i)} style={{ width: pct(part.sats) }} />
					))}
					{waiting > 0 && <i className="cw" style={{ width: pct(waiting) }} />}
				</div>
			</div>
			<div className="legend">
				{parts.map((part, i) => (
					<div key={part.spend.id}>
						<span>
							<i className={slice(i)} />
							{spendHref ? <a href={spendHref(part.spend.id)}>{part.spend.title}</a> : part.spend.title}
							{part.spend.pr ? ` · ${prLabel(part.spend.pr).replace(/^.*#/, '#')}` : ''}
						</span>
						<b>{fmt(part.sats)}</b>
					</div>
				))}
				{waiting > 0 && (
					<div>
						<span>
							<i className="cw" />
							Next job in the queue
						</span>
						<b>{fmt(waiting)}</b>
					</div>
				)}
			</div>
		</div>
	)
}

export function CodeCredit({ file, comment, trailer }: { file: string; comment: string | null; trailer: string | null }) {
	return (
		<div className="code">
			<div className="bar2">
				<i />
				<i />
				<i />
				&nbsp; {file}
			</div>
			<pre>
				{comment ? (
					<>
						<span className="cm">{'/**\n * What this change does.\n *\n'}</span>
						<span className="hl">{` * ${comment}`}</span>
						<span className="cm">{' */\n'}</span>
					</>
				) : (
					<span className="cm">{'// Credits for smaller tips live in the commit\n// and in FUELLED_BY.md.\n'}</span>
				)}
				<span className="k">export function</span> <span className="f">theFixYourSatsBought</span>
				{'() {\n  // …\n}\n\n'}
				{trailer && <span className="hl">{`commit · ${trailer}`}</span>}
			</pre>
		</div>
	)
}

const faq = (threshold: number): [string, string][] => [
	[
		'What does my tip pay for?',
		'Open-source build time: the AI that writes the fixes and features you want. You are not buying anything or a share in anything.',
	],
	['Can I stay anonymous?', 'Yes. Answer No to "put your name on the code", or tip without signing in, and you show as anon everywhere.'],
	[
		'What if I tip onchain?',
		'You get your own address for that tip, so we still know whose sats they were. It counts after one confirmation.',
	],
	['What exactly is Routstr?', 'A Bitcoin-paid gateway to AI models. We pay per job in sats, with no card or account.'],
	[
		'Where does my name go?',
		`If you say yes, your @handle goes into the commit for the code your sats paid for. From ${fmt(threshold)} sats in total, it also goes into FUELLED_BY.md and a comment in the code.`,
	],
	['Can I check your books?', 'Every tip is a signed zap receipt and every spend a signed Nostr event. Anyone can add them up.'],
]

export function TipFaq({ threshold = CREDIT_THRESHOLD_SATS }: { threshold?: number }) {
	return (
		<div className="faq">
			{faq(threshold).map(([q, a]) => (
				<div className="q" key={q}>
					<h4>{q}</h4>
					<p>{a}</p>
				</div>
			))}
		</div>
	)
}

// ---------------------------------------------------------------------------
// /tip
// ---------------------------------------------------------------------------

export interface TipPageViewProps {
	status: 'loading' | 'off' | 'ready'
	/** Lifetime sats for FUELLED_BY.md and code-comment credit. */
	creditThreshold?: number
	siteName: string
	stats: TipStats
	balance: number
	box: TipBoxProps
	supporters: (Supporter & { shown: number })[]
	sort: SupporterSort
	onSort: (sort: SupporterSort) => void
	stream: StreamItem[]
	streamFilter: StreamFilter
	onStreamFilter: (filter: StreamFilter) => void
	pendingOnchain: number
	personOf: PersonOf
	now: number
	receiptHref: (pubkey: string) => string
	spendHref: (id: string) => string
	/** Where "See every tip" goes. */
	allHref?: string
	/** The receipt shown in "Your receipt, in the code": a real top supporter's, or a sample. */
	example: { person: TipPerson | null; total: number; spent: number; waiting: number; parts: ReceiptPart[]; sample: boolean }
	code: { file: string; comment: string | null; trailer: string | null }
	className?: string
}

export function TipPageView(props: TipPageViewProps) {
	if (props.status !== 'ready') {
		return (
			<div className={cn('tipjar', props.className)}>
				<Backdrop />
				<div className="wrap notice">
					<div className="kicker">// tip jar</div>
					<h1>{props.status === 'loading' ? 'Loading…' : 'Tips are closed.'}</h1>
					{props.status === 'off' && <p className="sub">This site has no tip jar set up yet.</p>}
				</div>
			</div>
		)
	}
	return (
		<div className={cn('tipjar', props.className)}>
			<Backdrop />
			<div className="wrap topbar">
				<div className="kicker">// tip jar · open books</div>
				<div className="live">
					<span className="dot" aria-hidden />
					Live
				</div>
			</div>
			<TipTicker stream={props.stream} personOf={props.personOf} now={props.now} />
			<div className="wrap">
				<div className="hero">
					<div>
						<h1>
							Your sats <span className="s">write</span> <span className="u">the code.</span>
						</h1>
						<p className="lede">
							Every tip fills the wallet that pays our AI builders through <b>Routstr</b>. We tell you exactly which fix or feature your
							sats paid for, and <b>your name goes into the code they created.</b>
						</p>
						<TipStatsView stats={props.stats} />
					</div>
					<TipBox {...props.box} />
				</div>

				<section>
					<h2>
						Where your sats <span className="s">go</span>
					</h2>
					<p className="sub">No mystery pot. Every sat in is matched to what it bought, in the order it arrived.</p>
					<TipFlow />
				</section>

				<section style={{ paddingTop: 8 }}>
					<div className="two">
						<HallOfPlebs
							supporters={props.supporters}
							sort={props.sort}
							onSort={props.onSort}
							personOf={props.personOf}
							receiptHref={props.receiptHref}
						/>
						<LiveStream
							stream={props.stream}
							filter={props.streamFilter}
							onFilter={props.onStreamFilter}
							personOf={props.personOf}
							now={props.now}
							spendHref={props.spendHref}
							pendingOnchain={props.pendingOnchain}
						/>
					</div>
					<div className="seeall">
						<a className="btn ghost" href={props.allHref ?? '/tip/all'}>
							See every tip →
						</a>
					</div>
				</section>

				<section>
					<h2>
						Your receipt, <span className="s">in the code</span>
					</h2>
					<p className="sub">Every tipper gets a public page like this, and a DM to their npub when their sats ship something.</p>
					<div className="receipt">
						<ReceiptCard {...props.example} spendHref={props.example.sample ? undefined : props.spendHref} />
						<CodeCredit {...props.code} />
					</div>
				</section>

				<section>
					<h2>
						Good <span className="s">questions</span>
					</h2>
					<TipFaq threshold={props.creditThreshold} />
				</section>

				<footer className="foot">
					<span>{props.siteName} · open books, open code</span>
					<span className="mono">tip wallet balance: {fmt(props.balance)} sats</span>
				</footer>
			</div>
		</div>
	)
}

// ---------------------------------------------------------------------------
// /tip/@name and /tip/r/<id>
// ---------------------------------------------------------------------------

export function TipperReceiptView({
	status,
	person,
	total,
	spent,
	waiting,
	parts,
	tips,
	now,
	spendHref,
	className,
}: {
	status: 'loading' | 'not-found' | 'ready'
	person: TipPerson | null
	total: number
	spent: number
	waiting: number
	parts: ReceiptPart[]
	tips: TipRecord[]
	now: number
	spendHref: (id: string) => string
	className?: string
}) {
	return (
		<div className={cn('tipjar', className)}>
			<Backdrop />
			<div className="wrap">
				<div className="topbar">
					<a className="kicker" href="/tip">
						← tip jar
					</a>
				</div>
				{status !== 'ready' || !person ? (
					<div className="notice">
						<h1>{status === 'loading' ? 'Loading…' : 'No tips from this pleb yet.'}</h1>
						<a className="btn" href="/tip" style={{ marginTop: 24 }}>
							⚡ Tip now
						</a>
					</div>
				) : (
					<section>
						<h2>
							{person.handle}’s <span className="s">receipt</span>
						</h2>
						<p className="sub">What every sat went into, oldest tips first.</p>
						<div className="receipt">
							<ReceiptCard person={person} total={total} spent={spent} waiting={waiting} parts={parts} spendHref={spendHref} />
							<div className="panel">
								<div className="ph">
									<h3>Tips</h3>
								</div>
								{tips.map((tip) => (
									<div className="ev in" key={tip.id}>
										<div className="evi">{tip.rail === 'onchain' ? '₿' : '⚡'}</div>
										<div>
											<p>
												<b>{fmt(tip.sats)} sats</b> {tip.rail === 'onchain' ? 'onchain' : 'zapped'}
											</p>
										</div>
										<div className="tm">{ago(tip.at, now)}</div>
									</div>
								))}
							</div>
						</div>
					</section>
				)}
			</div>
		</div>
	)
}

// ---------------------------------------------------------------------------
// /tip/all
// ---------------------------------------------------------------------------

export type AllTipsSort = 'newest' | 'biggest'

export interface AllTipsRow {
	tip: TipRecord
	/** Null for an anonymous tip. */
	person: TipPerson | null
	/** Approved message, or empty. */
	message: string
	/** What its sats went into, oldest first. */
	went: { id: string; title: string; sats: number }[]
	/** Sats of this tip not spent yet. */
	waiting: number
}

/** Every tip ever sent, one row each, with where its sats went. */
export function AllTipsView({
	status,
	rows,
	total,
	sort,
	onSort,
	now,
	receiptHref,
	spendHref,
	className,
}: {
	status: 'loading' | 'off' | 'ready'
	rows: AllTipsRow[]
	total: number
	sort: AllTipsSort
	onSort: (sort: AllTipsSort) => void
	now: number
	receiptHref: (pubkey: string) => string
	spendHref: (id: string) => string
	className?: string
}) {
	return (
		<div className={cn('tipjar', className)}>
			<Backdrop />
			<div className="wrap">
				<div className="topbar">
					<a className="kicker" href="/tip">
						← tip jar
					</a>
				</div>
				<section>
					<h2>
						Every <span className="s">tip</span>
					</h2>
					<p className="sub">
						{status === 'loading'
							? 'Loading…'
							: status === 'off'
								? 'This site has no tip jar set up yet.'
								: `${fmt(rows.length)} ${rows.length === 1 ? 'tip' : 'tips'} · ${fmt(total)} sats, and where every sat went.`}
					</p>
					{status === 'ready' && (
						<div className="panel" style={{ marginTop: 28 }}>
							<div className="ph">
								<h3>All tips</h3>
								<div className="seg" role="group" aria-label="Sort tips">
									{(
										[
											['newest', 'Newest'],
											['biggest', 'Biggest'],
										] as const
									).map(([key, label]) => (
										<button type="button" key={key} aria-pressed={sort === key} onClick={() => onSort(key)}>
											{label}
										</button>
									))}
								</div>
							</div>
							{rows.length === 0 && <div className="empty">No tips yet. Yours could be the first.</div>}
							{rows.map((row) => (
								<div className="ev in alltip" key={row.tip.id}>
									<div className="evi">{row.tip.rail === 'onchain' ? '₿' : '⚡'}</div>
									<div>
										<p>
											{row.person ? (
												<a href={receiptHref(row.person.pubkey)}>
													<b>{row.person.handle}</b>
												</a>
											) : (
												<b>anon</b>
											)}{' '}
											{row.tip.rail === 'onchain' ? 'sent' : 'zapped'} <b>{fmt(row.tip.sats)} sats</b>
											{row.tip.rail === 'onchain' ? ' onchain' : ''}
										</p>
										{row.message && <p>“{row.message}”</p>}
										<p className="went">
											{row.went.map((w, i) => (
												<Fragment key={w.id}>
													{i > 0 && ' · '}
													<a href={spendHref(w.id)}>{w.title}</a> {fmt(w.sats)}
												</Fragment>
											))}
											{row.waiting > 0 && (
												<span className="wait">
													{row.went.length ? ' · ' : ''}
													{fmt(row.waiting)} waiting for the next job
												</span>
											)}
										</p>
									</div>
									<div className="tm">{ago(row.tip.at, now)}</div>
								</div>
							))}
						</div>
					)}
				</section>
			</div>
		</div>
	)
}

export function SpendView({
	status,
	spend,
	backers,
	trailers,
	comment,
	className,
}: {
	status: 'loading' | 'not-found' | 'ready'
	spend: AllocatedSpend | null
	backers: { person: TipPerson | null; sats: number }[]
	trailers: string[]
	comment: string | null
	className?: string
}) {
	return (
		<div className={cn('tipjar', className)}>
			<Backdrop />
			<div className="wrap">
				<div className="topbar">
					<a className="kicker" href="/tip">
						← tip jar
					</a>
				</div>
				{status !== 'ready' || !spend ? (
					<div className="notice">
						<h1>{status === 'loading' ? 'Loading…' : 'No such spend.'}</h1>
					</div>
				) : (
					<section>
						<div className="kicker">{spend.status === 'shipped' ? '✓ shipped' : '⌘ in the works'}</div>
						<h2 style={{ marginTop: 12 }}>{spend.title}</h2>
						<p className="sub">
							{fmt(spend.sats)} sats of AI build time
							{spend.unfunded > 0 ? `, ${fmt(spend.unfunded)} of it not covered by tips` : ''}.
						</p>
						{spend.pr && (
							<a className="pr" href={spend.pr} target="_blank" rel="noreferrer noopener" style={{ marginTop: 16 }}>
								{prLabel(spend.pr)}
							</a>
						)}
						<div className="two">
							<div className="panel">
								<div className="ph">
									<h3>Fuelled by</h3>
								</div>
								{backers.length === 0 && <div className="empty">No tips went into this one.</div>}
								{backers.map((b, i) => (
									<a
										className={cn('row', i < 3 && `r${i + 1}`)}
										key={b.person?.pubkey ?? 'anon'}
										href={
											b.person
												? `/tip/${encodeURIComponent(b.person.handle.startsWith('@') ? b.person.handle : b.person.pubkey)}`
												: undefined
										}
									>
										<div className="rk">{i + 1}</div>
										<Pfp person={b.person} />
										<div className="nm">{b.person ? b.person.handle : 'anon'}</div>
										<div className="sats">
											{fmt(b.sats)}
											<small>sats</small>
										</div>
									</a>
								))}
							</div>
							<CodeCredit file={spend.pr ? prLabel(spend.pr) : 'the change'} comment={comment} trailer={trailers[0] ?? null} />
						</div>
					</section>
				)}
			</div>
		</div>
	)
}

// ---------------------------------------------------------------------------
// /admin/tip-jar
// ---------------------------------------------------------------------------

export interface AdminSpendRow {
	spend: AllocatedSpend
	trailers: string[]
	comment: string | null
	/** Backers with a pubkey, for thank-you DMs. */
	backers: TipPerson[]
}

export interface SpendFormValues {
	id: string | null
	title: string
	sats: string
	pr: string
	status: 'working' | 'shipped'
}

export interface TipAdminViewProps {
	canManage: boolean
	loading: boolean
	/** The tip wallet's npub as entered or saved. */
	npubInput: string
	onNpubInput: (value: string) => void
	savedNpub: string | null
	onSaveNpub: () => void
	savingNpub: boolean
	/** Lifetime sats for FUELLED_BY.md and code-comment credit. */
	creditThreshold: number
	thresholdInput: string
	onThresholdInput: (value: string) => void
	onSaveThreshold: () => void
	savingThreshold: boolean
	wallet: {
		lud16: string | null
		zaps: 'ok' | 'no-nostr' | 'no-address' | 'checking' | 'error'
		provider: string | null
		onchain: 'on' | 'off' | 'checking'
		network: string | null
		/** Host the server asks about tip addresses. */
		lookups?: string | null
	}
	pluginAdded: boolean
	stats: TipStats
	signedInAsTipKey: boolean
	form: SpendFormValues
	onForm: (values: SpendFormValues) => void
	onSaveSpend: () => void
	savingSpend: boolean
	spends: AdminSpendRow[]
	onEditSpend: (spend: AllocatedSpend) => void
	onThank: (row: AdminSpendRow) => void
	thanking: string | null
	awaiting: { tip: TipRecord; who: string }[]
	shown: { tip: TipRecord; who: string }[]
	onApprove: (tipId: string, approve: boolean) => void
	moderating: string | null
	fuelledBy: string
	error: string | null
	notice: string | null
	className?: string
}

const ZAPS_TEXT: Record<TipAdminViewProps['wallet']['zaps'], [string, string]> = {
	ok: ['good', 'Nostr zaps work'],
	'no-nostr': ['bad', 'Address does not send zap receipts'],
	'no-address': ['bad', 'No Lightning address on this profile'],
	checking: ['wait', 'Checking…'],
	error: ['bad', 'Could not reach the address'],
}

export function TipAdminView(p: TipAdminViewProps) {
	if (!p.canManage && !p.loading) {
		return (
			<div className={cn('tipjar admin', p.className)}>
				<div className="wrap notice">
					<h1>Owner and admins only.</h1>
				</div>
			</div>
		)
	}
	const [zapsClass, zapsText] = ZAPS_TEXT[p.wallet.zaps]
	return (
		<div className={cn('tipjar admin', p.className)}>
			<Backdrop />
			<div className="wrap">
				<div className="topbar">
					<div className="kicker">// tip jar · admin</div>
					<a className="btn small ghost" href="/tip" target="_blank" rel="noreferrer">
						Open /tip
					</a>
				</div>
				{p.error && (
					<div className="err" role="alert">
						{p.error}
					</div>
				)}
				{p.notice && (
					<div className="ok" role="status">
						{p.notice}
					</div>
				)}
				<div className="admin-grid">
					<div className="panel">
						<div className="ph">
							<h3>Tip wallet</h3>
							{!p.pluginAdded && <span className="pill wait">Plugin not added</span>}
						</div>
						<div className="pbody">
							<p className="sub" style={{ margin: 0, fontSize: 14 }}>
								A Nostr key used only for tips, kept apart from your shop and auction wallets. Its profile’s Lightning address receives the
								zaps.
							</p>
							<input
								className="field mono"
								placeholder="npub1…"
								aria-label="Tip wallet npub"
								value={p.npubInput}
								onChange={(e) => p.onNpubInput(e.target.value.trim())}
							/>
							<button
								type="button"
								className="btn small"
								disabled={p.savingNpub || !p.npubInput || p.npubInput === p.savedNpub}
								onClick={p.onSaveNpub}
							>
								{p.savingNpub ? 'Saving…' : 'Save tip wallet'}
							</button>
							<span className="lbl" style={{ margin: 0 }} id="tipjar-bar">
								Credit bar (sats in total)
							</span>
							<p className="sub" style={{ margin: 0, fontSize: 14 }}>
								Tippers who say yes and reach this are named in FUELLED_BY.md and the code. Everyone who says yes is in the commit. Lower it
								as sats buy more.
							</p>
							<input
								className="field mono"
								inputMode="numeric"
								aria-labelledby="tipjar-bar"
								value={p.thresholdInput}
								onChange={(e) => p.onThresholdInput(e.target.value.replace(/[^0-9]/g, ''))}
							/>
							<button
								type="button"
								className="btn small"
								disabled={p.savingThreshold || !p.thresholdInput || Number(p.thresholdInput) === p.creditThreshold}
								onClick={p.onSaveThreshold}
							>
								{p.savingThreshold ? 'Saving…' : 'Save credit bar'}
							</button>
							<div className="kv">
								Lightning address <b>{p.wallet.lud16 ?? '—'}</b>
							</div>
							<div className="kv">
								Zaps <span className={cn('pill', zapsClass)}>{zapsText}</span>
							</div>
							<div className="kv">
								Onchain{' '}
								<span className={cn('pill', p.wallet.onchain === 'on' ? 'good' : p.wallet.onchain === 'off' ? 'wait' : 'wait')}>
									{p.wallet.onchain === 'on' ? `On (${p.wallet.network})` : p.wallet.onchain === 'off' ? 'Off' : 'Checking…'}
								</span>
							</div>
							{p.wallet.onchain === 'off' && (
								<p className="fine" style={{ textAlign: 'left', margin: 0 }}>
									Onchain needs your server operator to set <span className="mono">TIP_JAR_XPUB</span> (a zpub, never a private key) and{' '}
									<span className="mono">TIP_JAR_FILE</span> (an absolute path outside the release folder).
								</p>
							)}
							{p.wallet.onchain === 'on' && p.wallet.lookups && (
								<p className="fine" style={{ textAlign: 'left', margin: 0 }}>
									Address lookups go to <span className="mono">{p.wallet.lookups}</span>, which sees every tip address. Set{' '}
									<span className="mono">TIP_JAR_ESPLORA_URL</span> to your own Esplora to keep them private.
								</p>
							)}
						</div>
					</div>

					<div className="panel">
						<div className="ph">
							<h3>The books</h3>
						</div>
						<div className="pbody">
							<div className="kv">
								Tipped <b>{fmt(p.stats.tipped)} sats</b>
							</div>
							<div className="kv">
								Spent <b>{fmt(p.stats.spent)} sats</b>
							</div>
							<div className="kv">
								In the jar <b>{fmt(p.stats.balance)} sats</b>
							</div>
							<div className="kv">
								Shipped <b>{fmt(p.stats.shipped)}</b>
							</div>
							<div className="kv">
								Named tippers <b>{fmt(p.stats.named)}</b>
							</div>
						</div>
					</div>

					<div className="panel wide">
						<div className="ph">
							<h3>{p.form.id ? 'Update a spend' : 'Log a spend'}</h3>
							<span className="fine" style={{ margin: 0 }}>
								Signed by {p.signedInAsTipKey ? 'the tip wallet key' : 'you'}
							</span>
						</div>
						<div className="pbody">
							<div className="formrow3">
								<input
									className="field"
									placeholder="What it paid for, e.g. Auction timer no longer drifts"
									aria-label="Title"
									maxLength={120}
									value={p.form.title}
									onChange={(e) => p.onForm({ ...p.form, title: e.target.value })}
								/>
								<input
									className="field"
									placeholder="Sats"
									aria-label="Sats spent"
									inputMode="numeric"
									value={p.form.sats}
									onChange={(e) => p.onForm({ ...p.form, sats: e.target.value.replace(/[^0-9]/g, '') })}
								/>
								<select
									className="field"
									aria-label="Status"
									value={p.form.status}
									onChange={(e) => p.onForm({ ...p.form, status: e.target.value as 'working' | 'shipped' })}
								>
									<option value="working">Working on it</option>
									<option value="shipped">Shipped</option>
								</select>
							</div>
							<input
								className="field mono"
								placeholder="https://github.com/PlebeianApp/Reckless/pull/…"
								aria-label="Pull request link"
								value={p.form.pr}
								onChange={(e) => p.onForm({ ...p.form, pr: e.target.value.trim() })}
							/>
							<div className="actions">
								<button
									type="button"
									className="btn small"
									disabled={p.savingSpend || !p.form.title || !p.form.sats}
									onClick={p.onSaveSpend}
								>
									{p.savingSpend ? 'Publishing…' : p.form.id ? 'Update spend' : 'Publish spend'}
								</button>
								{p.form.id && (
									<button
										type="button"
										className="btn small ghost"
										onClick={() => p.onForm({ id: null, title: '', sats: '', pr: '', status: 'working' })}
									>
										New spend
									</button>
								)}
							</div>
						</div>
					</div>

					<div className="panel wide">
						<div className="ph">
							<h3>Spends and credits</h3>
						</div>
						{p.spends.length === 0 && <div className="empty">No spends logged yet.</div>}
						{p.spends.map((row) => (
							<div className="pbody" key={row.spend.id} style={{ borderBottom: '1px solid var(--line)' }}>
								<div className="kv">
									<span>
										<span className={cn('pill', row.spend.status === 'shipped' ? 'good' : 'wait')}>
											{row.spend.status === 'shipped' ? 'Shipped' : 'Working'}
										</span>{' '}
										<b style={{ textAlign: 'left' }}>{row.spend.title}</b>
									</span>
									<b>{fmt(row.spend.sats)} sats</b>
								</div>
								{row.spend.pr && (
									<a className="pr" href={row.spend.pr} target="_blank" rel="noreferrer noopener">
										{prLabel(row.spend.pr)}
									</a>
								)}
								<span className="lbl" style={{ margin: 0 }}>
									Commit trailers
								</span>
								<pre className="copybox">{row.trailers.length ? row.trailers.join('\n') : 'No named backers (anonymous sats only).'}</pre>
								{row.comment && (
									<>
										<span className="lbl" style={{ margin: 0 }}>
											Code comment ({fmt(p.creditThreshold)}+ sats lifetime)
										</span>
										<pre className="copybox">{row.comment}</pre>
									</>
								)}
								<div className="actions">
									<button type="button" className="btn small ghost" onClick={() => p.onEditSpend(row.spend)}>
										Edit
									</button>
									{row.spend.status === 'shipped' && row.backers.length > 0 && (
										<button type="button" className="btn small ghost" disabled={p.thanking === row.spend.id} onClick={() => p.onThank(row)}>
											{p.thanking === row.spend.id ? 'Sending…' : `Send thank-you DMs (${row.backers.length})`}
										</button>
									)}
								</div>
							</div>
						))}
					</div>

					<div className="panel">
						<div className="ph">
							<h3>Messages waiting</h3>
						</div>
						{p.awaiting.length === 0 && <div className="empty">Nothing to approve.</div>}
						{p.awaiting.map(({ tip, who }) => (
							<div className="msgrow" key={tip.id}>
								<p>
									<b>{who}</b> · {fmt(tip.sats)} sats
									<br />“{tip.message}”
								</p>
								<div className="actions">
									<button type="button" className="btn small" disabled={p.moderating === tip.id} onClick={() => p.onApprove(tip.id, true)}>
										Show
									</button>
									<button
										type="button"
										className="btn small ghost"
										disabled={p.moderating === tip.id}
										onClick={() => p.onApprove(tip.id, false)}
									>
										Hide
									</button>
								</div>
							</div>
						))}
					</div>

					<div className="panel">
						<div className="ph">
							<h3>Messages on the page</h3>
						</div>
						{p.shown.length === 0 && <div className="empty">None yet.</div>}
						{p.shown.map(({ tip, who }) => (
							<div className="msgrow" key={tip.id}>
								<p>
									<b>{who}</b> · “{tip.message}”
								</p>
								<button
									type="button"
									className="btn small ghost"
									disabled={p.moderating === tip.id}
									onClick={() => p.onApprove(tip.id, false)}
								>
									Hide
								</button>
							</div>
						))}
					</div>

					<div className="panel wide">
						<div className="ph">
							<h3>FUELLED_BY.md</h3>
						</div>
						<div className="pbody">
							<p className="sub" style={{ margin: 0, fontSize: 14 }}>
								Paste into the repository, or run <span className="mono">bun scripts/tip-credits.ts</span>.
							</p>
							<pre className="copybox">{p.fuelledBy}</pre>
						</div>
					</div>
				</div>
			</div>
		</div>
	)
}
