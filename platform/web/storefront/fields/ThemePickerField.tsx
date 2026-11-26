import type { StorefrontThemeId } from '@sdk/commerce/storefront/storefrontPage'
import {
	isStorefrontColourwayOffered,
	STOREFRONT_THEME_LIST,
	STOREFRONT_TUNE_AXES,
	getStorefrontPalette,
	getStorefrontTheme,
	normalizeStorefrontTune,
	storefrontPaletteSwatchColors,
	storefrontThemeSwatchColors,
	storefrontTuneWord,
	type StorefrontThemeTune,
	type StorefrontTuneAxis,
} from '@sdk/config/storefront/storefrontThemes'
import { cn } from '@ui/utils/cn'
import { Check, Dices, RotateCcw, Wand2 } from 'lucide-react'
import { useState, type CSSProperties } from 'react'

/**
 * The theme picker.
 *
 * Modelled on the Plebeian Theme Studio (plebeian-theme-studio.pplx.app), which
 * walks the author through three steps and then exports one small `plebeian.site-theme` object. This file
 * reproduces that flow: the same three steps, the same six tune axes, and the
 * same value-band words ("Sharp … Pebble"), so the two surfaces read as one
 * feature rather than two.
 *
 * Everything here is presentational. It reads the registry, reports the
 * author's choice, and never invents a value — every number it can produce is
 * clamped by `normalizeStorefrontTune`.
 *
 * Here the steps are: 1 choose a layout (the page template), 2 choose colours
 * (one list of every look and colourway), 3 make it yours (the tune axes).
 */

/** One choice in the colour list: a layout's type and feel, in one of its colourways. */
export interface StorefrontColourOption {
	themeId: StorefrontThemeId
	paletteKey: string
	label: string
	swatch: string[]
	/** The look (type and feel) this colourway belongs to, for tooltips and the selection summary. */
	look: string
	dark: boolean
}

/** A heading and its colourways. Single-colourway looks share one "Classic" group. */
export interface StorefrontColourGroup {
	label: string
	options: StorefrontColourOption[]
}

/**
 * Every look and colourway as one list, so the author picks colours in one
 * place. A layout with a single colourway is named by the layout; a layout with
 * several gets a heading and names each colourway under it.
 */
export function storefrontColourGroups(current?: { themeId: string; paletteKey: string }): StorefrontColourGroup[] {
	const classic: StorefrontColourOption[] = []
	const groups: StorefrontColourGroup[] = []
	for (const theme of STOREFRONT_THEME_LIST) {
		// Near-duplicates are left out (ADR-0040), except the page's own current
		// colourway, so an older page never shows nothing selected.
		const palettes = theme.palettes.filter(
			(palette) =>
				isStorefrontColourwayOffered(theme.id, palette.key) || (current?.themeId === theme.id && current.paletteKey === palette.key),
		)
		if (palettes.length === 0) continue
		const single = theme.palettes.length === 1
		const options = palettes.map((palette) => ({
			themeId: theme.id,
			paletteKey: palette.key,
			label: single ? theme.label : palette.label,
			swatch: single ? storefrontThemeSwatchColors(theme) : storefrontPaletteSwatchColors(palette),
			look: theme.label,
			dark: palette.dark,
		}))
		if (single) classic.push(options[0])
		else groups.push({ label: theme.label, options })
	}
	return [{ label: 'Classic', options: classic }, ...groups]
}

type ColourFilter = 'all' | 'light' | 'dark'

/** What Surprise me picked: a colourway and a tune for its look (ADR-0056). */
export interface StorefrontSurprisePick {
	themeId: StorefrontThemeId
	paletteKey: string
	tune: StorefrontThemeTune
	label: string
}

/**
 * Surprise me for colours (ADR-0056): a different offered colourway, chosen at
 * random, with its look's tune nudged by `surpriseTune`. Only offered
 * colourways (ADR-0040) are candidates, so the result is always a look
 * somebody designed. `random` is injectable so a test can pin the outcome.
 */
export function surpriseColourway(
	current: { themeId: string; paletteKey: string },
	random: () => number = Math.random,
): StorefrontSurprisePick {
	const offered = storefrontColourGroups()
		.flatMap((group) => group.options)
		.filter((option) => !(option.themeId === current.themeId && option.paletteKey === current.paletteKey))
	const option = offered[Math.min(offered.length - 1, Math.floor(random() * offered.length))]
	return {
		themeId: option.themeId,
		paletteKey: option.paletteKey,
		tune: surpriseTune(getStorefrontTheme(option.themeId).tune, random),
		label: option.label,
	}
}

/**
 * Step 2 — "Choose colours". Every offered colourway as one grid of small
 * painted tiles, so all 21 fit above the fold without group headings. Each
 * tile is the colourway's page background with its text colour ("Aa") and
 * accent dot; the name sits underneath. A Light / Dark filter narrows the
 * grid, and the line below names the choice and the look it belongs to.
 * `columns` is kept for callers; the grid is three across at every width
 * because the tiles are small.
 */
export function ThemeColourList({
	themeId,
	paletteKey,
	onChange,
	readOnly,
	columns = 1,
	onSurprise,
}: {
	themeId: StorefrontThemeId
	/** Empty means the layout's first colourway. */
	paletteKey: string
	onChange: (next: { themeId: StorefrontThemeId; paletteKey: string }) => void
	readOnly?: boolean
	columns?: 1 | 2
	/** Shows a Surprise me button; receives a different colourway and a nudged tune (ADR-0056). */
	onSurprise?: (pick: StorefrontSurprisePick) => void
}) {
	const [rolling, setRolling] = useState(0)
	const current = getStorefrontPalette(getStorefrontTheme(themeId), paletteKey).key
	const [filter, setFilter] = useState<ColourFilter>('all')
	const all = storefrontColourGroups({ themeId, paletteKey: current }).flatMap((group) => group.options)
	const shown = all.filter((option) => filter === 'all' || (filter === 'dark') === option.dark)
	const selected = all.find((option) => option.themeId === themeId && option.paletteKey === current)
	const counts = { all: all.length, light: all.filter((o) => !o.dark).length, dark: all.filter((o) => o.dark).length }

	return (
		<div className="flex flex-col gap-2" data-testid="storefront-colour-list">
			{onSurprise && (
				<div className="flex flex-col gap-1">
					<button
						type="button"
						disabled={readOnly}
						onClick={() => {
							setRolling((n) => n + 1)
							onSurprise(surpriseColourway({ themeId, paletteKey: current }))
						}}
						data-testid="storefront-colour-surprise"
						className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-gradient-to-r from-pink-500 via-orange-400 to-lime-400 px-3 py-2.5 text-sm font-semibold text-neutral-950 shadow-sm transition-transform hover:scale-[1.01] active:scale-[0.99] disabled:opacity-60"
					>
						<Dices key={rolling} className={cn('size-4', rolling > 0 && 'motion-safe:animate-[spin_0.5s_ease-out_1]')} aria-hidden="true" />
						Surprise me
					</button>
					<p className="text-[11px] text-muted-foreground">Shuffles colours and feel, using only looks that work together.</p>
				</div>
			)}
			<div className="flex gap-1" role="group" aria-label="Show colours">
				{(['all', 'light', 'dark'] as const).map((value) => (
					<button
						key={value}
						type="button"
						aria-pressed={filter === value}
						onClick={() => setFilter(value)}
						data-testid={`storefront-colour-filter-${value}`}
						className={cn(
							'rounded-full border px-2.5 py-0.5 text-xs capitalize transition-colors',
							filter === value
								? 'border-primary bg-primary text-primary-foreground'
								: 'border-border text-muted-foreground hover:border-primary/50',
						)}
					>
						{value} <span className="opacity-70">{counts[value]}</span>
					</button>
				))}
			</div>

			<div className={cn('grid grid-cols-3 gap-1.5', columns === 2 && 'gap-2')}>
				{shown.map((option) => {
					const isSelected = option.themeId === themeId && option.paletteKey === current
					const [background, text, accent] = option.swatch
					return (
						<button
							key={`${option.themeId}-${option.paletteKey}`}
							type="button"
							disabled={readOnly}
							aria-pressed={isSelected}
							aria-label={`${option.label}, ${option.look} look`}
							title={`${option.label} · ${option.look}`}
							onClick={() => onChange({ themeId: option.themeId, paletteKey: option.paletteKey })}
							data-testid={`storefront-colour-${option.themeId}-${option.paletteKey}`}
							className={cn(
								'group flex min-w-0 flex-col gap-1 rounded-md border p-1 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
								isSelected ? 'border-primary ring-2 ring-primary/30' : 'border-border hover:border-primary/50',
							)}
						>
							{/* Painted from the colourway's own swatch: a caller-supplied
							    colour, so the theme cannot own these values. */}
							<span
								className="relative flex h-8 items-center justify-between rounded-sm border border-black/10 px-1.5"
								style={{ background }}
								aria-hidden
							>
								<span className="font-heading text-sm font-semibold leading-none" style={{ color: text }}>
									Aa
								</span>
								<span className="size-3 rounded-full border border-black/10" style={{ background: accent ?? text }} />
								{isSelected && (
									<span className="absolute -right-1 -top-1 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
										<Check className="size-3" />
									</span>
								)}
							</span>
							<span className="line-clamp-2 break-words text-[11px] leading-tight text-foreground">{option.label}</span>
						</button>
					)
				})}
			</div>

			{selected && (
				<p className="text-xs text-muted-foreground" data-testid="storefront-colour-selected">
					<span className="font-medium text-foreground">{selected.label}</span> · {selected.look} look
				</p>
			)}
		</div>
	)
}

/**
 * A small square showing what one tune axis does at its current value
 * (ADR-0056): corners round, shadow lifts, glass fades, spacing shrinks the
 * gap, texture adds grain, hand-made tilts. Decorative; the word says it too.
 */
export function tuneMiniStyle(axis: StorefrontTuneAxis, value: number): CSSProperties {
	const frac = Math.min(1, Math.max(0, (value - axis.min) / (axis.max - axis.min)))
	const style: CSSProperties = { borderRadius: 4 }
	switch (axis.key) {
		case 'radiusPx':
			style.borderRadius = Math.round(frac * 13)
			break
		case 'shadow':
			style.boxShadow = `0 ${(frac * 6).toFixed(1)}px ${(frac * 10).toFixed(1)}px rgb(0 0 0 / ${(frac * 0.45).toFixed(2)})`
			break
		case 'glass':
			style.opacity = Number((1 - frac * 0.6).toFixed(2))
			break
		case 'spacing':
			style.transform = `scale(${(1.1 - frac * 0.45).toFixed(2)})`
			break
		case 'texture':
			style.backgroundImage = `repeating-linear-gradient(45deg, rgb(0 0 0 / ${(frac * 0.35).toFixed(2)}) 0 1px, transparent 1px 3px)`
			break
		case 'handmade':
			style.transform = `rotate(${(-frac * 12).toFixed(1)}deg)`
			style.borderRadius = `${4 + frac * 6}px ${4 - frac * 2}px ${4 + frac * 4}px ${4 - frac * 3}px`
			break
	}
	return style
}

/** One slider, with the two end words, the current band word and a live mini-preview. */
function TuneSlider({
	axis,
	value,
	disabled,
	onInput,
}: {
	axis: StorefrontTuneAxis
	value: number
	disabled?: boolean
	onInput: (value: number) => void
}) {
	return (
		<div className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
			<span
				className="row-span-3 flex size-10 items-center justify-center overflow-hidden rounded-md bg-muted"
				aria-hidden="true"
				data-testid={`storefront-tune-mini-${axis.key}`}
			>
				<span className="block size-6 bg-primary transition-all duration-200" style={tuneMiniStyle(axis, value)} />
			</span>
			<label className="flex items-baseline justify-between gap-2 text-xs" htmlFor={`storefront-tune-input-${axis.key}`}>
				<span className="font-medium text-foreground">{axis.label}</span>
				{/* The current band word sits in a chip so it reads as the value,
				    not as a third end label. */}
				<span className="rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary" data-testid={`storefront-tune-word-${axis.key}`}>
					{storefrontTuneWord(axis, value)}
				</span>
			</label>
			<input
				id={`storefront-tune-input-${axis.key}`}
				type="range"
				min={axis.min}
				max={axis.max}
				step={axis.step}
				value={value}
				disabled={disabled}
				data-testid={`storefront-tune-${axis.key}`}
				onChange={(event) => onInput(Number(event.target.value))}
				className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-foreground/20 accent-primary disabled:cursor-not-allowed"
			/>
			<div className="flex justify-between text-[10px] uppercase tracking-wide text-muted-foreground/70">
				<span>{axis.ends[0]}</span>
				<span>{axis.ends[1]}</span>
			</div>
		</div>
	)
}

/**
 * Step 3 — "Make it yours". Six bounded axes plus the studio's two
 * conveniences: `Reset` back to the layout's own defaults, and `Surprise me`,
 * which nudges each axis by up to ±35% of its span around those defaults —
 * "a nudge, not chaos", in the studio's words.
 */
export function ThemeTunePanel({
	themeId,
	value,
	onChange,
	readOnly,
}: {
	themeId: StorefrontThemeId
	/** Partial is fine: anything missing or out of range resolves to the layout's default. */
	value?: Partial<StorefrontThemeTune>
	onChange: (tune: StorefrontThemeTune) => void
	readOnly?: boolean
}) {
	const theme = getStorefrontTheme(themeId)
	const effective = normalizeStorefrontTune(value, theme.tune)

	return (
		<div className="flex flex-col gap-3">
			{STOREFRONT_TUNE_AXES.map((axis) => (
				<TuneSlider
					key={axis.key}
					axis={axis}
					value={effective[axis.key]}
					disabled={readOnly}
					onInput={(next) => onChange(normalizeStorefrontTune({ ...effective, [axis.key]: next }, theme.tune))}
				/>
			))}
			<p className="text-[10px] text-muted-foreground">
				Hand-made adds slight tilts and uneven corners, so no two pages feel machine-stamped.
			</p>
			<div className="flex gap-1.5">
				<button
					type="button"
					disabled={readOnly}
					onClick={() => onChange({ ...theme.tune })}
					data-testid="storefront-tune-reset"
					className="inline-flex flex-1 items-center justify-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-foreground hover:border-primary/50 disabled:opacity-60"
				>
					<RotateCcw className="size-3" aria-hidden /> Reset
				</button>
				<button
					type="button"
					disabled={readOnly}
					onClick={() => onChange(surpriseTune(theme.tune))}
					data-testid="storefront-tune-surprise"
					className="inline-flex flex-1 items-center justify-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-foreground hover:border-primary/50 disabled:opacity-60"
				>
					<Wand2 className="size-3" aria-hidden /> Surprise me
				</button>
			</div>
		</div>
	)
}

/**
 * The studio's `Surprise me`: move each axis a random amount up to 35% of its
 * span away from the layout's own default, then re-clamp. Exotic but in range,
 * so a surprised page is still a page somebody designed.
 *
 * `random` is injectable so a test can pin the outcome.
 */
export function surpriseTune(base: StorefrontThemeTune, random: () => number = Math.random): StorefrontThemeTune {
	const drift: Partial<StorefrontThemeTune> = {}
	for (const axis of STOREFRONT_TUNE_AXES) {
		const span = axis.max - axis.min
		drift[axis.key] = base[axis.key] + (random() - 0.5) * span * 0.7
	}
	return normalizeStorefrontTune(drift, base)
}

/**
 * The studio's export object, reproduced field for field. This is the whole of
 * what a theme costs to store: page content is untouched, and another client
 * that understands this object can render the same shop.
 */
export function themeStudioExport(themeId: StorefrontThemeId, paletteKey: string, tune: StorefrontThemeTune) {
	const theme = getStorefrontTheme(themeId)
	const palette = getStorefrontPalette(theme, paletteKey)
	return {
		kind: 'plebeian.site-theme' as const,
		version: 1 as const,
		layout: theme.id,
		palette: {
			name: palette.label,
			key: palette.key,
			mode: palette.dark ? ('dark' as const) : ('light' as const),
			...palette.tokens,
			shadow: palette.shadowRgb,
		},
		tune: {
			radius_px: tune.radiusPx,
			shadow: tune.shadow,
			glass: tune.glass,
			spacing: tune.spacing,
			texture: tune.texture,
			handmade: tune.handmade,
		},
	}
}
