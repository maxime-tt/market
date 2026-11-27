import { useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
	buildManifest,
	findWorkshopItem,
	INSTALLED_PLUGINS,
	MANIFEST_FILE,
	PLUGIN_CAPABILITIES,
	searchWorkshop,
	slugifyId,
	validateManifestInput,
	WORKSHOP_ITEMS,
	type WorkshopItem,
	type WorkshopKind,
	type WorkshopManifestInput,
} from '@platform/extensions/workshop/catalog'
import './workshop.css'

export interface WorkshopPageProps {
	item?: string
	view?: 'mine'
	onNavigate: (search: { item?: string; view?: 'mine' }) => void
}

const SAVED_KEY = 'workshop:saved-apps'

function useSavedApps(): [string[], (id: string) => void] {
	const [saved, setSaved] = useState<string[]>([])
	useEffect(() => {
		try {
			setSaved(JSON.parse(localStorage.getItem(SAVED_KEY) ?? '[]') as string[])
		} catch {
			setSaved([])
		}
	}, [])
	const toggle = (id: string) =>
		setSaved((prev) => {
			const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
			localStorage.setItem(SAVED_KEY, JSON.stringify(next))
			return next
		})
	return [saved, toggle]
}

const EXPLAIN: Record<WorkshopKind, { icon: string; colour: string; title: string; text: string }> = {
	plugin: {
		icon: '⚡',
		colour: 'var(--pink)',
		title: 'Plugins add features to your shop.',
		text: 'They run inside your Plebeian site, can only touch what you approve, and can be switched off any time.',
	},
	app: {
		icon: '▦',
		colour: 'var(--cyan)',
		title: 'Apps are complete programs of their own.',
		text: "Open them on the web, or run them yourself on your own server. They don't change your shop.",
	},
}

function Icon({ item, size }: { item: WorkshopItem; size?: number }) {
	return (
		<div className="app-ico" style={{ background: item.colour, ...(size ? { width: size, height: size } : {}) }} aria-hidden="true">
			{item.name[0]}
		</div>
	)
}

function TrustLine({ item }: { item: WorkshopItem }) {
	if (item.status === 'wanted') return <span className="trust warn">◌ Wanted: build this</span>
	return <span className="trust warn">◌ Not yet reproduced</span>
}

function Card({ item, onOpen }: { item: WorkshopItem; onOpen: () => void }) {
	const wanted = item.status === 'wanted'
	return (
		<button className="card" data-wanted={wanted} onClick={onOpen}>
			<div className="card-top">
				<Icon item={item} />
				<div style={{ minWidth: 0 }}>
					<h4>{item.name}</h4>
					<div className="by">{item.by ?? 'Looking for a maker'}</div>
				</div>
			</div>
			<div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
				<span className={`tag ${item.kind === 'plugin' ? 'pink' : 'cyan'}`}>{item.kind === 'plugin' ? 'Plugin' : 'App'}</span>
				<span className="tag">{item.category}</span>
				{item.essential && <span className="tag lime">★ Essential</span>}
				{wanted && <span className="tag amber">Idea</span>}
			</div>
			<p>{item.tagline}</p>
			<div className="card-foot">
				<TrustLine item={item} />
				<span>{item.price === 'free' ? 'Free' : 'Sats'}</span>
			</div>
		</button>
	)
}

/* ---------- home ---------- */

function Home({
	onOpen,
	onInstall,
	onShare,
	onMine,
	mineCount,
}: {
	onOpen: (id: string) => void
	onInstall: () => void
	onShare: (item?: WorkshopItem) => void
	onMine: () => void
	mineCount: number
}) {
	const [kind, setKind] = useState<WorkshopKind>('plugin')
	const [cat, setCat] = useState('All')
	const [query, setQuery] = useState('')
	const ofKind = WORKSHOP_ITEMS.filter((i) => i.kind === kind)
	const cats = ['All', ...new Set(ofKind.map((i) => i.category))]
	const list = searchWorkshop(ofKind, query).filter((i) => cat === 'All' || i.category === cat)
	const count = (k: WorkshopKind) => WORKSHOP_ITEMS.filter((i) => i.kind === k).length
	const featured = findWorkshopItem('plebeian.clanker-audit')!
	const ex = EXPLAIN[kind]

	return (
		<main className="wrap">
			<section className="top">
				<div>
					<div className="crumbs" style={{ padding: 0, marginBottom: 6 }}>
						Plebeian / Workshop
					</div>
					<h1>Workshop</h1>
					<p>Add features to your shop, or find full apps made by the community.</p>
				</div>
				<div className="top-r">
					<button className="btn ghost" onClick={onMine}>
						My installs <span className="cnt">{mineCount}</span>
					</button>
					<button className="btn pink" onClick={() => onShare()}>
						＋ Share yours
					</button>
				</div>
			</section>

			<label className="bigsearch">
				<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
					<circle cx="11" cy="11" r="7" />
					<path d="m20 20-3.5-3.5" />
				</svg>
				<input
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder="Search plugins and apps"
					aria-label="Search plugins and apps"
				/>
			</label>

			<div className="tabs2" role="tablist">
				{(['plugin', 'app'] as const).map((k) => (
					<button
						key={k}
						role="tab"
						aria-selected={kind === k}
						data-kind={k}
						onClick={() => {
							setKind(k)
							setCat('All')
						}}
					>
						{k === 'plugin' ? 'Plugins' : 'Apps'} <span>{count(k)}</span>
					</button>
				))}
			</div>
			<div className="explain">
				<span className="ei" style={{ background: `color-mix(in srgb,${ex.colour} 16%,var(--bg2))`, color: ex.colour }}>
					{ex.icon}
				</span>
				<span>
					<b>{ex.title}</b> {ex.text}
				</span>
			</div>

			{kind === 'plugin' && (
				<div className="rec">
					<Icon item={featured} />
					<div className="rec-t">
						<div className="rec-k">Recommended for every shop</div>
						<b>{featured.name}</b>
						<span>{featured.tagline}</span>
					</div>
					<span className="trust ok hide-s">✓ Built into this site</span>
					<div className="rec-a">
						<button className="btn" onClick={() => onOpen(featured.id)}>
							Details
						</button>
						<button className="btn pink" onClick={onInstall}>
							Add to my shop
						</button>
					</div>
				</div>
			)}

			<div className="filters">
				{cats.map((c) => (
					<button key={c} className="chip" aria-pressed={c === cat} onClick={() => setCat(c)}>
						{c}
					</button>
				))}
			</div>
			<div className="sec-h" style={{ marginTop: 4 }}>
				<h2>
					{query ? 'Matching' : 'All'} <em>{kind === 'plugin' ? 'plugins' : 'apps'}</em>
				</h2>
			</div>
			<div className="grid">
				{list.map((item) => (
					<Card key={item.id} item={item} onOpen={() => (item.status === 'wanted' ? onShare(item) : onOpen(item.id))} />
				))}
				{list.length === 0 && <div className="note">Nothing matches yet. Could you build it?</div>}
			</div>

			<div className="ticker" aria-hidden="true">
				<span>
					{'Signed on Nostr ✶ Reproducible builds ✶ Permissions you approve ✶ Paid in sats or free ✶ Built by plebs ✶ '.repeat(2)}
				</span>
			</div>

			<div className="sec-h">
				<h2>
					How <em>trust</em> works
				</h2>
			</div>
			<div className="how">
				<div>
					<b>Signed</b>
					<p>Every release will be a Nostr event signed by its maker, with a fingerprint for each file.</p>
				</div>
				<div>
					<b>Reproduced</b>
					<p>Other builders rebuild it from the published code and sign that the result matches.</p>
				</div>
				<div>
					<b>Permissioned</b>
					<p>Plugins list exactly what they can touch. You approve that list, and they get nothing more.</p>
				</div>
				<div>
					<b>Reversible</b>
					<p>Switch off or roll back any plugin. Your shop keeps working without it.</p>
				</div>
			</div>
		</main>
	)
}

/* ---------- detail ---------- */

function Detail({
	item,
	onHome,
	onInstall,
	saved,
	onSave,
}: {
	item: WorkshopItem
	onHome: () => void
	onInstall: () => void
	saved: boolean
	onSave: () => void
}) {
	const isPlugin = item.kind === 'plugin'
	return (
		<main className="wrap">
			<div className="crumbs">
				<button onClick={onHome}>Workshop</button>/<button onClick={onHome}>{isPlugin ? 'Plugins' : 'Apps'}</button>/
				<span>{item.name}</span>
			</div>
			<div className="detail">
				<div>
					<div className="d-head">
						<Icon item={item} />
						<div>
							<h1>{item.name}</h1>
							<div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
								{item.essential && <span className="tag lime">★ Essential</span>}
								<span className={`tag ${isPlugin ? 'pink' : 'cyan'}`}>{isPlugin ? 'Plugin' : 'App'}</span>
								<span className="tag">{item.category}</span>
								{item.runtimes && <span className="tag">{item.runtimes.join(' + ')}</span>}
							</div>
						</div>
					</div>
					<div className="prose">
						{(item.description ?? [item.tagline]).map((p) => (
							<p key={p}>{p}</p>
						))}
					</div>
					{item.permissions && (
						<div className="panel" style={{ marginBottom: 16 }}>
							<h3>What it can do</h3>
							{item.permissions.map((perm) => (
								<div className="perm" key={perm.label}>
									<span className="pi">{perm.risk === 'medium' ? '⌂' : '◎'}</span>
									<div>
										{perm.label}
										<small>{perm.detail}</small>
									</div>
									<span className={`risk ${perm.risk === 'medium' ? 'md' : 'lo'}`}>{perm.scope}</span>
								</div>
							))}
						</div>
					)}
					<div className="panel reviews">
						<h3>From other shops</h3>
						<div className="rv">
							<p>No reviews yet. Reviews will be signed Nostr notes, with zaps in sats.</p>
						</div>
					</div>
				</div>
				<aside>
					<div className="panel">
						<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
							<span style={{ font: '400 34px var(--serif)' }}>{item.price === 'free' ? 'Free' : 'Sats'}</span>
							<span style={{ color: 'var(--faint)', fontSize: 13 }}>zaps welcome</span>
						</div>
						{isPlugin ? (
							<button className="btn pink" style={{ width: '100%', justifyContent: 'center' }} onClick={onInstall}>
								Add to my shop
							</button>
						) : (
							<div style={{ display: 'grid', gap: 8 }}>
								{item.code && (
									<a
										className="btn pink"
										style={{ justifyContent: 'center', textDecoration: 'none' }}
										href={item.code}
										target="_blank"
										rel="noreferrer noopener"
									>
										Get the code
									</a>
								)}
								<button className="btn" style={{ justifyContent: 'center' }} onClick={onSave}>
									{saved ? 'Saved to My installs' : 'Save to My installs'}
								</button>
							</div>
						)}
						<div className="note">
							{isPlugin ? (
								<>
									Plugins run on your own shop. Find them under <b>Admin → Plugins</b>.
								</>
							) : (
								<>Apps stand on their own: they don't change your shop.</>
							)}
						</div>
					</div>
					<div className="panel">
						<h3 style={{ fontSize: 24 }}>Trust</h3>
						{item.by && (
							<div className="check">
								<i>✓</i>
								<span>
									Made by <b style={{ color: 'var(--text)' }}>{item.by}</b>
								</span>
							</div>
						)}
						{item.code && (
							<div className="check">
								<i>✓</i>
								<span>Code published</span>
							</div>
						)}
						{item.adminPath && (
							<div className="check">
								<i>✓</i>
								<span>Code ships with this site</span>
							</div>
						)}
						<div className="check">
							<i style={{ borderColor: 'var(--amber)', color: 'var(--amber)', background: 'transparent' }}>◌</i>
							<span>Not yet reproduced by other builders</span>
						</div>
						<div className="check">
							<i>✓</i>
							<span>No trackers, no third-party fonts</span>
						</div>
					</div>
					<div className="panel">
						<div className="kv">
							{item.version && (
								<>
									<span>Version</span>
									<b>{item.version}</b>
								</>
							)}
							<span>Id</span>
							<b className="mono">{item.id}</b>
							{item.runtimes && (
								<>
									<span>Runs on</span>
									<b>{item.runtimes.join(' · ')}</b>
								</>
							)}
							{item.code && (
								<>
									<span>Code</span>
									<b className="mono">{item.code.replace('https://', '')}</b>
								</>
							)}
						</div>
					</div>
				</aside>
			</div>
		</main>
	)
}

/* ---------- my installs ---------- */

function Mine({ onHome, onOpen, saved }: { onHome: () => void; onOpen: (id: string) => void; saved: string[] }) {
	const apps = saved.map((id) => findWorkshopItem(id)).filter((x): x is WorkshopItem => !!x)
	return (
		<main className="wrap">
			<div className="crumbs">
				<button onClick={onHome}>Workshop</button>/<span>My installs</span>
			</div>
			<section className="hero" style={{ paddingBottom: 20 }}>
				<h1>
					My <em>installs</em>
				</h1>
				<div style={{ display: 'grid' }}>
					<p>Plugins on this site, and the apps you've saved on this device.</p>
				</div>
			</section>
			<div className="panel" style={{ marginBottom: 18 }}>
				<h3>Plugins on this site</h3>
				{INSTALLED_PLUGINS.map((p) => (
					<div className="installed-row" key={p.id}>
						<Icon item={p} />
						<div>
							<b>{p.name}</b>
							<div style={{ color: 'var(--faint)', fontSize: 13 }}>Built in · admins see it under Admin → Security</div>
						</div>
						<span className="tag">{p.version}</span>
						{p.adminPath && (
							<Link className="btn sm" to={p.adminPath} style={{ textDecoration: 'none' }}>
								Open
							</Link>
						)}
					</div>
				))}
			</div>
			<div className="panel" style={{ marginBottom: 60 }}>
				<h3>Saved apps</h3>
				{apps.length === 0 && <p style={{ color: 'var(--muted)', margin: 0 }}>None yet. Save an app from its page.</p>}
				{apps.map((a) => (
					<div className="installed-row" key={a.id}>
						<Icon item={a} />
						<div>
							<b>{a.name}</b>
							<div style={{ color: 'var(--faint)', fontSize: 13 }}>{a.tagline}</div>
						</div>
						<span className="tag cyan">App</span>
						<button className="btn sm" onClick={() => onOpen(a.id)}>
							Open
						</button>
					</div>
				))}
			</div>
		</main>
	)
}

/* ---------- sheets ---------- */

function Sheet({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
		document.addEventListener('keydown', onKey)
		return () => document.removeEventListener('keydown', onKey)
	}, [onClose])
	return (
		<div className="scrim open" onClick={(e) => e.target === e.currentTarget && onClose()}>
			<div className="sheet" role="dialog" aria-modal="true">
				<button className="sheet-close" onClick={onClose} aria-label="Close">
					×
				</button>
				{children}
			</div>
		</div>
	)
}

function InstallSheet({ onClose }: { onClose: () => void }) {
	const item = findWorkshopItem('plebeian.clanker-audit')!
	const host = typeof window === 'undefined' ? 'this site' : window.location.host
	return (
		<Sheet onClose={onClose}>
			<span className="tag pink">Add plugin</span>
			<h3 style={{ marginTop: 12 }}>Add {item.name}</h3>
			<p style={{ color: 'var(--muted)', margin: '6px 0 16px' }}>
				It will be able to do the following on <b style={{ color: 'var(--text)' }}>{host}</b>:
			</p>
			{item.permissions!.slice(0, 4).map((p) => (
				<div className="check" key={p.label}>
					<i>✓</i>
					<span>{p.label}</span>
				</div>
			))}
			<div className="note">
				Its code already ships with this site. To switch it on, the server operator installs the weekly timer once (about two minutes, steps
				on the Security page). Runs Mondays at 06:00. The clanker threat group comes later and stays off until you choose to join.
			</div>
			<div className="sheet-foot">
				<button className="btn ghost" onClick={onClose}>
					Cancel
				</button>
				<Link className="btn pink" to="/admin/security" style={{ textDecoration: 'none' }}>
					Go to setup
				</Link>
			</div>
		</Sheet>
	)
}

function ShareSheet({ onClose, idea }: { onClose: () => void; idea?: WorkshopItem }) {
	const [form, setForm] = useState<WorkshopManifestInput>({
		kind: idea?.kind ?? 'plugin',
		name: idea?.name ?? '',
		id: idea ? slugifyId(idea.name) : '',
		version: '0.1.0',
		description: idea?.tagline ?? '',
		code: '',
		capabilities: [],
		price: 'free',
	})
	const [idTouched, setIdTouched] = useState(!!idea)
	const [copied, setCopied] = useState(false)
	const errors = useMemo(() => validateManifestInput(form), [form])
	const ok = Object.keys(errors).length === 0
	const json = JSON.stringify(buildManifest(form), null, 2)
	const set = <K extends keyof WorkshopManifestInput>(k: K, v: WorkshopManifestInput[K]) => setForm((f) => ({ ...f, [k]: v }))
	const err = (k: string) => (form[k as keyof WorkshopManifestInput] !== '' && errors[k] ? <div className="err">{errors[k]}</div> : null)

	const download = () => {
		const a = document.createElement('a')
		a.href = URL.createObjectURL(new Blob([json + '\n'], { type: 'application/json' }))
		a.download = MANIFEST_FILE
		a.click()
		setTimeout(() => URL.revokeObjectURL(a.href), 1000)
	}

	return (
		<Sheet onClose={onClose}>
			<span className="tag pink">Share with the community</span>
			<h3 style={{ marginTop: 12 }}>{idea ? `Build ${idea.name}` : 'Submit to the Workshop'}</h3>
			<p style={{ color: 'var(--muted)', margin: '6px 0 14px', fontSize: 14 }}>
				Fill this in to make the <span className="mono">{MANIFEST_FILE}</span> that goes at the root of your code.
			</p>
			<div className="choice">
				{(['plugin', 'app'] as const).map((k) => (
					<button key={k} aria-pressed={form.kind === k} onClick={() => set('kind', k)}>
						<b>{k === 'plugin' ? 'Plugin' : 'App'}</b>
						<small>{k === 'plugin' ? 'Adds features to a Plebeian shop' : 'A complete application of its own'}</small>
					</button>
				))}
			</div>
			<div className="field">
				<label htmlFor="ws-name">Name</label>
				<input
					id="ws-name"
					value={form.name}
					onChange={(e) => setForm((f) => ({ ...f, name: e.target.value, id: idTouched ? f.id : slugifyId(e.target.value) }))}
				/>
				{err('name')}
			</div>
			<div className="field">
				<label htmlFor="ws-id">Id</label>
				<input
					id="ws-id"
					className="mono"
					value={form.id}
					onChange={(e) => {
						setIdTouched(true)
						set('id', e.target.value)
					}}
				/>
				{err('id')}
			</div>
			<div className="field">
				<label htmlFor="ws-version">Version</label>
				<input id="ws-version" className="mono" value={form.version} onChange={(e) => set('version', e.target.value)} />
				{err('version')}
			</div>
			<div className="field">
				<label htmlFor="ws-desc">What it does</label>
				<textarea id="ws-desc" rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} />
				{err('description')}
			</div>
			<div className="field">
				<label htmlFor="ws-code">Code</label>
				<input
					id="ws-code"
					placeholder="nostr://npub1…/repo, naddr1… or https://…"
					value={form.code}
					onChange={(e) => set('code', e.target.value)}
				/>
				{err('code')}
			</div>
			{form.kind === 'plugin' && (
				<div className="field">
					<label>What it needs</label>
					<div className="capgrid">
						{PLUGIN_CAPABILITIES.map((c) => (
							<label key={c.id}>
								<input
									type="checkbox"
									checked={form.capabilities.includes(c.id)}
									onChange={(e) =>
										set('capabilities', e.target.checked ? [...form.capabilities, c.id] : form.capabilities.filter((x) => x !== c.id))
									}
								/>
								{c.label}
							</label>
						))}
					</div>
				</div>
			)}
			<div className="field">
				<label htmlFor="ws-price">Price</label>
				<select id="ws-price" value={form.price} onChange={(e) => set('price', e.target.value as 'free' | 'sats')}>
					<option value="free">Free, zaps welcome</option>
					<option value="sats">A price in sats</option>
				</select>
				{form.price === 'sats' && (
					<input
						style={{ marginTop: 8 }}
						type="number"
						min={1}
						placeholder="sats"
						value={form.priceSats ?? ''}
						onChange={(e) => set('priceSats', e.target.value ? Number(e.target.value) : undefined)}
						aria-label="Price in sats"
					/>
				)}
				{errors.price && form.price === 'sats' && <div className="err">{errors.price}</div>}
			</div>
			<div className="field">
				<label>{MANIFEST_FILE}</label>
				<pre className="json">{json}</pre>
			</div>
			<div className="note">
				Next, signed listings: you'll sign each release with your Nostr key, and other builders reproduce it to raise its trust. Until then,
				share your manifest and code link with the Plebeian team.
			</div>
			<div className="sheet-foot">
				<button
					className="btn ghost"
					disabled={!ok}
					onClick={() => {
						void navigator.clipboard?.writeText(json)
						setCopied(true)
						setTimeout(() => setCopied(false), 1400)
					}}
				>
					{copied ? 'Copied' : 'Copy'}
				</button>
				<button className="btn pink" disabled={!ok} onClick={download} title={ok ? '' : 'Fix the fields above first'}>
					Download {MANIFEST_FILE}
				</button>
			</div>
		</Sheet>
	)
}

/* ---------- page ---------- */

export function WorkshopPage({ item: itemId, view, onNavigate }: WorkshopPageProps) {
	const [sheet, setSheet] = useState<null | { type: 'install' } | { type: 'share'; idea?: WorkshopItem }>(null)
	const [saved, toggleSaved] = useSavedApps()
	const item = findWorkshopItem(itemId)

	useEffect(() => {
		window.scrollTo(0, 0)
	}, [itemId, view])

	const home = () => onNavigate({})
	const open = (id: string) => onNavigate({ item: id })
	const install = () => setSheet({ type: 'install' })

	return (
		<div className="ws">
			{view === 'mine' ? (
				<Mine onHome={home} onOpen={open} saved={saved} />
			) : item ? (
				<Detail item={item} onHome={home} onInstall={install} saved={saved.includes(item.id)} onSave={() => toggleSaved(item.id)} />
			) : (
				<Home
					onOpen={open}
					onInstall={install}
					onShare={(idea) => setSheet({ type: 'share', idea })}
					onMine={() => onNavigate({ view: 'mine' })}
					mineCount={INSTALLED_PLUGINS.length + saved.length}
				/>
			)}
			{sheet?.type === 'install' && <InstallSheet onClose={() => setSheet(null)} />}
			{sheet?.type === 'share' && <ShareSheet idea={sheet.idea} onClose={() => setSheet(null)} />}
		</div>
	)
}
