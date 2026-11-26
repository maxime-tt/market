import { Switch } from '@ui/primitives/switch'
import { cn } from '@ui/utils/cn'
import { Bold, Heading2, Italic, Link2, List } from 'lucide-react'
import { useId, useRef, useState } from 'react'

/**
 * Settings in plain words (ADR-0055). Presentational field bodies the page
 * editor mounts as Puck custom fields; each takes a value and reports a new
 * one, and none of them changes what the page document can hold — a height is
 * still a number of pixels, a link is still an href, a title is still text
 * with one `*word*` accent.
 */

const chip =
	'rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-ring'
const chipOn = 'border-primary bg-primary text-primary-foreground'
const chipOff = 'border-border text-foreground hover:border-primary/60'

/** An on/off switch in place of a Show/Hide radio pair. */
export function SwitchField({
	label,
	hint,
	checked,
	onChange,
	readOnly,
	testId,
}: {
	label: string
	hint?: string
	checked: boolean
	onChange: (next: boolean) => void
	readOnly?: boolean
	testId?: string
}) {
	const id = useId()
	return (
		<div className="flex items-center justify-between gap-3 py-0.5">
			<label htmlFor={id} className="flex min-w-0 flex-col text-sm">
				<span className="font-medium text-foreground">{label}</span>
				{hint && <span className="text-xs text-muted-foreground">{hint}</span>}
			</label>
			<Switch id={id} checked={checked} onCheckedChange={onChange} disabled={readOnly} data-testid={testId} aria-label={label} />
		</div>
	)
}

/** Named sizes for a pixel value. A page with an in-between value keeps it, shown as "Custom". */
export const HERO_HEIGHTS = [
	{ label: 'Small', value: 240 },
	{ label: 'Medium', value: 360 },
	{ label: 'Tall', value: 560 },
	{ label: 'Very tall', value: 800 },
] as const

export function SizeChoiceField({
	value,
	onChange,
	readOnly,
	options = HERO_HEIGHTS,
	testId = 'storefront-height',
}: {
	value: number | undefined
	onChange: (next: number) => void
	readOnly?: boolean
	options?: readonly { label: string; value: number }[]
	testId?: string
}) {
	const matched = options.some((option) => option.value === value)
	return (
		<div className="flex flex-wrap gap-1.5" role="radiogroup" data-testid={testId}>
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					role="radio"
					aria-checked={option.value === value}
					disabled={readOnly}
					onClick={() => onChange(option.value)}
					data-testid={`${testId}-${option.label.toLowerCase().replace(/\s+/g, '-')}`}
					className={cn(chip, option.value === value ? chipOn : chipOff)}
				>
					{option.label}
				</button>
			))}
			{!matched && typeof value === 'number' && (
				<span role="radio" aria-checked="true" className={cn(chip, chipOn)}>
					Custom
				</span>
			)}
		</div>
	)
}

type FormatAction = 'heading' | 'bold' | 'italic' | 'list' | 'link'

/**
 * Apply one formatting action to `text` around the selection. Returns the new
 * text and where the selection goes. Exported for tests.
 */
export function applyFormat(text: string, start: number, end: number, action: FormatAction): { text: string; start: number; end: number } {
	const selected = text.slice(start, end)
	const before = text.slice(0, start)
	const after = text.slice(end)
	const wrap = (left: string, right: string, fallback: string) => {
		const inner = selected || fallback
		return { text: `${before}${left}${inner}${right}${after}`, start: start + left.length, end: start + left.length + inner.length }
	}
	if (action === 'bold') return wrap('**', '**', 'bold text')
	if (action === 'italic') return wrap('*', '*', 'italic text')
	if (action === 'link') {
		const inner = selected || 'link text'
		const next = `${before}[${inner}](https://)${after}`
		const urlStart = start + inner.length + 3
		return { text: next, start: urlStart, end: urlStart + 8 }
	}
	// Line actions work on every line the selection touches.
	const lineStart = text.lastIndexOf('\n', start - 1) + 1
	const lineEndIndex = text.indexOf('\n', end)
	const lineEnd = lineEndIndex === -1 ? text.length : lineEndIndex
	const prefix = action === 'heading' ? '## ' : '- '
	const lines = text.slice(lineStart, lineEnd).split('\n')
	const allPrefixed = lines.every((line) => line.startsWith(prefix))
	const changed = lines
		.map((line) => (allPrefixed ? line.slice(prefix.length) : line.startsWith(prefix) ? line : `${prefix}${line}`))
		.join('\n')
	const next = `${text.slice(0, lineStart)}${changed}${text.slice(lineEnd)}`
	return { text: next, start: lineStart, end: lineStart + changed.length }
}

const FORMAT_BUTTONS: { action: FormatAction; label: string; Icon: typeof Bold }[] = [
	{ action: 'heading', label: 'Heading', Icon: Heading2 },
	{ action: 'bold', label: 'Bold', Icon: Bold },
	{ action: 'italic', label: 'Italic', Icon: Italic },
	{ action: 'list', label: 'Bulleted list', Icon: List },
	{ action: 'link', label: 'Link', Icon: Link2 },
]

/** A text box with a formatting bar, so nobody needs to know Markdown is underneath. */
export function FormattedTextField({
	id,
	label,
	value,
	onChange,
	readOnly,
	placeholder,
}: {
	id?: string
	label: string
	value: string
	onChange: (next: string) => void
	readOnly?: boolean
	placeholder?: string
}) {
	const ref = useRef<HTMLTextAreaElement | null>(null)
	const run = (action: FormatAction) => {
		const element = ref.current
		const start = element?.selectionStart ?? value.length
		const end = element?.selectionEnd ?? value.length
		const next = applyFormat(value, start, end, action)
		onChange(next.text)
		requestAnimationFrame(() => {
			if (!ref.current) return
			ref.current.focus()
			ref.current.setSelectionRange(next.start, next.end)
		})
	}
	return (
		<div
			className="overflow-hidden rounded-md border border-border bg-background focus-within:border-primary/70"
			data-testid="storefront-formatted-text"
		>
			<div className="flex gap-0.5 border-b border-border bg-muted/50 p-1" role="toolbar" aria-label="Formatting">
				{FORMAT_BUTTONS.map(({ action, label: buttonLabel, Icon }) => (
					<button
						key={action}
						type="button"
						disabled={readOnly}
						title={buttonLabel}
						aria-label={buttonLabel}
						onMouseDown={(event) => event.preventDefault()}
						onClick={() => run(action)}
						data-testid={`storefront-format-${action}`}
						className="inline-flex size-7 items-center justify-center rounded text-foreground hover:bg-background disabled:opacity-50"
					>
						<Icon className="size-4" aria-hidden="true" />
					</button>
				))}
			</div>
			<textarea
				id={id}
				ref={ref}
				aria-label={label}
				value={value}
				readOnly={readOnly}
				placeholder={placeholder}
				onChange={(event) => onChange(event.target.value)}
				rows={7}
				className="block w-full resize-y bg-transparent px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground"
			/>
		</div>
	)
}

/** Where a button or picture sends people. */
export type LinkKind = 'none' | 'products' | 'category' | 'page' | 'elsewhere'

export interface LinkPageOption {
	label: string
	href: string
}

/** Read an href back into the picker's choice. Exported for tests. */
export function describeLink(href: string): { kind: LinkKind; detail: string } {
	const value = href.trim()
	if (!value) return { kind: 'none', detail: '' }
	if (value === '/products') return { kind: 'products', detail: '' }
	const category = /^\/\?q=(.*)$/.exec(value)
	if (category) {
		try {
			return { kind: 'category', detail: decodeURIComponent(category[1]) }
		} catch {
			return { kind: 'category', detail: category[1] }
		}
	}
	if (value.startsWith('/')) return { kind: 'page', detail: value }
	return { kind: 'elsewhere', detail: value }
}

/** Build the href for a choice. Exported for tests. */
export function buildLink(kind: LinkKind, detail: string): string {
	const value = detail.trim()
	if (kind === 'none') return ''
	if (kind === 'products') return '/products'
	if (kind === 'category') return value ? `/?q=${encodeURIComponent(value.toLowerCase())}` : ''
	if (kind === 'page') return value ? (value.startsWith('/') ? value : `/${value}`) : ''
	return value
}

const LINK_KINDS: { kind: LinkKind; label: string }[] = [
	{ kind: 'products', label: 'All products' },
	{ kind: 'category', label: 'A category' },
	{ kind: 'page', label: 'One of your pages' },
	{ kind: 'elsewhere', label: 'Somewhere else' },
	{ kind: 'none', label: 'Nowhere' },
]

/**
 * "Takes people to…" in place of a bare href box. The output is the same href
 * the schema has always accepted: `/products`, `/?q=word`, an in-app path, or
 * an `https://` address. Anything else is shown as a problem before publish.
 */
export function LinkPickerField({
	value,
	onChange,
	readOnly,
	pages = [],
	allowNone = true,
	testId = 'storefront-link-picker',
}: {
	value: string
	onChange: (next: string) => void
	readOnly?: boolean
	/** Known pages to offer under "One of your pages". */
	pages?: LinkPageOption[]
	allowNone?: boolean
	testId?: string
}) {
	const described = describeLink(value ?? '')
	// The chosen kind is held locally too, so picking "A category" before
	// typing a word does not snap back to "Nowhere" for an empty href.
	const [kind, setKind] = useState<LinkKind>(described.kind)
	const shownKind = value ? described.kind : kind
	const detail = value ? described.detail : ''
	const elsewhereInvalid = shownKind === 'elsewhere' && detail.length > 0 && !/^https:\/\//i.test(detail)

	const choose = (next: LinkKind) => {
		setKind(next)
		if (next === 'products') onChange('/products')
		else if (next === 'none') onChange('')
		else if (next !== shownKind) onChange('')
	}

	return (
		<div className="flex flex-col gap-2" data-testid={testId}>
			<div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Takes people to">
				{LINK_KINDS.filter((option) => allowNone || option.kind !== 'none').map((option) => (
					<button
						key={option.kind}
						type="button"
						role="radio"
						aria-checked={shownKind === option.kind}
						disabled={readOnly}
						onClick={() => choose(option.kind)}
						data-testid={`${testId}-${option.kind}`}
						className={cn(chip, shownKind === option.kind ? chipOn : chipOff)}
					>
						{option.label}
					</button>
				))}
			</div>
			{shownKind === 'category' && (
				<input
					type="text"
					value={detail}
					readOnly={readOnly}
					placeholder="A word, like prints or hardware"
					aria-label="Category word"
					data-testid={`${testId}-category-input`}
					onChange={(event) => onChange(buildLink('category', event.target.value))}
					className="h-9 rounded-md border border-border bg-background px-3 text-sm outline-none focus:border-primary/70"
				/>
			)}
			{shownKind === 'page' && (
				<div className="flex flex-col gap-1.5">
					{pages.length > 0 && (
						<div className="flex flex-wrap gap-1.5">
							{pages.map((page) => (
								<button
									key={page.href}
									type="button"
									disabled={readOnly}
									onClick={() => onChange(page.href)}
									className={cn(chip, value === page.href ? chipOn : chipOff)}
								>
									{page.label}
								</button>
							))}
						</div>
					)}
					<input
						type="text"
						value={detail}
						readOnly={readOnly}
						placeholder="/about"
						aria-label="Page address"
						data-testid={`${testId}-page-input`}
						onChange={(event) => onChange(buildLink('page', event.target.value))}
						className="h-9 rounded-md border border-border bg-background px-3 text-sm outline-none focus:border-primary/70"
					/>
				</div>
			)}
			{shownKind === 'elsewhere' && (
				<>
					<input
						type="url"
						value={detail}
						readOnly={readOnly}
						placeholder="Paste a link, starting https://"
						aria-label="Web address"
						aria-invalid={elsewhereInvalid}
						data-testid={`${testId}-url-input`}
						onChange={(event) => onChange(buildLink('elsewhere', event.target.value))}
						className={cn(
							'h-9 rounded-md border bg-background px-3 text-sm outline-none focus:border-primary/70',
							elsewhereInvalid ? 'border-destructive' : 'border-border',
						)}
					/>
					{elsewhereInvalid && <p className="text-xs text-destructive">Links to other sites need to start with https://</p>}
				</>
			)}
		</div>
	)
}

/** Split a `*word*` title into words and the accented word's index. Exported for tests. */
export function parseAccentTitle(value: string): { words: string[]; accent: number } {
	const words = value.split(/\s+/).filter(Boolean)
	let accent = -1
	const plain = words.map((word, index) => {
		const match = /^\*([^*]+)\*([.,!?:;]*)$/.exec(word)
		if (match && accent === -1) {
			accent = index
			return `${match[1]}${match[2]}`
		}
		return word.replace(/\*/g, '')
	})
	return { words: plain, accent }
}

/** Put the accent back as `*word*`, keeping trailing punctuation outside it. Exported for tests. */
export function formatAccentTitle(words: string[], accent: number): string {
	return words
		.map((word, index) => {
			if (index !== accent) return word
			const match = /^(.*?)([.,!?:;]*)$/.exec(word)
			const core = match?.[1] || word
			return `*${core}*${match?.[2] ?? ''}`
		})
		.join(' ')
}

/** A title box plus "Colour one word", in place of typing asterisks. */
export function AccentTitleField({
	id,
	label,
	value,
	onChange,
	readOnly,
}: {
	id?: string
	label: string
	value: string
	onChange: (next: string) => void
	readOnly?: boolean
}) {
	const { words, accent } = parseAccentTitle(value ?? '')
	const [draft, setDraft] = useState<string | null>(null)
	const plain = draft ?? words.join(' ')
	const accentWord = accent >= 0 ? words[accent] : null

	const commitText = (text: string) => {
		setDraft(text)
		const nextWords = text.split(/\s+/).filter(Boolean)
		// Keep the coloured word if it is still in the title.
		const keep = accentWord ? nextWords.findIndex((word) => word === accentWord) : -1
		onChange(formatAccentTitle(nextWords, keep))
	}

	return (
		<div className="flex flex-col gap-2" data-testid="storefront-accent-title">
			<input
				id={id}
				type="text"
				aria-label={label}
				value={plain}
				readOnly={readOnly}
				onChange={(event) => commitText(event.target.value)}
				onBlur={() => setDraft(null)}
				className="h-9 rounded-md border border-border bg-background px-3 text-sm outline-none focus:border-primary/70"
			/>
			{words.length > 0 && (
				<div className="flex flex-col gap-1">
					<span className="text-xs font-medium text-muted-foreground">Colour one word</span>
					<div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour one word">
						{words.map((word, index) => (
							<button
								key={`${word}-${index}`}
								type="button"
								role="radio"
								aria-checked={index === accent}
								disabled={readOnly}
								onClick={() => onChange(formatAccentTitle(words, index === accent ? -1 : index))}
								data-testid={`storefront-accent-word-${index}`}
								className={cn(chip, index === accent ? 'border-primary bg-primary/15 italic text-primary' : chipOff)}
							>
								{word}
							</button>
						))}
					</div>
				</div>
			)}
		</div>
	)
}
