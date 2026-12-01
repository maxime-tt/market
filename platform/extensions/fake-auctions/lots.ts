/**
 * The 21 fake Bitcoin merch lots the Fake Auctions plugin sells (ADR-0078).
 *
 * These are the same lots the Reckless test runs used by hand: titles,
 * descriptions, categories and opening prices, with their photos bundled in
 * `images/<slug>.jpg` and served by this site at `/plugins/fake-auctions/<slug>.jpg`,
 * so a lot never loads its photo from another host. Every description says the
 * lot is fake sats only.
 */

export interface FakeLotItem {
	/** Also the photo's file name, `images/<slug>.jpg`. */
	slug: string
	title: string
	category: string
	/** Opening price in fake sats; each run varies it a little. */
	startPrice: number
	description: string
}

export const FAKE_LOT_ITEMS: readonly FakeLotItem[] = [
	{
		slug: 'laser-gnome',
		title: 'Laser-Eyed Garden Gnome',
		category: 'Garden',
		startPrice: 488,
		description:
			'Hand-painted resin gnome with glowing red laser eyes. Scares off pigeons and no-coiners. Solar powered, stares at your neighbour 24/7. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'genesis-candle',
		title: 'Genesis Block Scented Candle',
		category: 'Home',
		startPrice: 68,
		description:
			'Notes of burnt GPU, 3 January 2009 newsprint and cold basement. Burns for exactly 10 minutes, then adjusts. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'orange-pill-pillow',
		title: 'Orange Pill Body Pillow (6 ft)',
		category: 'Home',
		startPrice: 2045,
		description:
			'A six-foot capsule-shaped body pillow, half orange, half white. Swallow it whole at your own risk. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'block-toaster',
		title: 'Proof-of-Toast Toaster',
		category: 'Kitchen',
		startPrice: 1301,
		description:
			'Brands a ₿ onto every slice. Takes roughly ten minutes per slice to find the right nonce. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'hamster-rig',
		title: 'HODL Hamster Mining Wheel',
		category: 'Pets',
		startPrice: 1636,
		description:
			'Artisanal proof-of-work. One hamster, one wheel, 0.000000001 TH/s. Hamster not included, sunflower seeds are. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'cold-storage-fridge',
		title: 'Literal Cold Storage Mini Fridge',
		category: 'Hardware',
		startPrice: 1152,
		description:
			'A mini fridge with a padlock and a laminated seed-phrase card frozen into an ice block. Very cold. Very storage. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'seed-bingo',
		title: 'Seed Phrase Bingo (Never Play)',
		category: 'Games',
		startPrice: 1180,
		description:
			'24-word bingo cards for the whole family. Shouting your words out loud is strongly discouraged. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'satoshi-sock',
		title: "Satoshi's Lost Sock",
		category: 'Collectibles',
		startPrice: 850,
		description:
			'A single grey sock found behind a radiator in 2011. Provenance unknown. The other one was never found. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'mempool-lamp',
		title: 'Mempool Lava Lamp',
		category: 'Home',
		startPrice: 1425,
		description:
			'Orange blobs rise when fees spike and sink when the mempool clears. Mesmerising and mildly stressful. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'halving-pizza-cutter',
		title: 'Halving Pizza Cutter',
		category: 'Kitchen',
		startPrice: 965,
		description:
			'Only cuts in half. Every four years it cuts the remaining slice in half again. Ideal for 22 May. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: '10k-pizza-replica',
		title: '10,000 BTC Pizza Replica (Resin)',
		category: 'Collectibles',
		startPrice: 379,
		description:
			'A lifelike resin replica of the most expensive takeaway ever. Do not eat. Do not regret. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'nonce-rod',
		title: 'Nonce Divining Rod',
		category: 'Tools',
		startPrice: 2075,
		description:
			'Hazel dowsing rod for locating golden nonces in the wild. Success rate statistically indistinguishable from chance. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'whitepaper-origami',
		title: 'Whitepaper Origami Kit',
		category: 'Crafts',
		startPrice: 1594,
		description:
			'Nine pages, nine cranes. Fold the whole whitepaper into a peaceful little flock. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'cashu-nut-bank',
		title: 'Cashu Nut Piggy Bank',
		category: 'Home',
		startPrice: 808,
		description:
			'A ceramic piggy bank shaped like a giant cashew. Holds ecash tokens printed on tiny paper slips. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'node-teapot',
		title: 'Full Node Teapot',
		category: 'Hardware',
		startPrice: 613,
		description:
			'A Raspberry Pi full node living inside a bone china teapot. Steams gently while syncing. Very British. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'difficulty-cube',
		title: 'Difficulty Adjustment Cube',
		category: 'Games',
		startPrice: 1668,
		description:
			"A Rubik's-style cube where every face is orange. Adjusts itself every 2016 twists. Fake sats only: this is a Reckless test lot.",
	},
	{
		slug: 'faceless-bobblehead',
		title: 'Anonymous Founder Bobblehead',
		category: 'Collectibles',
		startPrice: 1252,
		description:
			'Bobblehead in a hoodie with no face at all. Nods along to everything you say. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'fiat-toilet-roll',
		title: 'Fiat Toilet Roll (12 pack)',
		category: 'Home',
		startPrice: 1582,
		description: 'Printed with endless zeroes. Softer every year, worth less every year. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'lightning-jumper',
		title: 'Tangled Channels Christmas Jumper',
		category: 'Clothing',
		startPrice: 1159,
		description:
			'Knitted Lightning Network jumper with hopelessly tangled payment channels. Force-closes if you sneeze. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'ledger-biscuits',
		title: 'Block Height Biscuits (Tin of 21)',
		category: 'Food',
		startPrice: 1466,
		description:
			'Twenty-one shortbread biscuits, each stamped with a block height. Immutable once baked. Fake sats only: this is a Reckless test lot.',
	},
	{
		slug: 'blocksize-helmet',
		title: 'Blocksize War Commemorative Helmet',
		category: 'Collectibles',
		startPrice: 1427,
		description: 'A dented medieval helmet from the 2017 campaign. Small block, big feelings. Fake sats only: this is a Reckless test lot.',
	},
]
