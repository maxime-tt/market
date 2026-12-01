import { useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { nip19 } from 'nostr-tools'
import {
	BUILT_IN_PLUGINS,
	buildManifest,
	findWorkshopItem,
	isAddable,
	MANIFEST_FILE,
	mergeWorkshopItems,
	PLUGIN_CAPABILITIES,
	searchWorkshop,
	slugifyId,
	validateManifestInput,
	type WorkshopItem,
	type WorkshopKind,
	type WorkshopManifest,
	type WorkshopManifestInput,
} from '@platform/extensions/workshop/catalog'
import './workshop.css'

/** This site's plugins, as the page needs them (`useSitePlugins` supplies it). */
export interface WorkshopSite {
	added: ReadonlySet<string>
	canManage: boolean
	signedIn: boolean
	loading: boolean
	busy: string | null
	setAdded: (id: string, added: boolean, version?: string) => Promise<void>
}

export interface WorkshopPageProps {
	item?: string
	view?: 'mine'
	onNavigate: (search: { item?: string; view?: 'mine' }) => void
	site: WorkshopSite
	/** Signed community listings read from relays. */
	community?: readonly WorkshopItem[]
	/** Signs and publishes a listing; absent when the visitor can't sign. */
	onPublish?: (manifest: WorkshopManifest) => Promise<void>
}

function shortNpub(pubkey: string): string {
	try {
		const npub = nip19.npubEncode(pubkey)
		return `${npub.slice(0, 12)}…${npub.slice(-4)}`
	} catch {
		return pubkey.slice(0, 10)
	}
}

function makerOf(item: WorkshopItem): string | undefined {
	return item.by ?? (item.pubkey ? shortNpub(item.pubkey) : undefined)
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

function TrustLine({ item, added }: { item: WorkshopItem; added?: boolean }) {
	if (item.status === 'wanted') return <span className="trust warn">◌ Wanted: build this</span>
	if (added) return <span className="trust ok">✓ On this shop</span>
	if (item.source === 'community') return <span className="trust warn">◌ Community · not reviewed</span>
	if (isAddable(item)) return <span className="trust ok">✓ Ships with Plebeian</span>
	return <span className="trust warn">◌ Not yet reproduced</span>
}

function Card({ item, onOpen, added }: { item: WorkshopItem; onOpen: () => void; added?: boolean }) {
	const wanted = item.status === 'wanted'
	return (
		<button className="card" data-wanted={wanted} onClick={onOpen}>
			<div className="card-top">
				<Icon item={item} />
				<div style={{ minWidth: 0 }}>
					<h4>{item.name}</h4>
					<div className="by">{makerOf(item) ?? 'Looking for a maker'}</div>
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
				<TrustLine item={item} added={added} />
				<span>{item.price === 'free' ? 'Free' : item.priceSats ? `${item.priceSats.toLocaleString()} sats` : 'Sats'}</span>
			</div>
		</button>
	)
}

/* ---------- home ---------- */

function Home({
	items,
	added,
	onOpen,
	onInstall,
	onShare,
	onMine,
	mineCount,
}: {
	items: readonly WorkshopItem[]
	added: ReadonlySet<string>
	onOpen: (id: string) => void
	onInstall: (item: WorkshopItem) => void
	onShare: (item?: WorkshopItem) => void
	onMine: () => void
	mineCount: number
}) {
	const [kind, setKind] = useState<WorkshopKind>('plugin')
	const [cat, setCat] = useState('All')
	const [query, setQuery] = useState('')
	const ofKind = items.filter((i) => i.kind === kind)
	const cats = ['All', ...new Set(ofKind.map((i) => i.category))]
	const list = searchWorkshop(ofKind, query).filter((i) => cat === 'All' || i.category === cat)
	const count = (k: WorkshopKind) => items.filter((i) => i.kind === k).length
	const featured = findWorkshopItem('plebeian.security-audit')!
	const featuredAdded = added.has(featured.id)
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
					<span className="trust ok hide-s">{featuredAdded ? '✓ On this shop' : '✓ Ships with Plebeian'}</span>
					<div className="rec-a">
						<button className="btn" onClick={() => onOpen(featured.id)}>
							Details
						</button>
						{featuredAdded ? (
							<Link className="btn pink" to={featured.adminPath!} style={{ textDecoration: 'none' }}>
								Open
							</Link>
						) : (
							<button className="btn pink" onClick={() => onInstall(featured)}>
								Add to my shop
							</button>
						)}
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
					<Card
						key={item.id}
						item={item}
						added={added.has(item.id)}
						onOpen={() => (item.status === 'wanted' ? onShare(item) : onOpen(item.id))}
					/>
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
	site,
	onHome,
	onInstall,
	saved,
	onSave,
}: {
	item: WorkshopItem
	site: WorkshopSite
	onHome: () => void
	onInstall: (item: WorkshopItem) => void
	saved: boolean
	onSave: () => void
}) {
	const isPlugin = item.kind === 'plugin'
	const addable = isAddable(item)
	const added = site.added.has(item.id)
	const [error, setError] = useState<string | null>(null)
	const remove = async () => {
		setError(null)
		try {
			await site.setAdded(item.id, false)
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Could not remove it')
		}
	}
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
							<span style={{ font: '400 34px var(--serif)' }}>
								{item.price === 'free' ? 'Free' : item.priceSats ? `${item.priceSats.toLocaleString()} sats` : 'Sats'}
							</span>
							<span style={{ color: 'var(--faint)', fontSize: 13 }}>zaps welcome</span>
						</div>
						{isPlugin && addable && added ? (
							<div style={{ display: 'grid', gap: 8 }}>
								<Link className="btn pink" to={item.adminPath!} style={{ justifyContent: 'center', textDecoration: 'none' }}>
									✓ Added · Open
								</Link>
								{site.canManage && (
									<button
										className="btn"
										style={{ justifyContent: 'center' }}
										onClick={() => void remove()}
										disabled={site.busy === item.id}
									>
										{site.busy === item.id ? 'Removing…' : 'Remove from my shop'}
									</button>
								)}
								{error && <div className="err">{error}</div>}
							</div>
						) : isPlugin && addable ? (
							<button className="btn pink" style={{ width: '100%', justifyContent: 'center' }} onClick={() => onInstall(item)}>
								Add to my shop
							</button>
						) : isPlugin ? (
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
							</div>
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
							{isPlugin && !addable ? (
								<>
									A community plugin: its code is its maker's, not reviewed by Plebeian. Read it before you run it. One-click Add is for
									plugins that ship with Plebeian.
								</>
							) : isPlugin ? (
								<>
									Plugins run on your own shop. Once added, find it under <b>Admin → Plugins</b>.
								</>
							) : (
								<>Apps stand on their own: they don't change your shop.</>
							)}
						</div>
					</div>
					<div className="panel">
						<h3 style={{ fontSize: 24 }}>Trust</h3>
						{makerOf(item) && (
							<div className="check">
								<i>✓</i>
								<span>
									{item.source === 'community' ? 'Signed by ' : 'Made by '}
									<b style={{ color: 'var(--text)' }} className={item.by ? undefined : 'mono'}>
										{makerOf(item)}
									</b>
								</span>
							</div>
						)}
						{item.code && (
							<div className="check">
								<i>✓</i>
								<span>Code published</span>
							</div>
						)}
						{addable && (
							<div className="check">
								<i>✓</i>
								<span>Code ships with Plebeian</span>
							</div>
						)}
						{item.source === 'community' && (
							<div className="check">
								<i style={{ borderColor: 'var(--amber)', color: 'var(--amber)', background: 'transparent' }}>◌</i>
								<span>Not reviewed by Plebeian</span>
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
									<b className="mono" style={{ overflowWrap: 'anywhere' }}>
										{item.code.replace('https://', '')}
									</b>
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

function Mine({
	onHome,
	onOpen,
	saved,
	site,
	community,
}: {
	onHome: () => void
	onOpen: (id: string) => void
	saved: string[]
	site: WorkshopSite
	community: readonly WorkshopItem[]
}) {
	const apps = saved.map((id) => findWorkshopItem(id, community)).filter((x): x is WorkshopItem => !!x)
	const plugins = BUILT_IN_PLUGINS.filter((p) => site.added.has(p.id))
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
				{plugins.length === 0 && (
					<p style={{ color: 'var(--muted)', margin: 0 }}>None yet. Add one from its page; it shows up in your admin menu.</p>
				)}
				{plugins.map((p) => (
					<div className="installed-row" key={p.id}>
						<Icon item={p} />
						<div>
							<b>{p.name}</b>
							<div style={{ color: 'var(--faint)', fontSize: 13 }}>Added · admins open it from the admin menu</div>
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

function AddSheet({ item, site, onClose }: { item: WorkshopItem; site: WorkshopSite; onClose: () => void }) {
	const host = typeof window === 'undefined' ? 'this site' : window.location.host
	const [error, setError] = useState<string | null>(null)
	const added = site.added.has(item.id)
	const busy = site.busy === item.id
	const add = async () => {
		setError(null)
		try {
			await site.setAdded(item.id, true, item.version)
		} catch (e) {
			setError(e instanceof Error ? e.message : 'Could not add it')
		}
	}
	return (
		<Sheet onClose={onClose}>
			<span className="tag pink">{added ? 'Added' : 'Add plugin'}</span>
			<h3 style={{ marginTop: 12 }}>{added ? `${item.name} is on your shop` : `Add ${item.name}`}</h3>
			{added ? (
				<>
					<p style={{ color: 'var(--muted)', margin: '6px 0 16px' }}>
						It's in your admin menu now. Its first check from the outside starts when you open it.
					</p>
					<div className="sheet-foot">
						<button className="btn ghost" onClick={onClose}>
							Close
						</button>
						<Link className="btn pink" to={item.adminPath!} style={{ textDecoration: 'none' }}>
							Open {item.adminPath === '/admin/security' ? 'Security' : item.name}
						</Link>
					</div>
				</>
			) : (
				<>
					<p style={{ color: 'var(--muted)', margin: '6px 0 16px' }}>
						It will be able to do the following on <b style={{ color: 'var(--text)' }}>{host}</b>:
					</p>
					{(item.permissions ?? []).slice(0, 4).map((p) => (
						<div className="check" key={p.label}>
							<i>✓</i>
							<span>{p.label}</span>
						</div>
					))}
					<div className="note">
						{item.id === 'plebeian.security-audit'
							? 'Adding it checks your shop from the outside straight away: TLS, security headers, leaked files, trackers and your Nostr relays. The deeper weekly server check needs your server operator to install a timer once; the steps are on the Security page. The clanker threat group comes later and stays off until you join.'
							: item.id === 'plebeian.tip-jar'
								? 'Adding it opens a public /tip page. Set your dedicated tip wallet on the Tip Jar page first: a Nostr key whose Lightning address accepts zaps, kept apart from your shop and auction wallets.'
								: item.id === 'plebeian.fake-auctions'
									? "Adding it opens a Fake Auctions page for the owner and admins. Pick how many lots, which durations and over what span, then Start. Fake sats only, on this site's own relay."
									: 'Its code ships with Plebeian. You can remove it any time.'}
					</div>
					{!site.loading && !site.signedIn && <div className="err">Sign in as this shop's owner or an admin to add plugins.</div>}
					{!site.loading && site.signedIn && !site.canManage && (
						<div className="err">Only this shop's owner and admins can add plugins. Send them this page.</div>
					)}
					{error && <div className="err">{error}</div>}
					<div className="sheet-foot">
						<button className="btn ghost" onClick={onClose}>
							Cancel
						</button>
						<button className="btn pink" onClick={() => void add()} disabled={!site.canManage || busy}>
							{busy ? 'Adding…' : 'Add to my shop'}
						</button>
					</div>
				</>
			)}
		</Sheet>
	)
}

function ShareSheet({
	onClose,
	idea,
	onPublish,
}: {
	onClose: () => void
	idea?: WorkshopItem
	onPublish?: (manifest: WorkshopManifest) => Promise<void>
}) {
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
	const [publishing, setPublishing] = useState<'idle' | 'busy' | 'done'>('idle')
	const [publishError, setPublishError] = useState<string | null>(null)
	const publish = async () => {
		if (!onPublish) return
		setPublishing('busy')
		setPublishError(null)
		try {
			await onPublish(buildManifest(form))
			setPublishing('done')
		} catch (e) {
			setPublishing('idle')
			setPublishError(e instanceof Error ? e.message : 'Could not publish it')
		}
	}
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
				{onPublish
					? 'Publish signs this listing with your Nostr key and sends it to relays. It shows in the Workshop as a community listing that links to your code. Publishing the same id again replaces it.'
					: 'Sign in to publish this listing with your Nostr key, or download the file and put it at the root of your code.'}
			</div>
			{publishing === 'done' && <div className="note">Published. It shows in the Workshop as soon as relays pass it on.</div>}
			{publishError && <div className="err">{publishError}</div>}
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
				<button className="btn ghost" disabled={!ok} onClick={download} title={ok ? '' : 'Fix the fields above first'}>
					Download
				</button>
				{onPublish && (
					<button
						className="btn pink"
						disabled={!ok || publishing !== 'idle'}
						onClick={() => void publish()}
						title={ok ? '' : 'Fix the fields above first'}
					>
						{publishing === 'busy' ? 'Signing…' : publishing === 'done' ? 'Published' : 'Sign and publish'}
					</button>
				)}
			</div>
		</Sheet>
	)
}

/* ---------- page ---------- */

export function WorkshopPage({ item: itemId, view, onNavigate, site, community = [], onPublish }: WorkshopPageProps) {
	const [sheet, setSheet] = useState<null | { type: 'add'; item: WorkshopItem } | { type: 'share'; idea?: WorkshopItem }>(null)
	const [saved, toggleSaved] = useSavedApps()
	const items = useMemo(() => mergeWorkshopItems(community), [community])
	const item = findWorkshopItem(itemId, items)

	useEffect(() => {
		window.scrollTo(0, 0)
	}, [itemId, view])

	const home = () => onNavigate({})
	const open = (id: string) => onNavigate({ item: id })
	const add = (target: WorkshopItem) => setSheet({ type: 'add', item: target })
	const addedCount = BUILT_IN_PLUGINS.filter((p) => site.added.has(p.id)).length

	return (
		<div className="ws">
			{view === 'mine' ? (
				<Mine onHome={home} onOpen={open} saved={saved} site={site} community={community} />
			) : item ? (
				<Detail item={item} site={site} onHome={home} onInstall={add} saved={saved.includes(item.id)} onSave={() => toggleSaved(item.id)} />
			) : (
				<Home
					items={items}
					added={site.added}
					onOpen={open}
					onInstall={add}
					onShare={(idea) => setSheet({ type: 'share', idea })}
					onMine={() => onNavigate({ view: 'mine' })}
					mineCount={addedCount + saved.length}
				/>
			)}
			{sheet?.type === 'add' && <AddSheet item={sheet.item} site={site} onClose={() => setSheet(null)} />}
			{sheet?.type === 'share' && <ShareSheet idea={sheet.idea} onPublish={onPublish} onClose={() => setSheet(null)} />}
		</div>
	)
}
