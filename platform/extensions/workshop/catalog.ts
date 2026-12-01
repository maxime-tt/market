/**
 * The Workshop catalogue (ADR-0060).
 *
 * Plugins add features to a Plebeian site; apps are complete programs of their
 * own. Until listings are published on Nostr, this hand-kept list is the
 * catalogue, and it stays honest: only Security Audit, Tip Jar and Fake Auctions are real plugins, other
 * plugins are ideas the community is asked to build, and no install counts,
 * reviews or reproductions are shown that have not happened.
 */

export type WorkshopKind = 'plugin' | 'app'

/** Where a listing stands. `wanted` is an idea nobody has built yet. */
export type WorkshopStatus = 'available' | 'wanted'

export interface WorkshopPermission {
	label: string
	detail: string
	scope: string
	risk: 'low' | 'medium'
}

export interface WorkshopItem {
	id: string
	kind: WorkshopKind
	status: WorkshopStatus
	name: string
	/** @handle of the maker, when there is one. */
	by?: string
	category: string
	tagline: string
	description?: string[]
	colour: string
	version?: string
	/** Public code link, when the code is public. */
	code?: string
	/** For plugins built into this site: the admin page that runs it. */
	adminPath?: '/admin/security' | '/admin/tip-jar' | '/admin/fake-auctions'
	runtimes?: string[]
	permissions?: WorkshopPermission[]
	essential?: boolean
	price: 'free' | 'sats'
	/** Where the listing came from: shipped with Plebeian, or a signed community listing on Nostr. */
	source?: 'built-in' | 'community'
	/** Hex pubkey that signed a community listing. */
	pubkey?: string
	/** When a community listing was signed (unix seconds). */
	listedAt?: number
	capabilities?: string[]
	priceSats?: number
}

export const WORKSHOP_ITEMS: readonly WorkshopItem[] = [
	{
		id: 'plebeian.security-audit',
		kind: 'plugin',
		status: 'available',
		name: 'Security Audit',
		by: '@chiefmonkeyart',
		category: 'Security',
		tagline: 'Weekly security check-up. Every problem comes with the fix, or a prompt for your clanker.',
		description: [
			'Runs a daily, weekly or monthly security check-up on your Plebeian site and the server it lives on: open ports, firewall, SSH, accounts, hidden footholds, updates, app dependencies, file integrity, secrets in plain text, key permissions, your Nostr identity, TLS, web exposure, backups, outbound traffic and disk space.',
			'Each finding comes with the answer: what it means in plain words, the exact fix to copy, and a ready-made prompt to hand to your clanker. Nothing on your server changes unless you approve it.',
		],
		colour: 'linear-gradient(135deg,#ff3fa4,#b69cff)',
		version: '1.5.0',
		adminPath: '/admin/security',
		runtimes: ['Server', 'Dashboard'],
		permissions: [
			{
				label: "Read your server's settings",
				detail: 'Ports, firewall, SSH, accounts, updates. Read-only.',
				scope: 'Server',
				risk: 'medium',
			},
			{
				label: 'Scan app folders for secrets',
				detail: 'Only the folders you choose. Secrets are never copied or sent anywhere.',
				scope: 'Files',
				risk: 'medium',
			},
			{
				label: 'Read your public Nostr events',
				detail: "Profile and relay lists, to spot changes you didn't make.",
				scope: 'Relays',
				risk: 'low',
			},
			{ label: 'Add a Security page to the admin area', detail: 'Visible to the owner and admins only.', scope: 'Dashboard', risk: 'low' },
			{ label: 'Change anything on its own', detail: 'Never. Every fix waits for you.', scope: 'Not allowed', risk: 'low' },
		],
		essential: true,
		price: 'free',
	},
	{
		id: 'plebeian.tip-jar',
		kind: 'plugin',
		status: 'available',
		name: 'Tip Jar',
		by: '@chiefmonkeyart',
		category: 'Payments',
		tagline: 'A public /tip page. Tippers see what their sats built, and their name goes into the code.',
		description: [
			'Adds a public tip page to your site. Anyone can tip by Lightning zap or onchain Bitcoin, to a dedicated tip wallet kept apart from your shop and auction wallets.',
			'You log what each batch of sats paid for: the fix or feature, and its pull request. Tips are spent oldest first, so every tipper can see exactly which work their sats fuelled, and their @handle goes into the commit and FUELLED_BY.md.',
		],
		colour: 'linear-gradient(135deg,#ff3eb5,#c6ff3d)',
		version: '0.1.0',
		adminPath: '/admin/tip-jar',
		runtimes: ['Server', 'Dashboard', 'Public page'],
		permissions: [
			{
				label: 'Add a public /tip page',
				detail: 'Anyone can see the tips, the spends and the supporter list.',
				scope: 'Website',
				risk: 'low',
			},
			{
				label: 'Read zap receipts for the tip wallet',
				detail: "Public Nostr events; the page checks each one's signature and amount.",
				scope: 'Relays',
				risk: 'low',
			},
			{
				label: 'Hand out onchain addresses',
				detail: 'Only from a public key (zpub) your operator sets on the server. It can receive, never spend.',
				scope: 'Server',
				risk: 'low',
			},
			{ label: 'Move any sats', detail: 'Never. Spending stays in your own wallet.', scope: 'Not allowed', risk: 'low' },
		],
		price: 'free',
	},
	{
		id: 'plebeian.fake-auctions',
		kind: 'plugin',
		status: 'available',
		name: 'Fake Auctions',
		by: '@chiefmonkeyart',
		category: 'Auctions',
		tagline: 'Fake-sats auctions of silly Bitcoin merch, so people can try bidding. For test sites.',
		description: [
			'Runs fake-sats auctions of 21 silly Bitcoin merch lots, photos included. You pick how many, which durations to mix (5 minutes to 48 hours) and over what time span the starts are spread.',
			"The server publishes each lot when it is due, so nobody has to keep a tab open. Lots go to this site's own relay only, signed by a throwaway seller key. Stop cancels the lots that have not started.",
		],
		colour: 'linear-gradient(135deg,#ff3fa4,#ffc54d)',
		version: '0.1.0',
		adminPath: '/admin/fake-auctions',
		runtimes: ['Server', 'Dashboard'],
		permissions: [
			{
				label: 'Publish auction lots',
				detail: "Fake-sats lots, to this site's own relay only, from a throwaway seller key.",
				scope: 'Relays',
				risk: 'low',
			},
			{
				label: 'Add a Fake Auctions page to the admin area',
				detail: 'Visible to the owner and admins only.',
				scope: 'Dashboard',
				risk: 'low',
			},
			{ label: 'Touch real sats', detail: 'Never. Bids use the test mint only.', scope: 'Not allowed', risk: 'low' },
		],
		price: 'free',
	},
	...(
		[
			['btc-map-pins', 'BTC Map pins', 'Discovery', 'Put your shop on BTC Map so local buyers can find you.', '#d6ff3d'],
			['etsy-import', 'Etsy import', 'Catalogue', 'Bring your Etsy listings across in one go, with a review step.', '#ffc54d'],
			['cashu-mints', 'Cashu mint picker', 'Payments', 'Choose and rank the Cashu mints your shop accepts ecash from.', '#5be7f2'],
			['order-alerts', 'Order alerts', 'Notifications', 'A ping on Nostr or email for every new order or winning bid.', '#ff7cc2'],
			['auction-validator', 'Auction validator', 'Auctions', 'Run a validator for funded bids on your own server.', '#b69cff'],
			['font-library', 'Font library', 'Design', 'Gift-licensed fonts from Blossom, right in the page editor.', '#f4f1ea'],
			['bot-shield', 'Bot shield', 'Security', 'Proof-of-work checks to keep spam listings out.', '#45e39b'],
		] as const
	).map(
		([id, name, category, tagline, colour]): WorkshopItem => ({
			id: `wanted.${id}`,
			kind: 'plugin',
			status: 'wanted',
			name,
			category,
			tagline,
			colour,
			price: 'free',
		}),
	),
	{
		id: 'torii.continuum',
		kind: 'app',
		status: 'available',
		name: 'Torii Continuum',
		by: '@chiefmonkeyart',
		category: 'Self-host',
		tagline: 'Your private operator shell: projects, AI chat and team rooms.',
		colour: '#b69cff',
		code: 'https://github.com/ChiefmonkeyArt/torii-continuum',
		price: 'free',
	},
	{
		id: 'plebeian.scheduler',
		kind: 'app',
		status: 'available',
		name: 'Plebeian Scheduler',
		by: '@PlebeianApp',
		category: 'Web app',
		tagline: 'Import your listings, craft promotional notes and schedule them on Nostr.',
		colour: '#ffc54d',
		code: 'https://github.com/PlebeianApp/plebeian-scheduler-v2',
		price: 'free',
	},
	{
		id: 'plebeian.auctions-arena',
		kind: 'app',
		status: 'available',
		name: 'Auctions Arena',
		by: '@chiefmonkeyart',
		category: 'Web app',
		tagline: 'A fake-sats auction playground to try bidding safely.',
		colour: '#ff3fa4',
		code: 'https://github.com/ChiefmonkeyArt/plebeian-arena-auctions',
		price: 'free',
	},
	{
		id: 'torii.quest',
		kind: 'app',
		status: 'available',
		name: 'Torii Quest',
		by: '@chiefmonkeyart',
		category: 'Game',
		tagline: 'A multiplayer 3D world with Nostr identities.',
		colour: '#5be7f2',
		code: 'https://github.com/ChiefmonkeyArt/torii-quest',
		price: 'free',
	},
	{
		id: 'plebeian.signer',
		kind: 'app',
		status: 'available',
		name: 'Plebeian Signer',
		by: '@PlebeianApp',
		category: 'Browser',
		tagline: 'A Nostr signer extension for your browser.',
		colour: '#d6ff3d',
		code: 'https://github.com/PlebeianApp/plebeian-signer',
		price: 'free',
	},
]

/**
 * Plugins whose code ships with Plebeian, so a site can add them with one
 * click: Add switches them on in the site's settings (ADR-0060).
 */
export const BUILT_IN_PLUGINS = WORKSHOP_ITEMS.filter((item) => item.kind === 'plugin' && item.adminPath)

/** True when Add can switch this plugin on directly (its code ships here). */
export function isAddable(item: WorkshopItem): boolean {
	return item.kind === 'plugin' && item.source !== 'community' && !!item.adminPath
}

export function findWorkshopItem(id: string | undefined, extra: readonly WorkshopItem[] = []): WorkshopItem | undefined {
	return id ? (WORKSHOP_ITEMS.find((item) => item.id === id) ?? extra.find((item) => item.id === id)) : undefined
}

/** Built-in items first, then community listings whose id is not already taken. */
export function mergeWorkshopItems(community: readonly WorkshopItem[]): WorkshopItem[] {
	const taken = new Set(WORKSHOP_ITEMS.filter((item) => item.status === 'available').map((item) => item.id))
	return [...WORKSHOP_ITEMS, ...community.filter((item) => !taken.has(item.id))]
}

export function searchWorkshop(items: readonly WorkshopItem[], query: string): WorkshopItem[] {
	const q = query.trim().toLowerCase()
	if (!q) return [...items]
	return items.filter((item) => [item.name, item.category, item.tagline, item.by ?? ''].some((text) => text.toLowerCase().includes(q)))
}

/* ---------- plebeian.plugin.json: what a maker submits ---------- */

export const MANIFEST_FILE = 'plebeian.plugin.json'
export const MANIFEST_SCHEMA = 'plebeian.workshop/1'

/** Capabilities a plugin may ask for. Each is shown to the owner before install. */
export const PLUGIN_CAPABILITIES = [
	{ id: 'dashboard:page', label: 'Add a page to the admin area' },
	{ id: 'storefront:block', label: 'Add a block to the page editor' },
	{ id: 'relays:read', label: 'Read public Nostr events' },
	{ id: 'server:read', label: "Read the server's settings" },
	{ id: 'files:read', label: 'Read chosen folders' },
	{ id: 'network:outbound', label: 'Talk to other servers' },
] as const

export interface WorkshopManifestInput {
	kind: WorkshopKind
	name: string
	id: string
	version: string
	description: string
	code: string
	capabilities: string[]
	price: 'free' | 'sats'
	priceSats?: number
}

export interface WorkshopManifest {
	$schema: typeof MANIFEST_SCHEMA
	kind: WorkshopKind
	id: string
	name: string
	version: string
	description: string
	code: string
	capabilities?: string[]
	price: { model: 'free' } | { model: 'sats'; amount: number }
}

const ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const CODE = /^(https:\/\/\S+|nostr:\/\/\S+|naddr1\S+)$/

export function slugifyId(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
}

/** Problems with the input, keyed by field. Empty when the manifest can be built. */
export function validateManifestInput(input: WorkshopManifestInput): Record<string, string> {
	const errors: Record<string, string> = {}
	if (!input.name.trim()) errors.name = 'Give it a name.'
	if (!ID.test(input.id)) errors.id = 'Lowercase letters, numbers, dots and dashes.'
	if (!SEMVER.test(input.version)) errors.version = 'Use a version like 1.0.0.'
	if (input.description.trim().length < 10) errors.description = 'A sentence on what it does.'
	if (!CODE.test(input.code.trim())) errors.code = 'A public https, nostr:// or naddr link to the code.'
	const known = new Set<string>(PLUGIN_CAPABILITIES.map((c) => c.id))
	if (input.kind === 'plugin' && input.capabilities.some((c) => !known.has(c))) errors.capabilities = 'Unknown permission.'
	if (input.price === 'sats' && !(Number.isInteger(input.priceSats) && (input.priceSats ?? 0) > 0)) {
		errors.price = 'A whole number of sats.'
	}
	return errors
}

export function buildManifest(input: WorkshopManifestInput): WorkshopManifest {
	return {
		$schema: MANIFEST_SCHEMA,
		kind: input.kind,
		id: input.id,
		name: input.name.trim(),
		version: input.version,
		description: input.description.trim(),
		code: input.code.trim(),
		...(input.kind === 'plugin' ? { capabilities: [...new Set(input.capabilities)].sort() } : {}),
		price: input.price === 'sats' ? { model: 'sats', amount: input.priceSats ?? 0 } : { model: 'free' },
	}
}

/* ---------- signed community listings on Nostr ---------- */

/**
 * A maker lists a plugin or app by signing its manifest as a NIP-78
 * addressable event: kind 30078, `d` = `plebeian.workshop/<id>`, tagged
 * `t` = `plebeian-workshop`. Re-publishing the same id replaces the listing.
 * The Workshop reads these from relays and shows them as community listings.
 * They are not one-click installs: the code is the maker's, so the page links
 * to it and says so.
 */
export const WORKSHOP_LISTING_KIND = 30078
export const WORKSHOP_LISTING_TAG = 'plebeian-workshop'
export const WORKSHOP_LISTING_D_PREFIX = 'plebeian.workshop/'

export interface ListingEventTemplate {
	kind: number
	created_at: number
	tags: string[][]
	content: string
}

export interface ListingEventLike {
	kind?: number
	pubkey: string
	created_at?: number
	tags: string[][]
	content: string
}

export function buildListingEvent(manifest: WorkshopManifest, now = Math.floor(Date.now() / 1000)): ListingEventTemplate {
	return {
		kind: WORKSHOP_LISTING_KIND,
		created_at: now,
		tags: [
			['d', `${WORKSHOP_LISTING_D_PREFIX}${manifest.id}`],
			['t', WORKSHOP_LISTING_TAG],
			['k', manifest.kind],
			['name', manifest.name],
			['version', manifest.version],
			['alt', `Plebeian Workshop listing: ${manifest.name} (${manifest.kind})`],
		],
		content: JSON.stringify(manifest),
	}
}

const COLOURS = [
	'linear-gradient(135deg,#b69cff,#4fd1ff)',
	'linear-gradient(135deg,#ffb020,#ff3fa4)',
	'linear-gradient(135deg,#4fd1ff,#a6ff4f)',
	'linear-gradient(135deg,#a6ff4f,#b69cff)',
]

function colourFor(text: string): string {
	let h = 0
	for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0
	return COLOURS[h % COLOURS.length]
}

/** A community listing as a Workshop item, or null if the event isn't a valid listing. */
export function parseListingEvent(event: ListingEventLike): WorkshopItem | null {
	if (event.kind !== WORKSHOP_LISTING_KIND || !/^[0-9a-f]{64}$/.test(event.pubkey)) return null
	if (!event.tags.some((t) => t[0] === 't' && t[1] === WORKSHOP_LISTING_TAG)) return null
	const d = event.tags.find((t) => t[0] === 'd')?.[1] ?? ''
	let raw: unknown
	try {
		raw = JSON.parse(event.content)
	} catch {
		return null
	}
	if (!raw || typeof raw !== 'object') return null
	const m = raw as Partial<WorkshopManifest>
	if (m.$schema !== MANIFEST_SCHEMA || (m.kind !== 'plugin' && m.kind !== 'app')) return null
	const price = m.price && typeof m.price === 'object' && 'model' in m.price ? m.price : null
	const input: WorkshopManifestInput = {
		kind: m.kind,
		name: String(m.name ?? '').slice(0, 80),
		id: String(m.id ?? ''),
		version: String(m.version ?? ''),
		description: String(m.description ?? '').slice(0, 600),
		code: String(m.code ?? ''),
		capabilities: Array.isArray(m.capabilities) ? m.capabilities.map(String) : [],
		price: price?.model === 'sats' ? 'sats' : 'free',
		priceSats: price?.model === 'sats' ? Number(price.amount) : undefined,
	}
	if (Object.keys(validateManifestInput(input)).length > 0) return null
	if (d !== `${WORKSHOP_LISTING_D_PREFIX}${input.id}`) return null
	const caps = new Map<string, string>(PLUGIN_CAPABILITIES.map((c) => [c.id, c.label]))
	return {
		id: input.id,
		kind: input.kind,
		status: 'available',
		name: input.name.trim(),
		category: 'Community',
		tagline: input.description.trim(),
		colour: colourFor(input.id),
		version: input.version,
		code: input.code.trim(),
		price: input.price,
		priceSats: input.priceSats,
		capabilities: input.kind === 'plugin' ? input.capabilities : undefined,
		permissions:
			input.kind === 'plugin' && input.capabilities.length > 0
				? input.capabilities.map((c) => ({
						label: caps.get(c) ?? c,
						detail: c,
						scope: 'Asked for',
						risk: (c.startsWith('server') || c.startsWith('files') ? 'medium' : 'low') as WorkshopPermission['risk'],
					}))
				: undefined,
		source: 'community',
		pubkey: event.pubkey,
		listedAt: event.created_at,
	}
}

/** Newest listing per maker and id, parsed; invalid events are dropped. */
export function parseListingEvents(events: readonly ListingEventLike[]): WorkshopItem[] {
	const latest = new Map<string, ListingEventLike>()
	for (const event of events) {
		const d = event.tags.find((t) => t[0] === 'd')?.[1] ?? ''
		const key = `${event.pubkey}:${d}`
		const prev = latest.get(key)
		if (!prev || (event.created_at ?? 0) > (prev.created_at ?? 0)) latest.set(key, event)
	}
	const items = [...latest.values()].map(parseListingEvent).filter((item): item is WorkshopItem => item !== null)
	// One listing per id: the first signer to claim it wins, so a copycat cannot replace it.
	const byId = new Map<string, WorkshopItem>()
	for (const item of items.sort((a, b) => (a.listedAt ?? 0) - (b.listedAt ?? 0))) if (!byId.has(item.id)) byId.set(item.id, item)
	return [...byId.values()].sort((a, b) => (b.listedAt ?? 0) - (a.listedAt ?? 0))
}
