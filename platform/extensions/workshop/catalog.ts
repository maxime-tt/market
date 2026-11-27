/**
 * The Workshop catalogue (ADR-0060).
 *
 * Plugins add features to a Plebeian site; apps are complete programs of their
 * own. Until listings are published on Nostr, this hand-kept list is the
 * catalogue, and it stays honest: only Clanker Audit is a real plugin, other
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
	adminPath?: '/admin/security'
	runtimes?: string[]
	permissions?: WorkshopPermission[]
	essential?: boolean
	price: 'free' | 'sats'
}

export const WORKSHOP_ITEMS: readonly WorkshopItem[] = [
	{
		id: 'plebeian.clanker-audit',
		kind: 'plugin',
		status: 'available',
		name: 'Clanker Audit',
		by: '@chiefmonkeyart',
		category: 'Security',
		tagline: 'Weekly security check-up. Every problem comes with the fix, or a prompt for your clanker.',
		description: [
			'Runs a weekly security check-up on your Plebeian site and the server it lives on: open ports, firewall, SSH, accounts, updates, app dependencies, file integrity, secrets in plain text, key permissions, your Nostr identity, TLS, web exposure, backups, outbound traffic and disk space.',
			'Each finding comes with the answer: what it means in plain words, the exact fix to copy, and a ready-made prompt to hand to your clanker. Nothing on your server changes unless you approve it.',
		],
		colour: 'linear-gradient(135deg,#ff3fa4,#b69cff)',
		version: '1.1.0',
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

/** Plugins compiled into this build. */
export const INSTALLED_PLUGINS = WORKSHOP_ITEMS.filter((item) => item.kind === 'plugin' && item.adminPath)

export function findWorkshopItem(id: string | undefined): WorkshopItem | undefined {
	return id ? WORKSHOP_ITEMS.find((item) => item.id === id) : undefined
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
