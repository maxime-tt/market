import type { ReactNode } from 'react'

/**
 * Hand-drawn style thumbnails for the block drawer (ADR-0055).
 *
 * Each is a tiny inline SVG sketch of what the block looks like on the page,
 * drawn in the current text colour with the primary colour as the one accent.
 * Inline so nothing is fetched, and theme-aware so they read in light and dark.
 */
const W = 96
const H = 56

const line = (x: number, y: number, w: number, key?: string) => (
	<rect key={key} x={x} y={y} width={w} height={3} rx={1.5} className="fill-current opacity-30" />
)
const box = (x: number, y: number, w: number, h: number, key?: string, accent = false) => (
	<rect key={key} x={x} y={y} width={w} height={h} rx={3} className={accent ? 'fill-primary/70' : 'fill-current opacity-15'} />
)
const pill = (x: number, y: number, w: number, key?: string) => (
	<rect key={key} x={x} y={y} width={w} height={7} rx={3.5} className="fill-primary" />
)

const repeat = (n: number, render: (i: number) => ReactNode) => Array.from({ length: n }, (_, i) => render(i))

const SKETCHES: Record<string, ReactNode> = {
	AuctionBoard: (
		<>
			{line(4, 6, 36)}
			{repeat(3, (i) => pill(4 + i * 20, 14, 18, `s${i}`))}
			{box(4, 24, 88, 28, 'board')}
		</>
	),
	CommunityFeed: (
		<>
			{box(4, 4, 88, 16, 'hero', true)}
			{repeat(6, (i) => box(4 + (i % 3) * 30, 24 + Math.floor(i / 3) * 15, 28, 13, `c${i}`))}
		</>
	),
	PostsFeed: (
		<>
			{line(4, 6, 36)}
			{repeat(3, (i) => box(4, 14 + i * 14, 88, 12, `p${i}`))}
		</>
	),
	ListsBrowser: (
		<>
			{line(4, 6, 24)}
			{repeat(4, (i) => box(4, 14 + i * 10, 88, 8, `l${i}`))}
		</>
	),
	WorkshopCatalogue: (
		<>
			{line(4, 6, 30)}
			{box(4, 12, 88, 6, 'search')}
			{repeat(8, (i) => box(4 + (i % 4) * 22, 22 + Math.floor(i / 4) * 16, 20, 14, `w${i}`))}
		</>
	),
	ProductBrowser: (
		<>
			{repeat(4, (i) => box(4 + i * 22, 4, 20, 10, `t${i}`, i === 0))}
			{line(4, 19, 30)}
			{repeat(8, (i) => box(4 + (i % 4) * 22, 25 + Math.floor(i / 4) * 15, 20, 13, `p${i}`))}
		</>
	),
	FaqList: (
		<>
			{line(4, 6, 40)}
			{repeat(4, (i) => (
				<g key={i}>
					{box(4, 14 + i * 10, 88, 8)}
					{pill(80, 14.5 + i * 10, 8)}
				</g>
			))}
		</>
	),
	ProfileHeader: (
		<>
			{box(4, 4, 88, 22)}
			<circle cx={48} cy={28} r={9} className="fill-primary/70 stroke-background" strokeWidth={2} />
			{line(30, 41, 36)}
			{line(36, 47, 24)}
		</>
	),
	Hero: (
		<>
			{box(4, 4, 88, 48)}
			{line(24, 18, 48)}
			{line(32, 25, 32)}
			{pill(36, 34, 24)}
		</>
	),
	Ticker: (
		<>
			{box(0, 20, 96, 14, undefined, true)}
			{repeat(4, (i) => (
				<rect key={i} x={6 + i * 24} y={25.5} width={16} height={3} rx={1.5} className="fill-background" />
			))}
		</>
	),
	ProductGrid: <>{repeat(6, (i) => box(6 + (i % 3) * 29, 6 + Math.floor(i / 3) * 24, 26, 20, String(i), i === 0))}</>,
	FeaturedProduct: (
		<>
			{box(6, 6, 40, 44, undefined, true)}
			{line(52, 12, 36)}
			{line(52, 19, 28)}
			{line(52, 26, 32)}
			{pill(52, 38, 26)}
		</>
	),
	ProductRow: (
		<>
			{repeat(4, (i) => box(4 + i * 24, 14, 20, 26, String(i), i === 0))}
			{line(4, 45, 40)}
		</>
	),
	ProductSpread: (
		<>
			{box(6, 6, 48, 44, undefined, true)}
			{box(58, 6, 32, 20)}
			{box(58, 30, 32, 20)}
		</>
	),
	CollectionRow: (
		<>
			{repeat(3, (i) => (
				<g key={i}>
					{box(6 + i * 29, 10, 12, 16, `${i}a`, i === 0)}
					{box(19 + i * 29, 10, 12, 16, `${i}b`)}
					{line(6 + i * 29, 32, 22, `${i}c`)}
				</g>
			))}
		</>
	),
	CategorySection: (
		<>
			{line(6, 6, 20)}
			{line(6, 12, 40)}
			{box(6, 20, 40, 30, undefined, true)}
			{repeat(4, (i) => box(50 + (i % 2) * 21, 20 + Math.floor(i / 2) * 16, 18, 13, String(i)))}
		</>
	),
	Text: (
		<>
			{<rect x={10} y={8} width={44} height={5} rx={2.5} className="fill-current opacity-50" />}
			{line(10, 20, 76)}
			{line(10, 27, 70)}
			{line(10, 34, 74)}
			{line(10, 41, 40)}
		</>
	),
	Image: (
		<>
			{box(14, 6, 68, 44)}
			<path d="M20 44 L38 26 L52 38 L62 30 L76 44 Z" className="fill-primary/70" />
			<circle cx={66} cy={16} r={4} className="fill-current opacity-30" />
		</>
	),
	LinkList: (
		<>
			{repeat(3, (i) => (
				<rect
					key={i}
					x={20}
					y={8 + i * 14}
					width={56}
					height={10}
					rx={5}
					className={i === 0 ? 'fill-primary/70' : 'fill-current opacity-15'}
				/>
			))}
		</>
	),
	Search: (
		<>
			<rect x={10} y={20} width={76} height={16} rx={8} className="fill-current opacity-15" />
			<circle cx={22} cy={28} r={4} fill="none" className="stroke-primary" strokeWidth={2} />
			{line(32, 26.5, 30)}
		</>
	),
	Categories: (
		<>
			{repeat(5, (i) => (
				<rect
					key={i}
					x={6 + (i % 3) * 30}
					y={14 + Math.floor(i / 3) * 16}
					width={26}
					height={10}
					rx={5}
					className={i === 1 ? 'fill-primary/70' : 'fill-current opacity-15'}
				/>
			))}
		</>
	),
	AuctionList: (
		<>
			{repeat(3, (i) => (
				<g key={i}>
					{box(6 + i * 29, 6, 26, 26, `${i}a`, i === 0)}
					{line(6 + i * 29, 37, 18, `${i}b`)}
					<rect x={6 + i * 29} y={44} width={26} height={4} rx={2} className="fill-primary/40" />
				</g>
			))}
		</>
	),
	CoverAuction: (
		<>
			{box(4, 4, 56, 48, undefined, true)}
			{line(66, 10, 24)}
			{line(66, 17, 20)}
			<text x={66} y={34} className="fill-current text-[10px] font-semibold opacity-60">
				02:14
			</text>
			{pill(66, 40, 24)}
		</>
	),
	AuctionBento: (
		<>
			{box(4, 4, 44, 48, undefined, true)}
			{repeat(4, (i) => box(52 + (i % 2) * 21, 4 + Math.floor(i / 2) * 25, 19, 23, String(i)))}
		</>
	),
	ClosingPicks: (
		<>
			{repeat(4, (i) => (
				<g key={i}>
					{line(6, 10 + i * 11, 30, `${i}a`)}
					<rect x={38} y={9 + i * 11} width={6} height={5} rx={2} className="fill-primary/70" />
				</g>
			))}
			{repeat(4, (i) => box(54 + (i % 2) * 19, 6 + Math.floor(i / 2) * 23, 16, 20, `p${i}`))}
		</>
	),
	Divider: (
		<>
			{line(10, 14, 60)}
			<rect x={6} y={27} width={84} height={2} rx={1} className="fill-primary" />
			{line(10, 38, 50)}
		</>
	),
	Spacer: (
		<>
			{line(10, 8, 60)}
			<path
				d="M48 18 v20 M43 22 l5 -5 l5 5 M43 34 l5 5 l5 -5"
				fill="none"
				className="stroke-primary"
				strokeWidth={2}
				strokeLinecap="round"
			/>
			{line(10, 46, 50)}
		</>
	),
}

/** A sketch of the block, or a neutral card for a type this file has no sketch for. */
export function BlockThumbnail({ type, className }: { type: string; className?: string }) {
	return (
		<svg viewBox={`0 0 ${W} ${H}`} className={className} aria-hidden="true" data-testid={`storefront-block-thumb-${type}`}>
			{SKETCHES[type] ?? box(8, 8, 80, 40)}
		</svg>
	)
}
